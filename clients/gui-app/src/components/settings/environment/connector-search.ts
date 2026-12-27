import {
  isCommandLine,
  webAddress,
} from "@traycer/protocol/environment/custom-connector-paste";

/** The search field takes ordinary words too, unlike the custom form. */
export function customConnectorSeed(search: string): string {
  const text = search.trim();
  return webAddress(text) !== null || isCommandLine(text) ? text : "";
}

/** One adjacent swap, or one extra, missing or mistyped letter in a longer name. */
function nearMiss(query: string, name: string): boolean {
  if (Math.abs(query.length - name.length) > 1) return false;
  let i = 0;
  while (i < query.length && query[i] === name[i]) i++;
  if (query.length === name.length) {
    if (i === query.length) return false;
    if (query[i] === name[i + 1] && query[i + 1] === name[i])
      return query.slice(i + 2) === name.slice(i + 2);
    return name.length >= 6 && query.slice(i + 1) === name.slice(i + 1);
  }
  if (name.length < 5) return false;
  return query.length > name.length
    ? query.slice(i + 1) === name.slice(i)
    : query.slice(i) === name.slice(i + 1);
}

/** Only suggest a name when exactly one of the page's connectors fits. */
export function connectorSuggestion(
  search: string,
  entries: readonly { readonly name: string }[],
): string | null {
  const query = search.trim().toLowerCase();
  if (query.length < 4) return null;
  let suggestion: string | null = null;
  for (const { name } of entries) {
    if (!nearMiss(query, name.toLowerCase())) continue;
    if (suggestion !== null && suggestion !== name) return null;
    suggestion = name;
  }
  return suggestion;
}
