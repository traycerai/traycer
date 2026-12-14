/** A search updater, as a navigation carries one to keep or reshape the page's own search. */
type SearchUpdater = (
  previous: Readonly<Record<string, unknown>>,
) => Record<string, unknown>;

function isSearchUpdater(value: unknown): value is SearchUpdater {
  return typeof value === "function";
}

function isNavigationOptions(
  value: unknown,
): value is { readonly to: unknown; readonly search: unknown } {
  return typeof value === "object" && value !== null && "to" in value;
}

/** The `to` of a captured navigation. */
export function navigationTarget(options: unknown): unknown {
  if (!isNavigationOptions(options))
    throw new Error("expected navigate options");
  return options.to;
}

/** What a captured navigation's search makes of a page that carries none. */
export function searchOnEmptyPage(options: unknown): Record<string, unknown> {
  if (!isNavigationOptions(options))
    throw new Error("expected navigate options");
  if (!isSearchUpdater(options.search)) throw new Error("expected a search fn");
  return options.search({});
}
