import {Plugin, EditorState} from "prosemirror-state"
import {EditorView} from "prosemirror-view"
import {dropPoint} from "prosemirror-transform"

import {findClosestTopLevelBlock} from "./helpers/findClosestTopLevelBlock"
interface DropCursorOptions {
  /// The color of the cursor. Defaults to `black`. Use `false` to apply no color and rely only on class.
  color?: string | false

  /// The precise width of the cursor in pixels. Defaults to 1.
  width?: number

  /// A CSS class name to add to the cursor element.
  class?: string
}

/// Create a plugin that, when added to a ProseMirror instance,
/// causes a decoration to show up at the drop position when something
/// is dragged over the editor.
///
/// Nodes may add a `disableDropCursor` property to their spec to
/// control the showing of a drop cursor inside them. This may be a
/// boolean or a function, which will be called with a view and a
/// position, and should return a boolean.
export function dropCursor(options: DropCursorOptions = {}): Plugin {
  return new Plugin({
    view(editorView) { return new DropCursorView(editorView, options) }
  })
}

// Add disableDropCursor to NodeSpec
declare module "prosemirror-model" {
  interface NodeSpec {
    disableDropCursor?: boolean | ((view: EditorView, pos: {pos: number, inside: number}, event: DragEvent) => boolean)
  }
}

class DropCursorView {
  width: number
  color: string | undefined
  class: string | undefined
  cursorPos: number | null = null
  element: HTMLElement | null = null
  timeout: number = -1
  handlers: {name: string, handler: (event: Event) => void}[]
  isInlineDrop = false;
  isRightSide = false; // Whether the cursor is on the right side of the block
  inlineDropThreshold: number = 50; // pixels from edge to trigger inline drop
  targetNode: HTMLElement | null = null;

  constructor(readonly editorView: EditorView, options: DropCursorOptions) {
    this.width = options.width ?? 1
    this.color = options.color === false ? undefined : (options.color || "black")
    this.class = options.class

    this.handlers = ["dragover", "dragend", "drop", "dragleave"].map(name => {
      let handler = (e: Event) => { (this as any)[name](e) }
      editorView.dom.addEventListener(name, handler)
      return {name, handler}
    })
  }

  destroy() {
    this.handlers.forEach(({name, handler}) => this.editorView.dom.removeEventListener(name, handler))
  }

  update(editorView: EditorView, prevState: EditorState) {
    if (this.cursorPos != null && prevState.doc != editorView.state.doc) {
      if (this.cursorPos > editorView.state.doc.content.size) this.setCursor(null)
      else this.updateOverlay()
    }
  }

  setCursor(pos: number | null, isInline: boolean = false, isRightSide: boolean = false) {
    if (pos == this.cursorPos) return
    this.cursorPos = pos
    this.isInlineDrop = isInline
    this.isRightSide = isRightSide

    if (pos == null) {
      this.element!.parentNode!.removeChild(this.element!)
      this.element = null
    } else {
      this.updateOverlay()
    }
  }

  updateOverlay() {
    let $pos = this.editorView.state.doc.resolve(this.cursorPos!)
    let isBlock = !$pos.parent.inlineContent, rect
    let editorDOM = this.editorView.dom, editorRect = editorDOM.getBoundingClientRect()
    let scaleX = editorRect.width / editorDOM.offsetWidth, scaleY = editorRect.height / editorDOM.offsetHeight

    if (this.isInlineDrop && isBlock) {
      let coords = this.editorView.coordsAtPos(this.cursorPos!);
      let halfWidth = (this.width / 2) * scaleX

      // Get the block node's DOM element to use its full height
      let nodeDOM = this.findBlockNodeAtPos(this.cursorPos!)
      let closestBlockDOM = findClosestTopLevelBlock(nodeDOM!, this.editorView)
      this.targetNode = closestBlockDOM
      let top = coords.top
      let bottom = coords.bottom
      let cursorX = coords.left

      if (closestBlockDOM) {
        let nodeRect = closestBlockDOM.getBoundingClientRect()
        top = nodeRect.top
        bottom = nodeRect.bottom

        // Position cursor on the right edge if isRightSide is true
        cursorX = this.isRightSide ? nodeRect.right : nodeRect.left;
      }

      rect = {left: cursorX - halfWidth, right: cursorX + halfWidth, top, bottom}
      isBlock = false // Treat as inline for rendering purposes
    } else if (isBlock) {
      let before = $pos.nodeBefore, after = $pos.nodeAfter
      if (before || after) {
        let node = this.editorView.nodeDOM(this.cursorPos! - (before ?  before.nodeSize : 0))
        if (node) {
          let nodeRect = (node as HTMLElement).getBoundingClientRect()
          let top = before ? nodeRect.bottom : nodeRect.top
          if (before && after)
            top = (top + (this.editorView.nodeDOM(this.cursorPos!) as HTMLElement).getBoundingClientRect().top) / 2
          let halfWidth = (this.width / 2) * scaleY
          rect = {left: nodeRect.left, right: nodeRect.right, top: top - halfWidth, bottom: top + halfWidth}
        }
      }
    }
    if (!rect) {
      let coords = this.editorView.coordsAtPos(this.cursorPos!)
      let halfWidth = (this.width / 2) * scaleX
      rect = {left: coords.left - halfWidth, right: coords.left + halfWidth, top: coords.top, bottom: coords.bottom}
    }

    let parent = this.editorView.dom.offsetParent as HTMLElement
    if (!this.element) {
      this.element = parent.appendChild(document.createElement("div"))
      if (this.class) this.element.className = this.class
      this.element.style.cssText = "position: absolute; z-index: 50; pointer-events: none;"
      if (this.color) {
        this.element.style.backgroundColor = this.color
      }
    }
    this.element.classList.toggle("prosemirror-dropcursor-block", isBlock)
    this.element.classList.toggle("prosemirror-dropcursor-inline", !isBlock)
    let parentLeft, parentTop
    if (!parent || parent == document.body && getComputedStyle(parent).position == "static") {
      parentLeft = -pageXOffset
      parentTop = -pageYOffset
    } else {
      let rect = parent.getBoundingClientRect()
      let parentScaleX = rect.width / parent.offsetWidth, parentScaleY = rect.height / parent.offsetHeight
      parentLeft = rect.left - parent.scrollLeft * parentScaleX
      parentTop = rect.top - parent.scrollTop * parentScaleY
    }
    this.element.style.left = (rect.left - parentLeft) / scaleX + "px"
    this.element.style.top = (rect.top - parentTop) / scaleY + "px"
    this.element.style.width = (rect.right - rect.left) / scaleX + "px"
    this.element.style.height = (rect.bottom - rect.top) / scaleY + "px"

    // Store the drop target information in the editor state meta
    this.editorView.dispatch(this.editorView.state.tr.setMeta("dropTarget", { pos: this.cursorPos, isInline: this.isInlineDrop, side: this.isRightSide ? "right" : "left" }))
  }

  scheduleRemoval(timeout: number) {
    clearTimeout(this.timeout)
    this.timeout = setTimeout(() => this.setCursor(null), timeout)
  }

  dragover(event: DragEvent) {
    if (!this.editorView.editable) return
    let pos = this.editorView.posAtCoords({left: event.clientX, top: event.clientY})

    let node = pos && pos.inside >= 0 && this.editorView.state.doc.nodeAt(pos.inside)
    let disableDropCursor = node && node.type.spec.disableDropCursor
    let disabled = typeof disableDropCursor == "function"
      ? disableDropCursor(this.editorView, pos!, event)
      : disableDropCursor

    if (pos && !disabled) {
      let target = pos.pos
      if (this.editorView.dragging && this.editorView.dragging.slice) {
        let point = dropPoint(this.editorView.state.doc, target, this.editorView.dragging.slice)
        if (point != null) target = point
      }

      // Check if we should show inline cursor for block nodes
      const $pos = this.editorView.state.doc.resolve(target);
      const isBlockContext = !$pos.parent.inlineContent;

      if (isBlockContext) {
        // Check if cursor is near the edge of a block node
        const nodeDOM = this.findBlockNodeAtPos(target);
        if (nodeDOM) {
          const nodeRect = nodeDOM.getBoundingClientRect();
          const distanceFromLeft = event.clientX - nodeRect.left;
          const distanceFromRight = nodeRect.right - event.clientX;

          // Check if the target node is empty
          const $targetPos = this.editorView.state.doc.resolve(target);
          const targetNode = $targetPos.nodeBefore || $targetPos.nodeAfter;
          const isNodeEmpty = targetNode && targetNode.isTextblock && targetNode.content.size === 0;

          const draggingNode = this.editorView.dragging?.slice?.content?.firstChild;
          const sameDraggingNode = draggingNode && targetNode && draggingNode === targetNode;

          // If near the left or right edge, treat as inline drop (unless node is empty)
          if (!isNodeEmpty && !sameDraggingNode && (distanceFromLeft < this.inlineDropThreshold || distanceFromRight < this.inlineDropThreshold)) {
            // Determine if we're on the right side
            const isRightSide = distanceFromRight < distanceFromLeft;
            this.setCursor(target, true, isRightSide);
            this.scheduleRemoval(5000);
            return;
          }
        }
      }

      this.setCursor(target)
      this.scheduleRemoval(5000)
    }
  }

  findBlockNodeAtPos(pos: number): HTMLElement | null {
    const $pos = this.editorView.state.doc.resolve(pos);

    const node = $pos.nodeBefore || $pos.nodeAfter;
    if (!node) {
      return null;
    }

    const nodePos = pos - (node === $pos.nodeBefore ? node.nodeSize : 0);
    const dom = this.editorView.nodeDOM(nodePos);
    return dom instanceof HTMLElement ? dom : null;
  }

  dragend() {
    this.scheduleRemoval(20)
  }

  drop() {
    this.scheduleRemoval(20)
  }

  dragleave(event: DragEvent) {
    if (!this.editorView.dom.contains((event as any).relatedTarget))
      this.setCursor(null)
  }
}
