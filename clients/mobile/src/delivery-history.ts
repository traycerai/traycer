/**
 * What this app remembers of the URLs it has handled. Capacitor can report the
 * same launch again after WebView replacement or activity recreation, so the
 * history outlives the WebView. It holds digests with their deadlines, one a
 * line, never a URL.
 */

// The OS accepts links from any sender, so the history is bounded too.
const MAX_DELIVERIES = 128;
export const HISTORY_MS = 24 * 60 * 60 * 1000;

export function isLive(expiry: number | undefined, now: number): boolean {
  return expiry !== undefined && expiry > now;
}

export function trimOldest<T>(entries: Map<string, T>): void {
  while (entries.size > MAX_DELIVERIES) {
    const oldest = entries.keys().next();
    if (!oldest.done) entries.delete(oldest.value);
  }
}

export function parseHistory(history: string): Map<string, number> {
  const delivered = new Map<string, number>();
  for (const line of history.split("\n")) {
    const match = /^([a-f0-9]{64}) ([0-9]{1,16})$/.exec(line);
    if (match) delivered.set(match[1], Number(match[2]));
  }
  trimOldest(delivered);
  return delivered;
}

export function formatHistory(delivered: ReadonlyMap<string, number>): string {
  return Array.from(
    delivered,
    ([digest, expiry]) => `${digest} ${expiry}`,
  ).join("\n");
}
