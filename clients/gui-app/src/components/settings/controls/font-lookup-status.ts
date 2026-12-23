/** Map the installed-font query to the picker's visible lookup states. */
export function fontLookupStatus(query: {
  readonly isPending: boolean;
  readonly isError: boolean;
}): "loading" | "failed" | "ready" {
  if (query.isPending) return "loading";
  if (query.isError) return "failed";
  return "ready";
}
