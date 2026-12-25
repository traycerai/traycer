import typography from "@tailwindcss/typography";
import plugin from "tailwindcss/plugin";

type PluginCreator = Parameters<typeof plugin>[0];
type PluginConfig = Parameters<typeof plugin>[1];
type PluginAPI = Parameters<PluginCreator>[0];
type VariantName = Parameters<PluginAPI["addVariant"]>[0];
type VariantDefinition = Parameters<PluginAPI["addVariant"]>[1];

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
 */
export function rewriteProseClassAttributeSelectors<T>(value: T): T {
  if (typeof value === "string") {
    return value
      .replaceAll('[class~="not-prose"]', ".not-prose")
      .replaceAll('[class~="lead"]', ".lead") as T;
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) =>
      rewriteProseClassAttributeSelectors(item),
    ) as T;
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        rewriteProseClassAttributeSelectors(key),
        rewriteProseClassAttributeSelectors(entry),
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
      api.addVariant(name, rewriteProseClassAttributeSelectors(definition));
    },
    addComponents: (...args: Parameters<PluginAPI["addComponents"]>) => {
      api.addComponents(rewriteProseClassAttributeSelectors(args[0]), args[1]);
    },
  });
}, base.config);

export default typographyWithoutClassAttributeInvalidation;
