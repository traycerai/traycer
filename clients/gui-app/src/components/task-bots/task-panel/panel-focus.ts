import type { PanelScroll } from "./panel-worker-context";

interface Rows {
  readonly rows: readonly { readonly key: string }[];
  readonly indexes: ReadonlyMap<string, number>;
  readonly canFocusRow: (key: string) => boolean;
  readonly pin: (key: string) => () => void;
  readonly supersedeWidthAnchor: () => void;
  /** Read when no row can take focus: a phone keeps its keyboard down. */
  readonly phone: () => boolean;
}

interface Origin {
  readonly key: string;
  readonly action: string;
  readonly button: HTMLButtonElement;
  readonly order: Rows["rows"];
  readonly index: number;
}

// A sole control and a row's title are its primary. Other actions must
// survive insertion, deletion or reordering of their siblings.
function actionOf(button: HTMLButtonElement): string {
  if (button.hasAttribute("data-worker-arrow")) return "arrow";
  if (button.hasAttribute("data-row-menu-trigger")) return "menu";
  return (
    button.closest<HTMLElement>("[data-panel-action]")?.dataset.panelAction ??
    "primary"
  );
}

function available(button: HTMLButtonElement) {
  return (
    !button.disabled &&
    button.tabIndex >= 0 &&
    !button.closest("[inert]") &&
    button.getAttribute("aria-disabled") !== "true"
  );
}

function controls(row: HTMLElement) {
  const actions = new Map<string, HTMLButtonElement>();
  for (const button of row.querySelectorAll("button")) {
    if (available(button)) actions.set(actionOf(button), button);
  }
  return actions;
}

function primary(actions: ReadonlyMap<string, HTMLButtonElement>) {
  return (
    actions.get("primary") ??
    actions.get("arrow") ??
    actions.get("report") ??
    actions.get("menu")
  );
}

function* neighbours({ order, index }: Origin) {
  for (let distance = 1; distance < order.length; distance++) {
    if (index + distance < order.length) yield order[index + distance].key;
    if (index >= distance) yield order[index - distance].key;
  }
}

function reveal(scroller: HTMLElement, row: HTMLElement) {
  const box = row.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  const search = scroller.querySelector(
    '[data-testid="task-panel-bots-search-bar"]',
  );
  const top = search?.getBoundingClientRect().bottom ?? view.top;
  if (box.top < top) scroller.scrollTop += box.top - top;
  else if (box.bottom > view.bottom)
    scroller.scrollTop += box.bottom - view.bottom;
}

/** One owner per list that owns its focus. A request and passive recovery
 * share an origin, so losing the last page target still has a defined
 * fallback. */
export class PanelFocus {
  private origin: Origin | null = null;
  private request: PanelScroll | null = null;
  private lease: { key: string; release: () => void } | null = null;
  private skipped = new Set<string>();
  private view: Rows | null = null;
  private region: HTMLElement | null = null;
  recovering = false;

  get requested() {
    return this.request !== null;
  }

  private clear() {
    this.request = null;
    this.origin = null;
    this.skipped.clear();
    this.lease?.release();
    this.lease = null;
  }

  private remember(target: EventTarget | null) {
    this.clear();
    if (
      !(target instanceof HTMLButtonElement) ||
      !this.region?.contains(target) ||
      !this.view
    )
      return;
    const key = target.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
    if (!key) return;
    const index = this.view.indexes.get(key);
    if (index !== undefined)
      this.origin = {
        key,
        action: actionOf(target),
        button: target,
        order: this.view.rows,
        index,
      };
  }

  scroll = (next: PanelScroll) => {
    this.remember(next.origin);
    this.request = next;
  };

  attach(region: HTMLElement) {
    this.region = region;
    const doc = region.ownerDocument;
    const focus = () => this.remember(doc.activeElement);
    const intent = (event: Event) => {
      if (!(event.target instanceof Node) || !region.contains(event.target))
        this.clear();
      else if (this.request || this.lease) focus();
    };
    const blur = () => {
      // Chromium can blur a button just before React detaches it.
      const origin = this.origin;
      queueMicrotask(() => {
        if (
          origin &&
          this.origin === origin &&
          doc.activeElement === doc.body &&
          origin.button.isConnected &&
          available(origin.button)
        )
          this.clear();
      });
    };
    doc.addEventListener("focusin", focus, true);
    doc.addEventListener("focusout", blur, true);
    doc.addEventListener("pointerdown", intent, true);
    doc.addEventListener("keydown", intent, true);
    // A child can remove or disable a control without rendering the list.
    // An empty or fully repeated page only clears the pending attribute.
    const observer = new MutationObserver(() => this.restore());
    observer.observe(region, {
      childList: true,
      subtree: true,
      attributeFilter: [
        "disabled",
        "aria-disabled",
        "inert",
        "tabindex",
        "data-messages-pending",
      ],
    });
    return () => {
      observer.disconnect();
      doc.removeEventListener("focusin", focus, true);
      doc.removeEventListener("focusout", blur, true);
      doc.removeEventListener("pointerdown", intent, true);
      doc.removeEventListener("keydown", intent, true);
      this.clear();
      this.region = null;
      this.view = null;
    };
  }

  commit(view: Rows) {
    if (!this.view) {
      this.view = view;
      this.remember(this.region?.ownerDocument.activeElement ?? null);
      return;
    }
    this.view = view;
    this.restore();
  }

  private waitFor(key: string, view: Rows) {
    if (this.lease?.key === key) return;
    this.lease?.release();
    this.lease = { key, release: view.pin(key) };
  }

  private move(button: HTMLElement) {
    this.clear();
    this.recovering = true;
    try {
      button.focus({ preventScroll: true });
    } finally {
      this.recovering = false;
    }
    this.remember(button.ownerDocument.activeElement);
  }

  private explicit(region: HTMLElement, view: Rows, request: PanelScroll) {
    const scroller = region.parentElement;
    if (!scroller) return false;
    const keys =
      request.arrow === null ? request.keys : [...request.keys, request.arrow];
    for (const key of keys) {
      const index = view.indexes.get(key);
      if (
        index === undefined ||
        this.skipped.has(key) ||
        (request.focus && !view.canFocusRow(key))
      )
        continue;
      const row = region.querySelector<HTMLElement>(`[data-index="${index}"]`);
      if (!row) {
        this.waitFor(key, view);
        return true;
      }
      const actions = controls(row);
      const target =
        key === request.arrow
          ? actions.get("arrow")
          : (actions.get("primary") ?? actions.get("arrow"));
      if (request.focus && !target) {
        this.skipped.add(key);
        continue;
      }
      view.supersedeWidthAnchor();
      reveal(scroller, row);
      if (request.focus && target) this.move(target);
      return request.focus;
    }
    return false;
  }

  private tryRow(key: string, action: string, region: HTMLElement, view: Rows) {
    const index = view.indexes.get(key);
    if (index === undefined || this.skipped.has(key) || !view.canFocusRow(key))
      return false;
    const row = region.querySelector<HTMLElement>(`[data-index="${index}"]`);
    if (!row) {
      this.waitFor(key, view);
      return true;
    }
    const actions = controls(row);
    const exact = actions.get(action);
    if (
      !exact &&
      action.startsWith("message:") &&
      row.querySelector("[data-messages-pending]")
    ) {
      this.waitFor(key, view);
      return true;
    }
    const target = exact ?? primary(actions);
    if (!target) {
      this.skipped.add(key);
      return false;
    }
    this.move(target);
    return true;
  }

  private restore() {
    const { origin, region, view } = this;
    if (!origin || !region?.isConnected || !view) return;
    const doc = region.ownerDocument;
    if (doc.activeElement !== doc.body && doc.activeElement !== origin.button) {
      this.clear();
      return;
    }
    if (this.request) {
      if (this.explicit(region, view, this.request)) return;
      this.request = null;
      // Paging can reject a missing disclosure on a surviving parent.
      // Its title is still a valid neighbour of the departed More button.
      this.skipped.clear();
    }
    if (
      doc.activeElement === origin.button &&
      available(origin.button) &&
      actionOf(origin.button) === origin.action
    ) {
      if (this.lease || origin.order !== view.rows)
        this.remember(origin.button);
      return;
    }
    this.recover(origin, region, view);
  }

  private recover(origin: Origin, region: HTMLElement, view: Rows) {
    if (this.tryRow(origin.key, origin.action, region, view)) return;
    for (const key of neighbours(origin)) {
      if (this.tryRow(key, "primary", region, view)) return;
    }
    this.clear();
    const scroller = region.parentElement;
    if (!scroller) return;
    if (!view.phone()) {
      scroller
        .querySelector<HTMLInputElement>(
          '[data-testid="task-panel-bots-search-bar"] input',
        )
        ?.focus({ preventScroll: true });
      return;
    }
    // The filter that emptied the list, else the query's own way out.
    for (const testId of [
      "task-panel-bots-filter",
      "task-panel-bots-search-clear",
    ]) {
      const button = scroller.querySelector<HTMLButtonElement>(
        `button[data-testid="${testId}"]`,
      );
      if (button && available(button)) {
        button.focus({ preventScroll: true });
        return;
      }
    }
  }
}
