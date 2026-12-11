const HASHES = /[0-9a-f]{64}/g;

/**
 * Adds every 64-hex run in this origin's localStorage and this window's
 * sessionStorage, keys and values, to `into`. Rows another window wrote are
 * there whether or not this window's stores have read them, so this is what
 * roots them. Over-matching only keeps bytes. Throws when storage cannot be
 * read.
 */
export function addStoredImageHashes(into: Set<string>): void {
  for (const storage of [window.localStorage, window.sessionStorage]) {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key === null) continue;
      for (const match of key.matchAll(HASHES)) into.add(match[0]);
      const value = storage.getItem(key);
      if (value === null) continue;
      for (const match of value.matchAll(HASHES)) into.add(match[0]);
    }
  }
}
