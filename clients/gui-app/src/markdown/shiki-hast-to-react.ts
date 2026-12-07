import type { ElementContent, Properties, Root } from "hast";
import { createElement, type CSSProperties, type ReactNode } from "react";

/**
 * Shiki's highlighted tree, drawn as React elements directly.
 *
 * The tree is what `codeToHtml` serializes, so drawing it skips the HTML
 * string, its sanitizing and its parse back into elements, and produces the
 * same DOM: Shiki emits only `pre`, `code` and `span`, with `class`, `style`
 * and `tabindex`, and text (which React escapes). Anything else Shiki might
 * emit is dropped, so a theme can reach no other element, attribute or style
 * property; the identity test against the sanitized path fails if Shiki ever
 * starts emitting something this drops.
 */
export interface ShikiReactRender {
  readonly node: ReactNode;
  /** The `span` elements drawn, what the highlight cache weighs. */
  readonly spans: number;
}

const SHIKI_TAGS = new Set(["pre", "code", "span"]);

/** The style properties Shiki writes, by their React names. */
const SHIKI_STYLE_PROPERTIES: ReadonlyMap<string, keyof CSSProperties> =
  new Map([
    ["color", "color"],
    ["background-color", "backgroundColor"],
    ["font-style", "fontStyle"],
    ["font-weight", "fontWeight"],
    ["text-decoration", "textDecoration"],
  ]);

/**
 * One frozen style object per distinct style string: a theme writes a few
 * dozen, and a long fence draws tens of thousands of spans with them. Bounded
 * so an unusual custom theme cannot grow it without limit; past the bound a
 * style string gets its own object, as every span did before.
 */
const SHARED_STYLE_LIMIT = 4096;
const sharedStyles = new Map<string, CSSProperties | null>();

/**
 * One highlighted run of a fence's lines: what Shiki put inside its `code`,
 * drawn, and the `pre` and `code` attributes around it (they follow the theme
 * alone, so every run of a fence has the same).
 */
export interface ShikiRun {
  readonly pre: Properties;
  readonly code: Properties;
  readonly children: readonly ReactNode[];
  readonly spans: number;
}

/** Null when the tree is not Shiki's `pre > code` shape. */
export function shikiRunToReact(root: Root): ShikiRun | null {
  const [pre] = root.children;
  if (root.children.length !== 1 || pre.type !== "element") return null;
  const [code] = pre.children;
  if (pre.tagName !== "pre" || pre.children.length !== 1) return null;
  if (code.type !== "element" || code.tagName !== "code") return null;
  const counter = { spans: 0 };
  const children: ReactNode[] = [];
  for (const child of code.children) {
    const rendered = renderNode(child, counter);
    if (rendered !== null) children.push(rendered);
  }
  return {
    pre: pre.properties,
    code: code.properties,
    children,
    spans: counter.spans,
  };
}

/**
 * A fence drawn from its runs in order, the elements one run of the whole
 * fence would draw: each run ends on a line without its newline, so the
 * newline between two runs goes between their children.
 */
export function shikiRunsToReact(
  runs: readonly [ShikiRun, ...ShikiRun[]],
): ShikiReactRender {
  const [first] = runs;
  const children: ReactNode[] = [...first.children];
  let spans = first.spans;
  for (const run of runs.slice(1)) {
    children.push("\n", ...run.children);
    spans += run.spans;
  }
  const code = createElement(
    "code",
    elementProps(first.code, null),
    ...children,
  );
  return {
    node: [createElement("pre", elementProps(first.pre, 0), code)],
    spans,
  };
}

function renderNode(
  node: ElementContent,
  counter: { spans: number },
): ReactNode {
  if (node.type === "text") return node.value;
  if (node.type !== "element" || !SHIKI_TAGS.has(node.tagName)) return null;
  if (node.tagName === "span") counter.spans += 1;
  const children: ReactNode[] = [];
  for (const child of node.children) {
    const rendered = renderNode(child, counter);
    if (rendered !== null) children.push(rendered);
  }
  return createElement(
    node.tagName,
    elementProps(node.properties, null),
    ...children,
  );
}

/** Attributes in the order Shiki wrote them, as the serialized HTML had them. */
function elementProps(
  properties: Properties,
  key: number | null,
): Record<string, string | number | CSSProperties> {
  const props: Record<string, string | number | CSSProperties> = {};
  if (key !== null) props.key = key;
  for (const [name, value] of Object.entries(properties)) {
    if (name === "class" || name === "className") {
      const className = Array.isArray(value) ? value.join(" ") : value;
      if (typeof className === "string") props.className = className;
    } else if (name === "style") {
      const style = typeof value === "string" ? sharedStyle(value) : null;
      if (style !== null) props.style = style;
    } else if (name === "tabindex" || name === "tabIndex") {
      if (typeof value === "string" || typeof value === "number") {
        props.tabIndex = value;
      }
    }
  }
  return props;
}

function sharedStyle(value: string): CSSProperties | null {
  const shared = sharedStyles.get(value);
  if (shared !== undefined) return shared;
  const style = parseShikiStyle(value);
  if (sharedStyles.size < SHARED_STYLE_LIMIT) sharedStyles.set(value, style);
  return style;
}

/**
 * Split as the sanitized path's attribute parser does (on `;`, then the first
 * `:`), keeping only Shiki's properties: a custom theme value carrying another
 * declaration (`#fff; position: fixed`) no longer reaches the DOM.
 */
function parseShikiStyle(value: string): CSSProperties | null {
  const style: Record<string, string> = {};
  let any = false;
  for (const declaration of value.split(";")) {
    const separator = declaration.indexOf(":");
    if (separator === -1) continue;
    const property = SHIKI_STYLE_PROPERTIES.get(
      declaration.slice(0, separator).trim(),
    );
    const propertyValue = declaration.slice(separator + 1).trim();
    if (property === undefined || propertyValue.length === 0) continue;
    style[property] = propertyValue;
    any = true;
  }
  return any ? Object.freeze(style) : null;
}
