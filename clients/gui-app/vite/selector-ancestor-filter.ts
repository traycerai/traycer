import { Buffer } from "node:buffer";
import { transform, type Selector, type SelectorComponent } from "lightningcss";
import type { Plugin } from "vite";

/**
 * # Selectors the style engine can file and reject cheaply
 *
 * Chromium files each rule under the most specific simple selector of its
 * rightmost compound (a tag, class, id or attribute) and tries it only on
 * elements that carry that key; a rule with no key is tried on every element.
 * Before matching a rule it also asks a Bloom filter of the element's
 * ancestors for each class, id, tag and attribute name the rule requires of an
 * ancestor, and rejects the rule when one is missing. Both read the selector's
 * own compounds, and see through a pseudo-class only when it wraps a single
 * compound. A selector list inside `:is()` / `:where()`, or a whole complex
 * selector inside one, hides its keys and its ancestors: `:is(.menu-item:focus
 * *)`, `:where(.space-y-1 > :not(:last-child))` and `:where(ul ul, ol ol)` are
 * tried on, and matched against, every element on every style recalc.
 *
 * Tailwind writes most of its child and descendant variants that way (`**:` is
 * `:is(& *)`, `*:` is `:is(& > *)`, `space-*` and `divide-*` are
 * `:where(& > :not(:last-child))`), typography writes its element rules as
 * `:where()` lists, and nesting flattens into the same shapes. With a long
 * reply on screen (45,000 elements) one tab switch spent most of its style
 * time matching such rules against elements none of them could match.
 *
 * This rewrite gives those rules their keys and ancestors back without
 * changing which elements they match or where they sit in the cascade:
 *
 * - A wrapper with several arguments becomes one selector per argument:
 *   `.a :where(b, c)` becomes `.a :where(b), .a :where(c)`. A rule applies to an
 *   element when any selector in its list matches, as it does when any argument
 *   of the wrapper does. `:where()` has zero specificity whatever it holds, so
 *   it is always split; `:is()` takes its highest argument's specificity, so it
 *   is split only when every argument has the same one.
 * - A single argument that is a complex selector, in the selector's FIRST
 *   compound, is spread over its compounds. `:is(A > B)` becomes `A > B`: a
 *   single-argument `:is()` has its argument's specificity. `:where(A > B)`
 *   becomes `:where(A) > :where(B)`, every part at zero specificity. Simple
 *   selectors beside the wrapper apply to the wrapped selector's subject and
 *   join its last compound (`:is(A > *):last-child` becomes
 *   `A > *:last-child`); a pseudo-element and what follows it keep their place
 *   at the end. Only the first compound: `X :is(A > B)` lets `X` be `A` itself,
 *   which `X A > B` does not, and `X + :is(A > B)` would gain matches.
 * - `:is()` is split or spread only when every simple selector it holds is a
 *   tag, class, id or attribute, or a pseudo-class every engine the apps run
 *   on understands. `:is()` is forgiving: an argument the engine cannot parse
 *   is dropped, where in a plain selector list it drops the whole rule. Split
 *   `:where()` arguments keep a `:where()` each, which stays forgiving.
 *
 * Left exactly as written:
 *
 * - a wrapped selector with sibling combinators only (`:where(hr + *)`): it
 *   names no ancestor, so spreading it gains nothing;
 * - a wrapped selector whose subject names no tag, class, id or attribute,
 *   beside a pseudo-class that reaches other elements
 *   (`:where(.a > *):not(.b *)`): spread, that walk would run on every
 *   candidate before the wrapped selector's own test, instead of after it;
 * - an `:is()` list whose arguments' specificities differ, or cannot be read
 *   from the selector alone (they contain `&`);
 * - a compound holding two wrapped complex selectors (`:is(A > B):is(C D)`):
 *   their two ancestor chains cannot be written as one;
 * - a selector whose lists would split into more than 64 selectors;
 * - `:not()`, `:has()` and every other pseudo-class with selector arguments:
 *   rewriting one changes what it means;
 * - a namespaced type beside a wrapper;
 * - every rule of a stylesheet that holds `@scope`, whose root and limit relate
 *   to a rule's compounds in ways a spread could change.
 *
 * It runs on every stylesheet Vite serves or bundles, so dev, the packaged
 * renderer and the phone app get the same rewrite (a minifier may re-wrap
 * some lists afterwards). Keep it in the normal order, with no `enforce`:
 * Vite turns a stylesheet into a JavaScript module in a step that runs before
 * any `enforce: "post"` plugin. A stylesheet lightningcss cannot parse is
 * left as it is.
 *
 * Only the selector text of a rewritten rule changes: the new selectors are
 * spliced over the old ones and every declaration, comment and at-rule stays
 * byte for byte as written. Reprinting the sheet through lightningcss would
 * drop vendor-prefixed declarations it judges redundant without targets,
 * `-webkit-backdrop-filter` among them, which the phone app's WebKit needs.
 * Each spliced span is parsed back first and must be the rule's own selector
 * list; a rule whose span is not keeps its selector.
 */
export function selectorAncestorFilter(): Plugin {
  return {
    name: "traycer:selector-ancestor-filter",
    transform(code, id) {
      if (!isPlainCssModule(id)) return null;
      const spread = spreadWrappedSelectors(code, id);
      if (spread === null) {
        this.warn(
          `left ${id} as written: its selectors could not be rewritten`,
        );
        return null;
      }
      return { code: spread, map: null };
    },
  };
}

/** `foo.css`, with or without Vite's query; not `?url`/`?raw`/`?inline` imports. */
function isPlainCssModule(id: string): boolean {
  const [path, query = ""] = id.split("?", 2);
  if (!path.endsWith(".css")) return false;
  return !/(^|&)(url|raw|inline)(&|=|$)/.test(query);
}

interface Rewrite {
  /** Where the rule's selector starts: a 0-based line, a 1-based UTF-16 column. */
  readonly line: number;
  readonly column: number;
  readonly original: Selector[];
  readonly selectors: Selector[];
}

/**
 * The stylesheet with every rewritten rule's selector text replaced and
 * everything else as written, or null when lightningcss cannot parse it.
 */
export function spreadWrappedSelectors(
  css: string,
  filename: string,
): string | null {
  if (css.includes("@scope")) return css;
  // lightningcss reads a leading byte-order mark as part of the first
  // selector, which a split would then copy into a second one.
  if (css.startsWith("\uFEFF")) return css;
  const rewrites: Rewrite[] = [];
  try {
    transform({
      filename,
      code: Buffer.from(css),
      minify: false,
      errorRecovery: false,
      visitor: {
        Rule: {
          style(rule) {
            const original = rule.value.selectors;
            const selectors = rewriteSelectorList(original);
            if (selectors === null) return;
            const { line, column } = rule.value.loc;
            rewrites.push({ line, column, original, selectors });
          },
        },
      },
    });
  } catch {
    return null;
  }
  if (rewrites.length === 0) return css;
  const lineStarts = cssLineStarts(css);
  const spans = rewrites.map((rewrite) => {
    const start = (lineStarts[rewrite.line] ?? 0) + rewrite.column - 1;
    return { start, end: preludeEnd(css, start) };
  });
  const parsedBack = parseSelectorLists(
    spans.map(({ start, end }) => (end === -1 ? "" : css.slice(start, end))),
  );
  const texts = printSelectorLists(
    rewrites.map((rewrite) => rewrite.selectors),
  );
  if (texts === null) return null;
  const splices = rewrites
    .map((rewrite, index) => ({
      ...(spans[index] ?? { start: -1, end: -1 }),
      text: texts[index] ?? "",
      verified:
        JSON.stringify(parsedBack[index] ?? null) ===
        JSON.stringify(rewrite.original),
    }))
    .filter(({ end, verified }) => end !== -1 && verified)
    .sort((a, b) => b.start - a.start);
  let out = css;
  for (const { start, end, text } of splices) {
    out = `${out.slice(0, start)}${text} ${out.slice(end)}`;
  }
  return out;
}

/**
 * Where each line starts, counting lines as the CSS tokenizer does: a line
 * ends at `\r\n`, `\r`, `\n` or a form feed.
 */
function cssLineStarts(css: string): number[] {
  const starts = [0];
  for (let index = 0; index < css.length; index += 1) {
    const char = css[index];
    if (char === "\r" && css[index + 1] === "\n") index += 1;
    if (char === "\n" || char === "\r" || char === "\f") {
      starts.push(index + 1);
    }
  }
  return starts;
}

/** The rule's selector list rewritten, or null when no selector in it changes. */
function rewriteSelectorList(selectors: Selector[]): Selector[] | null {
  const out: Selector[] = [];
  let changed = false;
  for (const selector of selectors) {
    const rewritten = rewriteSelector(selector);
    if (rewritten === null) {
      out.push(selector);
      continue;
    }
    changed = true;
    out.push(...rewritten);
  }
  return changed ? out : null;
}

/**
 * The index of the `{` that ends the selector starting at `start`, skipping
 * comments, strings, brackets, parentheses and escapes; -1 when there is none.
 */
function preludeEnd(css: string, start: number): number {
  let depth = 0;
  for (let index = start; index < css.length; index += 1) {
    const char = css[index];
    if (char === "\\") {
      index += 1;
    } else if (char === "/" && css[index + 1] === "*") {
      const close = css.indexOf("*/", index + 2);
      if (close === -1) return -1;
      index = close + 1;
    } else if (char === '"' || char === "'") {
      const close = css.indexOf(char, index + 1);
      if (close === -1) return -1;
      index = close;
    } else if (char === "(" || char === "[") {
      depth += 1;
    } else if (char === ")" || char === "]") {
      depth -= 1;
    } else if (char === "{" && depth === 0) {
      return index;
    }
  }
  return -1;
}

/** Opens the marker rule between two stub rules; no stylesheet of ours uses the attribute. */
const MARK = "[data-splice-mark";

/**
 * Each selector list as CSS text, printed by lightningcss in one pass through
 * a stub stylesheet: one rule per list, each followed by a marker rule.
 * lightningcss drops an empty rule, merges neighbours that share selectors or
 * declarations, and removes a rule a later one with the same selectors fully
 * overrides. So each stub declares a property of its own name, and the
 * markers keep two stubs from ever touching.
 */
function printSelectorLists(lists: Selector[][]): string[] | null {
  let next = 0;
  const printed = transform({
    filename: "selectors.css",
    code: Buffer.from(
      lists
        .map((_, index) => `a{--x${index}:0}${MARK}="${index}"]{--m:0}`)
        .join(""),
    ),
    minify: false,
    visitor: {
      Rule: {
        style(rule) {
          if (rule.value.selectors[0]?.[0]?.type !== "type") return;
          if (next >= lists.length) return;
          const selectors = lists[next];
          next += 1;
          return { ...rule, value: { ...rule.value, selectors } };
        },
      },
    },
  }).code.toString();
  const chunks = printed.split(
    /\[data-splice-mark="\d+"\]\s*\{\s*--m: 0;\s*\}/,
  );
  const texts: string[] = [];
  for (const [index, chunk] of chunks.slice(0, lists.length).entries()) {
    const stub = new RegExp(`\\{\\s*--x${index}: 0;\\s*\\}\\s*$`);
    if (!stub.test(chunk)) return null;
    texts.push(chunk.replace(stub, "").trim());
  }
  return texts.length === lists.length ? texts : null;
}

/**
 * Each selector text parsed by lightningcss in one pass, through the same
 * stub-and-marker sheet `printSelectorLists` prints from; null for a text it
 * cannot parse, and for every text when the sheet does not parse.
 */
function parseSelectorLists(texts: string[]): (Selector[] | null)[] {
  const parsed: (Selector[] | null)[] = texts.map(() => null);
  try {
    let next = 0;
    transform({
      filename: "selectors.css",
      code: Buffer.from(
        texts
          .map(
            (text, index) => `${text}{--x${index}:0}${MARK}="${index}"]{--m:0}`,
          )
          .join(""),
      ),
      minify: false,
      errorRecovery: true,
      visitor: {
        Rule: {
          style(rule) {
            const [only] = rule.value.selectors;
            const marker = only.length === 1 ? only[0] : null;
            if (
              rule.value.selectors.length === 1 &&
              marker !== null &&
              marker.type === "attribute" &&
              marker.name === "data-splice-mark" &&
              marker.operation !== null &&
              marker.operation !== undefined
            ) {
              next = Number(marker.operation.value) + 1;
              return;
            }
            if (next < parsed.length) parsed[next] = rule.value.selectors;
          },
        },
      },
    });
  } catch {
    return texts.map(() => null);
  }
  return parsed;
}

type PseudoWrapper = Extract<
  SelectorComponent,
  { type: "pseudo-class"; kind: "is" | "where" }
>;

const MAX_SPLIT = 64;

/** The selectors that replace `selector`, or null when it stays as written. */
function rewriteSelector(selector: Selector): Selector[] | null {
  const split = splitWrapperLists(selector);
  let changed = split.length > 1;
  const out = split.map((one) => {
    const spread = spreadSelector(one);
    if (spread === null) return one;
    changed = true;
    return spread;
  });
  return changed ? out : null;
}

/** One selector per combination of split wrapper arguments; `[selector]` when none split. */
function splitWrapperLists(selector: Selector): Selector[] {
  let results: Selector[] = [[]];
  for (const component of selector) {
    const options = isWrapper(component) ? splitOptions(component) : null;
    if (options === null) {
      results = results.map((partial) => [...partial, component]);
      continue;
    }
    results = results.flatMap((partial) =>
      options.map((option) => [...partial, option]),
    );
    if (results.length > MAX_SPLIT) return [selector];
  }
  return results;
}

/** The single-argument wrappers a list wrapper splits into, or null to keep it. */
function splitOptions(wrapper: PseudoWrapper): SelectorComponent[] | null {
  if (wrapper.selectors.length < 2) return null;
  if (
    wrapper.kind === "is" &&
    !(
      wrapper.selectors.every(understoodEverywhere) &&
      sameSpecificity(wrapper.selectors)
    )
  ) {
    return null;
  }
  return wrapper.selectors.map((argument) => ({
    type: "pseudo-class",
    kind: wrapper.kind,
    selectors: [argument],
  }));
}

function sameSpecificity(selectors: Selector[]): boolean {
  if (selectors.length === 0) return false;
  const first = specificity(selectors[0]);
  if (first === null) return false;
  return selectors.every((selector) => {
    const each = specificity(selector);
    return each !== null && compare(each, first) === 0;
  });
}

type Specificity = readonly [number, number, number];

function compare(a: Specificity, b: Specificity): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** A selector's specificity, or null when the selector alone does not decide it. */
function specificity(selector: Selector): Specificity | null {
  let total: Specificity = [0, 0, 0];
  for (const component of selector) {
    const part = componentSpecificity(component);
    if (part === null) return null;
    total = [total[0] + part[0], total[1] + part[1], total[2] + part[2]];
  }
  return total;
}

function componentSpecificity(
  component: SelectorComponent,
): Specificity | null {
  switch (component.type) {
    case "combinator":
    case "universal":
    case "namespace":
      return [0, 0, 0];
    case "id":
      return [1, 0, 0];
    case "class":
    case "attribute":
      return [0, 1, 0];
    case "type":
      return [0, 0, 1];
    case "pseudo-element":
      return "selectors" in component || "selector" in component
        ? null
        : [0, 0, 1];
    case "pseudo-class":
      return pseudoClassSpecificity(component);
    default:
      return null;
  }
}

function pseudoClassSpecificity(
  component: Extract<SelectorComponent, { type: "pseudo-class" }>,
): Specificity | null {
  if (component.kind === "where") return [0, 0, 0];
  if (component.kind === "host") return null;
  let highest: Specificity = [0, 0, 0];
  for (const argument of selectorArguments(component)) {
    const each = specificity(argument);
    if (each === null) return null;
    if (compare(each, highest) > 0) highest = each;
  }
  switch (component.kind) {
    case "is":
    case "not":
    case "has":
    case "any":
      return highest;
    default:
      // The pseudo-class itself, plus an `of` list's highest (`:nth-child(2 of .x)`).
      return [highest[0], highest[1] + 1, highest[2]];
  }
}

/**
 * The selector with the single wrapped complex selector of its first compound
 * spread, or null. A wrapper further right is never spread: what sits to its
 * left may match one of the wrapped selector's own elements.
 */
function spreadSelector(selector: Selector): Selector | null {
  const [first, ...others] = splitCompounds(selector);
  const spread = spreadCompound(first.compound);
  if (spread === null) return null;
  const out: SelectorComponent[] = [...spread];
  for (const part of others) {
    if (part.combinator !== null) out.push(part.combinator);
    out.push(...part.compound);
  }
  return out;
}

interface CompoundPart {
  readonly combinator: SelectorComponent | null;
  readonly compound: SelectorComponent[];
}

function splitCompounds(selector: Selector): CompoundPart[] {
  const parts: CompoundPart[] = [{ combinator: null, compound: [] }];
  for (const component of selector) {
    if (component.type === "combinator") {
      parts.push({ combinator: component, compound: [] });
      continue;
    }
    parts[parts.length - 1]?.compound.push(component);
  }
  return parts;
}

function isWrapper(component: SelectorComponent): component is PseudoWrapper {
  return (
    component.type === "pseudo-class" &&
    (component.kind === "is" || component.kind === "where")
  );
}

/** One compound with its single wrapped complex selector spread, or null. */
function spreadCompound(
  compound: SelectorComponent[],
): SelectorComponent[] | null {
  const wrapped = compound.filter(
    (component): component is PseudoWrapper =>
      isWrapper(component) &&
      component.selectors.length === 1 &&
      (component.selectors[0] ?? []).some((c) => c.type === "combinator"),
  );
  if (wrapped.length !== 1) return null;
  const [wrapper] = wrapped;
  const [argument] = wrapper.selectors;
  if (!argument.some(namesAncestor)) return null;
  if (wrapper.kind === "is" && !understoodEverywhere(argument)) return null;
  if (compound.some((component) => component.type === "namespace")) return null;
  const inner = splitCompounds(spreadSelector(argument) ?? argument);
  const subject = inner[inner.length - 1]?.compound ?? [];
  const rest = compound.filter((component) => component !== wrapper);
  if (rest.some(walksOtherElements) && !subject.some(isKey)) return null;
  const out: SelectorComponent[] = [];
  for (const [index, part] of inner.entries()) {
    if (index > 0 && part.combinator !== null) out.push(part.combinator);
    const merged =
      index === inner.length - 1
        ? mergeSubject(wrapper.kind, part.compound, rest)
        : rewrapCompound(wrapper.kind, part.compound);
    if (merged === null) return null;
    out.push(...merged);
  }
  return out;
}

/**
 * Pseudo-classes every engine the apps run on parses: unwrapping or splitting
 * an `:is()` that holds any other could drop a whole rule where the engine
 * does not know it (`:open` and `:popover-open` on the phone's WebKit).
 */
const UNDERSTOOD_PSEUDO_CLASSES = new Set<string>([
  "hover",
  "active",
  "focus",
  "focus-visible",
  "focus-within",
  "checked",
  "disabled",
  "enabled",
  "empty",
  "first-child",
  "last-child",
  "only-child",
  "first-of-type",
  "last-of-type",
  "only-of-type",
  "nth-child",
  "nth-last-child",
  "nth-of-type",
  "nth-last-of-type",
  "root",
  "not",
  "is",
  "where",
]);

/** Every simple selector in `selector` is one every engine the apps run on parses. */
function understoodEverywhere(selector: Selector): boolean {
  return selector.every((component) => {
    switch (component.type) {
      case "combinator":
        return (
          component.value === "descendant" ||
          component.value === "child" ||
          component.value === "next-sibling" ||
          component.value === "later-sibling"
        );
      case "universal":
      case "type":
      case "class":
      case "id":
      case "attribute":
        return true;
      case "pseudo-class":
        return (
          UNDERSTOOD_PSEUDO_CLASSES.has(component.kind) &&
          selectorArguments(component).every(understoodEverywhere)
        );
      default:
        return false;
    }
  });
}

/**
 * A descendant or child combinator: what the ancestor filter can use. A
 * selector wrapped around sibling combinators only gains nothing from being
 * spread.
 */
function namesAncestor(component: SelectorComponent): boolean {
  return (
    component.type === "combinator" &&
    (component.value === "descendant" || component.value === "child")
  );
}

/** A simple selector the style engine can file a rule under. */
function isKey(component: SelectorComponent): boolean {
  return (
    component.type === "type" ||
    component.type === "class" ||
    component.type === "id" ||
    component.type === "attribute"
  );
}

/**
 * A pseudo-class whose argument reaches other elements (`:not(.x *)`,
 * `:has(> img)`): costly to test on every candidate.
 */
function walksOtherElements(component: SelectorComponent): boolean {
  if (component.type !== "pseudo-class") return false;
  return selectorArguments(component).some((selector) =>
    selector.some(
      (part) => part.type === "combinator" || walksOtherElements(part),
    ),
  );
}

/** The selectors a pseudo-class takes as its argument; none for most. */
function selectorArguments(
  component: Extract<SelectorComponent, { type: "pseudo-class" }>,
): Selector[] {
  switch (component.kind) {
    case "not":
    case "is":
    case "where":
    case "any":
    case "has":
      return component.selectors;
    case "host":
      return component.selectors ? [component.selectors] : [];
    case "nth-child":
    case "nth-last-child":
      return component.of ?? [];
    default:
      return [];
  }
}

/**
 * A compound taken out of `:is()` as it is; one taken out of `:where()`
 * re-wrapped, so it keeps zero specificity. A compound that is only the
 * universal selector needs no wrapper.
 */
function rewrapCompound(
  kind: "is" | "where",
  compound: SelectorComponent[],
): SelectorComponent[] {
  if (kind === "is") return compound;
  if (compound.length === 1 && compound[0]?.type === "universal") {
    return compound;
  }
  return [{ type: "pseudo-class", kind: "where", selectors: [compound] }];
}

/**
 * The wrapped selector's subject compound joined with the simple selectors
 * that sat beside the wrapper, in a valid order: the type or universal
 * selector first; the first pseudo-element and everything written after it
 * last, in their written order (`::-webkit-scrollbar-thumb:hover` is a hovered
 * thumb). Null when both name a different type, which no single compound can
 * spell.
 */
function mergeSubject(
  kind: "is" | "where",
  subject: SelectorComponent[],
  rest: SelectorComponent[],
): SelectorComponent[] | null {
  const firstPseudoElement = rest.findIndex((c) => c.type === "pseudo-element");
  const beside =
    firstPseudoElement === -1 ? rest : rest.slice(0, firstPseudoElement);
  const tail = firstPseudoElement === -1 ? [] : rest.slice(firstPseudoElement);
  const joined = [...rewrapCompound(kind, subject), ...beside];
  const types = joined.filter((c) => c.type === "type");
  if (types.length > 1) return null;
  const head =
    types.length === 1
      ? types
      : joined.filter((c) => c.type === "universal").slice(0, 1);
  const middle = joined.filter(
    (c) => c.type !== "type" && c.type !== "universal",
  );
  return [...head, ...middle, ...tail];
}
