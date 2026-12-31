interface SupportedHighlightsAPI {
  set(name: string, highlight: Highlight): void;
  delete(name: string): void;
}

export function getHighlights(): SupportedHighlightsAPI | null {
  if (typeof CSS === "undefined" || typeof Highlight === "undefined")
    return null;
  const registry = (CSS as { highlights: SupportedHighlightsAPI | undefined })
    .highlights;
  return registry ?? null;
}

/** CSS declarations for the hits and for the current one. */
export interface HighlightStyle {
  readonly match: string;
  readonly active: string;
}

export const THEME_HIGHLIGHT: HighlightStyle = {
  match: `background-color: color-mix(in srgb, var(--primary) 35%, transparent);
  color: inherit;`,
  active: `background-color: color-mix(in srgb, var(--primary) 75%, transparent);
  color: var(--primary-foreground);`,
};

/** For pages and documents, whose paper does not follow the app's theme. */
export const PAPER_HIGHLIGHT: HighlightStyle = {
  match: "background-color: rgb(250 204 21 / 45%);",
  active: "background-color: rgb(249 115 22); color: rgb(0 0 0);",
};

let nextHighlightId = 1;

/** Owns only its ranges and styles, even when viewers share a document. */
export class RangeHighlighter {
  private readonly matchName: string;
  private readonly activeName: string;
  private styleElement: HTMLStyleElement | null = null;

  constructor(private readonly style: HighlightStyle) {
    const id = nextHighlightId++;
    this.matchName = `traycer-find-match-${id}`;
    this.activeName = `traycer-find-active-${id}`;
  }

  paint(
    root: HTMLElement,
    ranges: readonly Range[],
    activeIndex: number,
  ): void {
    this.paintRanges(
      root,
      ranges,
      activeIndex >= 0 ? (ranges.at(activeIndex) ?? null) : null,
    );
  }

  /** `active` is painted as the active match; every other range as a match. */
  paintRanges(
    root: HTMLElement,
    ranges: readonly Range[],
    active: Range | null,
  ): void {
    const registry = getHighlights();
    if (registry === null) return;
    if (ranges.length === 0 && active === null) {
      this.clear();
      return;
    }
    this.ensureStyle(root);
    const others = ranges.filter((range) => range !== active);
    if (others.length > 0) {
      // Added one by one: a long document has more hits than a call takes
      // arguments.
      const highlight = new Highlight();
      for (const range of others) highlight.add(range);
      registry.set(this.matchName, highlight);
    } else {
      registry.delete(this.matchName);
    }
    if (active !== null) {
      registry.set(this.activeName, new Highlight(active));
    } else {
      registry.delete(this.activeName);
    }
  }

  clear(): void {
    const registry = getHighlights();
    registry?.delete(this.matchName);
    registry?.delete(this.activeName);
  }

  dispose(): void {
    this.clear();
    this.styleElement?.remove();
    this.styleElement = null;
  }

  private ensureStyle(root: HTMLElement): void {
    const tree = root.getRootNode();
    const styleRoot =
      tree instanceof ShadowRoot ? tree : root.ownerDocument.head;
    if (this.styleElement === null) {
      const style = root.ownerDocument.createElement("style");
      style.dataset.traycerFindHighlight = this.matchName;
      style.textContent = `
::highlight(${this.matchName}) { ${this.style.match} }
::highlight(${this.activeName}) { ${this.style.active} }`;
      this.styleElement = style;
    }
    if (this.styleElement.parentNode !== styleRoot)
      styleRoot.append(this.styleElement);
  }
}
