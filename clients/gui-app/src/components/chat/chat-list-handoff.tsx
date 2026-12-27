import { Component, type ReactNode, type RefObject } from "react";

interface Props {
  readonly children: ReactNode;
  readonly revision: number;
  readonly container: RefObject<HTMLDivElement | null>;
}

interface Row {
  element: HTMLElement;
  box: DOMRect;
}

function visibleRows(container: HTMLElement): Row[] {
  const view = container.getBoundingClientRect();
  const rows: Row[] = [];
  for (const element of container.querySelectorAll<HTMLElement>(
    "[data-row-key]",
  )) {
    const box = element.getBoundingClientRect();
    if (
      box.height > 0 &&
      box.bottom > view.top &&
      box.top < view.bottom &&
      element.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
      })
    ) {
      rows.push({ element, box });
    }
  }
  return rows;
}

// LegendList's first layout measures invisible rows. Keep only the departing
// visible elements, already unmounted, behind that measurement. No second
// React list, scroll owner, focus targets or accessibility tree.
function holdRows(
  container: HTMLElement,
  rows: Row[],
  released: () => void,
): () => void {
  const view = container.getBoundingClientRect();
  const layer = document.createElement("div");
  layer.inert = true;
  layer.setAttribute("aria-hidden", "true");
  layer.dataset.chatHandoff = "";
  layer.className =
    "pointer-events-none absolute inset-0 overflow-clip select-none";
  for (const { element, box } of rows) {
    if (element.isConnected) continue;
    element
      .querySelectorAll("iframe,object,embed,script,video,audio")
      .forEach((el) => el.remove());
    element.removeAttribute("data-row-key");
    element.removeAttribute("data-message-id");
    element.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
    Object.assign(element.style, {
      position: "absolute",
      margin: "0",
      top: box.top - view.top + "px",
      left: box.left - view.left + "px",
      width: box.width + "px",
    });
    layer.append(element);
  }
  container.append(layer);
  let frames = 0;
  let frame = 0;
  const observer = new MutationObserver(check);
  function clear() {
    observer.disconnect();
    cancelAnimationFrame(frame);
    layer.remove();
    released();
  }
  function check() {
    if (visibleRows(container).length > 0) clear();
  }
  function tick() {
    if (++frames >= 4) clear();
    else frame = requestAnimationFrame(tick);
  }
  observer.observe(container, {
    attributes: true,
    attributeFilter: ["style"],
    childList: true,
    subtree: true,
  });
  frame = requestAnimationFrame(tick);
  return clear;
}

/** Read geometry before React removes the old list, only at a fresh handoff. */
export class ChatListHandoff extends Component<Props, unknown, Row[] | null> {
  private release: (() => void) | undefined;
  override getSnapshotBeforeUpdate(previous: Props): Row[] | null {
    const container = this.props.container.current;
    return previous.revision !== this.props.revision && container
      ? visibleRows(container)
      : null;
  }
  override componentDidUpdate(
    _previous: Props,
    _state: unknown,
    rows: Row[] | null | undefined,
  ) {
    if (!rows) return;
    this.release?.();
    const container = this.props.container.current;
    if (container && rows.length && !visibleRows(container).length)
      this.release = holdRows(container, rows, () => {
        this.release = undefined;
      });
  }
  override componentWillUnmount() {
    this.release?.();
  }
  override render() {
    return this.props.children;
  }
}
