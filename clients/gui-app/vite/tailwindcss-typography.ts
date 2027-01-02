import typography from "@tailwindcss/typography";
import plugin from "tailwindcss/plugin";

type PluginCreator = Parameters<typeof plugin>[0];
type PluginConfig = Parameters<typeof plugin>[1];
type PluginAPI = Parameters<PluginCreator>[0];
type VariantName = Parameters<PluginAPI["addVariant"]>[0];
type VariantDefinition = Parameters<PluginAPI["addVariant"]>[1];

const BLOCKS_WITH_MARGIN =
  "h1, h2, h3, h4, h5, h6, p, ul, ol, menu, dl, blockquote, figure, picture, img, video, pre, table, hr, .lead";

/**
 * `@tailwindcss/typography` emits `:not(:where([class~="not-prose"], [class~="not-prose"] *))`
 * on every `.prose` rule. In Blink, `[class~=...] *` registers universal `class`-attribute
 * subtree invalidation rather than per-class `.not-prose` invalidation, forcing full style
 * recalculation across every descendant paragraph and inline span whenever `.ProseMirror`
 * (`ProseMirror-focused` on focus/blur) or any ancestor pane toggles a class.
 *
 * Rewriting `[class~="not-prose"]` to `.not-prose` (and `[class~="lead"]` to `.lead`) keeps
 * identical selector semantics and `:where(...)` `(0,0,0)` specificity while letting Blink
 * bucket invalidation under `.not-prose` alone.
 *
 * `h2 + *` and its like name no element they apply to. Blink then restyles the
 * whole of any parent that gains or loses a child, and every menu, tooltip and
 * dialog is a child of `<body>`. The rule only takes a top margin away, so it
 * names the blocks that have one; a `div` has none to lose.
 */
export function rewriteProseSelectors<T>(value: T): T {
  if (typeof value === "string") {
    return value
      .replaceAll('[class~="not-prose"]', ".not-prose")
      .replaceAll('[class~="lead"]', ".lead")
      .replaceAll(" + *", ` + :is(${BLOCKS_WITH_MARGIN})`) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) => rewriteProseSelectors(item)) as T;
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        rewriteProseSelectors(key),
        rewriteProseSelectors(entry),
      ]),
    ) as T;
  }
  return value;
}

function resolveTypographyBase(): {
  readonly handler: PluginCreator;
  readonly config: PluginConfig;
} {
  const raw: unknown = typography();
  if (
    typeof raw !== "object" ||
    raw === null ||
    !("handler" in raw) ||
    typeof raw.handler !== "function"
  ) {
    throw new Error("Unexpected @tailwindcss/typography plugin shape");
  }
  const handler = raw.handler as PluginCreator;
  const config =
    "config" in raw && typeof raw.config === "object" && raw.config !== null
      ? (raw.config as PluginConfig)
      : undefined;
  return { handler, config };
}

const base = resolveTypographyBase();

const typographyWithoutClassAttributeInvalidation = plugin((api: PluginAPI) => {
  base.handler({
    ...api,
    addVariant: (name: VariantName, definition: VariantDefinition) => {
      api.addVariant(name, rewriteProseSelectors(definition));
    },
    addComponents: (...args: Parameters<PluginAPI["addComponents"]>) => {
      api.addComponents(rewriteProseSelectors(args[0]), args[1]);
    },
  });
}, base.config);

export default typographyWithoutClassAttributeInvalidation;
