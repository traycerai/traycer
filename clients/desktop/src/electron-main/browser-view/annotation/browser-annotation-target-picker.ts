import type { BrowserAnnotationTargetOption } from "../../../ipc-contracts/browser-annotation-types";

export interface AnnotationTargetPicker {
  readonly root: HTMLElement;
  readonly close: (restoreFocus: boolean) => void;
  readonly dispose: () => void;
  readonly getDefaultChatId: () => string | null;
  readonly isOpen: () => boolean;
  readonly reposition: () => void;
  readonly setDisabled: (disabled: boolean) => void;
  readonly setTargets: (
    targets: readonly BrowserAnnotationTargetOption[],
    defaultChatId: string | null,
  ) => void;
}

export const ANNOTATION_TARGET_PICKER_CSS = [
  ".target-picker{display:flex;gap:1px;min-width:0;width:fit-content;max-width:100%;justify-self:end;}",
  ".target-send,.target-trigger{display:flex;align-items:center;min-height:32px;background:var(--annotation-primary);color:var(--annotation-primary-foreground);border:0;font-size:13px;font-weight:600;line-height:1.25;cursor:pointer;box-shadow:0 1px 2px rgba(0,0,0,.16);}",
  ".target-send{gap:6px;min-width:0;overflow:hidden;padding:7px 10px;border-radius:var(--annotation-radius) 0 0 var(--annotation-radius);white-space:nowrap;}",
  ".target-trigger{flex:none;justify-content:center;width:32px;padding:0;border-radius:0 var(--annotation-radius) var(--annotation-radius) 0;}",
  ".target-trigger::after{content:'';width:7px;height:7px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:translateY(-2px) rotate(45deg);}",
  ".target-trigger[aria-expanded='true']{background:color-mix(in srgb,var(--annotation-primary) 88%,var(--annotation-background));}",
  ".target-send:focus-visible,.target-trigger:focus-visible,.target-option:focus-visible{outline:2px solid var(--annotation-ring);outline-offset:2px;}",
  ".target-send:disabled,.target-trigger:disabled{opacity:.45;cursor:default;}",
  ".target-verb,.target-mark{flex:none;}",
  ".target-mark{width:16px;height:16px;}",
  ".target-mark[data-kind='thread']{fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;}",
  ".target-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
  ".target-menu{position:fixed;inset:auto;z-index:2147483647;width:max-content;min-width:min(20ch,calc(100vw - 24px));max-width:min(40ch,calc(100vw - 24px));max-height:min(40vh,240px);overflow:auto;margin:0;padding:4px;border:1px solid var(--annotation-border);border-radius:calc(var(--annotation-radius) + 3px);background:var(--annotation-popover);color:var(--annotation-popover-foreground);box-shadow:0 10px 28px rgba(0,0,0,.24);}",
  ".target-menu::backdrop{background:transparent;}",
  ".target-option{display:flex;align-items:center;gap:8px;width:100%;min-height:28px;border:0;border-radius:var(--annotation-radius);background:transparent;color:inherit;padding:5px 8px;font:inherit;font-size:13px;font-weight:500;line-height:1.35;text-align:start;cursor:pointer;}",
  ".target-option[data-kind='thread']{padding-inline-start:32px;}",
  ".target-option .target-name{flex:1;}",
  ".target-option .target-mark[data-kind='thread'],.target-meta{color:var(--annotation-muted-foreground);}",
  ".target-meta{flex:none;font-size:12px;font-weight:400;}",
  ".target-option:focus-visible{background:var(--annotation-accent);color:var(--annotation-accent-foreground);}",
  "@media (hover:hover){.target-send:hover,.target-trigger:hover{background:color-mix(in srgb,var(--annotation-primary) 88%,var(--annotation-background));}.target-option:hover{background:var(--annotation-accent);color:var(--annotation-accent-foreground);}}",
].join("");

const SVG_NS = "http://www.w3.org/2000/svg";

/** The app's thread mark (lucide's `MessagesSquare`), drawn the way it is. */
const THREAD_MARK_PATHS = [
  "M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z",
  "M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1",
];

/**
 * The Send to button the app shows wherever something can go to a bot, built
 * without React for the page: the main part names the default recipient and
 * sends there, and the arrow lists every recipient, threads under their bot.
 */
export function createAnnotationTargetPicker(input: {
  readonly document: Document;
  readonly onSelect: (chatId: string) => void;
}): AnnotationTargetPicker {
  const D = input.document;
  const W = D.defaultView;
  const listeners = new AbortController();
  const root = D.createElement("div");
  root.className = "target-picker";
  const send = D.createElement("button");
  send.type = "button";
  send.className = "target-send";
  const verb = D.createElement("span");
  verb.className = "target-verb";
  verb.textContent = "Send to";
  send.append(verb);
  const trigger = D.createElement("button");
  trigger.type = "button";
  trigger.className = "target-trigger";
  trigger.setAttribute("aria-label", "Choose who to send to");
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  const menu = D.createElement("div");
  menu.className = "target-menu";
  menu.id = "traycer-annotation-target-menu";
  menu.popover = "auto";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Annotation destination");
  trigger.popoverTargetElement = menu;
  trigger.popoverTargetAction = "toggle";
  trigger.setAttribute("aria-controls", menu.id);
  root.append(send, trigger, menu);

  let targets: readonly BrowserAnnotationTargetOption[] = [];
  let defaultTarget: BrowserAnnotationTargetOption | null = null;
  let busy = false;

  function applyDisabled(): void {
    send.disabled = busy || defaultTarget === null;
    trigger.disabled = busy || targets.length === 0;
  }

  function isOpen(): boolean {
    try {
      return menu.matches(":popover-open");
    } catch {
      return false;
    }
  }

  function close(restoreFocus: boolean): void {
    if (isOpen() && typeof menu.hidePopover === "function") {
      menu.hidePopover();
    }
    if (restoreFocus) trigger.focus();
  }

  function preferredOption(): HTMLButtonElement | null {
    const selector =
      '[data-chat-id="' + CSS.escape(defaultTarget?.chatId ?? "") + '"]';
    return (
      menu.querySelector<HTMLButtonElement>(selector) ??
      menu.querySelector<HTMLButtonElement>("button")
    );
  }

  function openAndFocus(): void {
    if (targets.length === 0) return;
    if (!isOpen() && typeof menu.showPopover === "function") {
      menu.showPopover();
    }
    preferredOption()?.focus();
  }

  function placeMenu(): void {
    if (W === null) return;
    const pickerRect = root.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const left = Math.min(
      Math.max(8, pickerRect.right - menuRect.width),
      Math.max(8, W.innerWidth - menuRect.width - 8),
    );
    menu.style.left = String(left) + "px";
    menu.style.top =
      String(Math.max(8, pickerRect.top - menuRect.height - 6)) + "px";
  }

  function createMark(target: BrowserAnnotationTargetOption): SVGSVGElement {
    const mark = D.createElementNS(SVG_NS, "svg");
    mark.setAttribute("class", "target-mark");
    mark.setAttribute("data-kind", target.kind);
    mark.setAttribute("aria-hidden", "true");
    if (target.kind === "thread") {
      mark.setAttribute("viewBox", "0 0 24 24");
      for (const d of THREAD_MARK_PATHS) {
        const path = D.createElementNS(SVG_NS, "path");
        path.setAttribute("d", d);
        mark.appendChild(path);
      }
      return mark;
    }
    mark.setAttribute("viewBox", target.mascot.viewBox);
    mark.setAttribute("shape-rendering", "crispEdges");
    for (const layer of target.mascot.layers) {
      const path = D.createElementNS(SVG_NS, "path");
      path.setAttribute("d", layer.path);
      path.setAttribute("fill", layer.fill);
      mark.appendChild(path);
    }
    return mark;
  }

  function createName(label: string): HTMLSpanElement {
    const name = D.createElement("span");
    name.className = "target-name";
    name.textContent = label;
    return name;
  }

  function setTargets(
    nextTargets: readonly BrowserAnnotationTargetOption[],
    nextDefaultChatId: string | null,
  ): void {
    targets = nextTargets;
    defaultTarget =
      targets.find((target) => target.chatId === nextDefaultChatId) ?? null;
    send.replaceChildren(verb);
    if (defaultTarget !== null) {
      send.append(
        " ",
        createMark(defaultTarget),
        createName(defaultTarget.label),
      );
    }
    menu.replaceChildren();
    for (const target of targets) {
      const option = D.createElement("button");
      option.type = "button";
      option.className = "target-option";
      option.setAttribute("role", "menuitem");
      option.setAttribute("data-chat-id", target.chatId);
      option.setAttribute("data-kind", target.kind);
      option.title = target.label;
      option.append(createMark(target), createName(target.label));
      if (target.lastUsed) {
        const meta = D.createElement("span");
        meta.className = "target-meta";
        meta.textContent = "Last used";
        option.appendChild(meta);
      }
      menu.appendChild(option);
    }
    applyDisabled();
    close(false);
  }

  send.addEventListener(
    "click",
    (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (defaultTarget === null) return;
      close(false);
      input.onSelect(defaultTarget.chatId);
    },
    { signal: listeners.signal },
  );
  menu.addEventListener(
    "toggle",
    () => {
      const open = isOpen();
      trigger.setAttribute("aria-expanded", String(open));
      if (open) placeMenu();
    },
    { signal: listeners.signal },
  );
  menu.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const option = target.closest<HTMLElement>("[data-chat-id]");
      const chatId = option?.getAttribute("data-chat-id") ?? null;
      if (chatId === null) return;
      event.preventDefault();
      event.stopPropagation();
      close(false);
      input.onSelect(chatId);
    },
    { signal: listeners.signal },
  );
  root.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Tab") {
        close(false);
        return;
      }
      if (!isOpen() && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        event.stopPropagation();
        openAndFocus();
        return;
      }
      if (!isOpen()) return;
      const options = Array.from(
        menu.querySelectorAll<HTMLButtonElement>("button"),
      );
      if (options.length === 0) return;
      // The list sits in the overlay's shadow root, where the document's
      // focused element is the shadow host, never the row.
      const rootNode = menu.getRootNode();
      const focused =
        rootNode instanceof ShadowRoot
          ? rootNode.activeElement
          : D.activeElement;
      const current = options.findIndex((option) => option === focused);
      if (
        event.key === "Enter" &&
        !event.shiftKey &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey
      ) {
        const chatId = options[current]?.getAttribute("data-chat-id") ?? null;
        if (chatId === null) return;
        event.preventDefault();
        event.stopPropagation();
        close(false);
        input.onSelect(chatId);
        return;
      }
      let next = current;
      if (event.key === "ArrowDown") next = (current + 1) % options.length;
      else if (event.key === "ArrowUp") {
        next = (current - 1 + options.length) % options.length;
      } else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = options.length - 1;
      else return;
      event.preventDefault();
      event.stopPropagation();
      options[next]?.focus();
    },
    { signal: listeners.signal },
  );
  applyDisabled();

  return {
    root,
    close,
    dispose: () => listeners.abort(),
    getDefaultChatId: () => defaultTarget?.chatId ?? null,
    isOpen,
    reposition: () => {
      if (isOpen()) placeMenu();
    },
    setDisabled: (disabled) => {
      busy = disabled;
      applyDisabled();
    },
    setTargets,
  };
}
