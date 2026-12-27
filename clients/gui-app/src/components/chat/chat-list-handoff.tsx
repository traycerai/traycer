import { Component, type ReactNode, type RefObject } from "react";

interface Props {
  readonly children: ReactNode;
  readonly revision: number;
  readonly container: RefObject<HTMLDivElement | null>;
}

interface HeldRows {
  clear: () => void;
  attach: (container: HTMLElement) => void;
}

interface Row {
  element: HTMLElement;
  box: DOMRect;
}

const FOLD = '[data-testid="old-history-fold"]';
const ROW = "[data-row-key], " + FOLD;
// Only the bubble or skeleton paints. A placeholder can reserve space with
// invisible content, and a tall placeholder can have its preview offscreen.
const ARRIVING =
  ROW + ', [data-testid="chat-transcript-placeholder-row"] > div > *';

function visibleRows(container: HTMLElement, selector: string): Row[] {
  const view = container.getBoundingClientRect();
  const rows: Row[] = [];
  for (const element of container.querySelectorAll<HTMLElement>(selector)) {
    if (element.closest("[data-chat-handoff]")) continue;
    const box = element.getBoundingClientRect();
    if (
      box.height > 0 &&
      box.bottom > view.top &&
      box.top < view.bottom &&
      element.checkVisibility({
        checkOpacity: true,
        checkVisibilityCSS: true,
      })
    ) {
      rows.push({ element, box });
    }
  }
  return rows;
}

// A visible divider counts just like a message. A finished, empty
// projection needs no first measurement and must show no departing text.
function ready(container: HTMLElement): boolean {
  return (
    container.hasAttribute("data-chat-empty") ||
    visibleRows(container, ARRIVING).length > 0
  );
}

// LegendList's first layout measures invisible rows. Keep only the departing
// visible elements, already unmounted, behind that measurement. No second
// React list, scroll owner, focus targets or accessibility tree.
function holdRows(
  container: HTMLElement,
  rows: Row[],
  released: () => void,
): HeldRows {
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
    if (element.matches(FOLD)) element.removeAttribute("data-testid");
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

  let frame = 0;
  const observer = new MutationObserver(check);
  // A missed initial scroll can leave measured rows transparent until the
  // list's 500 ms fallback. Allow that retry, but bound a stalled handoff
  // even when animation frames are paused.
  const deadline = setTimeout(clear, 1_000);
  function clear() {
    clearTimeout(deadline);
    observer.disconnect();
    cancelAnimationFrame(frame);
    layer.remove();
    released();
  }
  function check() {
    if (ready(container)) clear();
  }
  function tick() {
    if (ready(container)) clear();
    else frame = requestAnimationFrame(tick);
  }
  function attach(next: HTMLElement) {
    observer.disconnect();
    container = next;
    container.append(layer);
    observer.observe(container, {
      attributes: true,
      attributeFilter: ["style", "class", "hidden", "data-chat-empty"],
      childList: true,
      subtree: true,
    });
  }
  attach(container);
  frame = requestAnimationFrame(tick);
  return { clear, attach };
}

/** Read geometry before React removes the old list, only at a fresh handoff. */
export class ChatListHandoff extends Component<Props, unknown, Row[] | null> {
  private held: HeldRows | undefined;
  override getSnapshotBeforeUpdate(previous: Props): Row[] | null {
    const container = this.props.container.current;
    return previous.revision !== this.props.revision && container
      ? visibleRows(container, ROW)
      : null;
  }
  override componentDidUpdate(
    _previous: Props,
    _state: unknown,
    rows: Row[] | null | undefined,
  ) {
    if (!rows) return;
    // React retains the snapshot until the next update. Transfer its rows
    // now so even a list that is already ready releases the old DOM.
    const departing = rows.splice(0);
    const container = this.props.container.current;
    if (!container || ready(container)) {
      this.held?.clear();
      return;
    }
    // The parent keys this boundary by chat. If a second replacement beats
    // first paint, move the same inert layer with its original deadline.
    if (!departing.length) {
      this.held?.attach(container);
      return;
    }
    this.held?.clear();
    this.held = holdRows(container, departing, () => {
      this.held = undefined;
    });
  }
  override componentWillUnmount() {
    this.held?.clear();
  }
  override render() {
    return this.props.children;
  }
}
