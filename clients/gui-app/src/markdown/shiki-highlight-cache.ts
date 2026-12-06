import type { ReactNode } from "react";
import { contentFingerprint } from "@/lib/text-hash";

/**
 * Global MRU cache for finished highlight renders.
 *
 * Values are the FINAL React nodes (post `codeToHtml` AND post
 * DOMPurify-sanitize + HTML→React parse), so a hit skips the entire per-block
 * pipeline - which matters because the sanitize+parse step is a meaningful
 * share of each highlight's cost. React elements are immutable descriptors,
 * so the same node tree can be rendered by any number of consumers.
 *
 * One module-level cache serves every markdown surface (chat tiles, plan
 * views, file previews): re-opening a warm chat re-paints its code blocks
 * without re-running shiki. Keyed by (theme, lang, hash-of-code) so light/dark
 * and preset swaps never collide; old-theme entries age out via the budget.
 *
 * Bounded by ESTIMATED RETAINED BYTES rather than by entry count or by output
 * characters. Block sizes vary by ~1000x, so an entry cap bounds memory
 * poorly - but counting highlighted-HTML characters was the deeper mistake:
 * what is retained is a parsed React element tree, not the HTML string it was
 * parsed from. Each shiki span becomes an element object plus a props object
 * plus a style object, so the live footprint runs roughly an order of
 * magnitude above the character count that used to be budgeted. The previous
 * 20M-character bound therefore admitted a cache measured in hundreds of
 * megabytes while reporting itself as bounded.
 *
 * Every fenced block reads and writes through its own
 * {@link HighlightCacheSlot}, which owns at most one entry: the one its block
 * shows now. Tailmark caches a streaming block's highlighted prefix whenever
 * the code holds still for its settle window, and a hidden chat's flush cadence
 * outlasts that window, so a block would otherwise leave one entry per prefix.
 * An entry goes when the last block that owns it moves to other code; a
 * settled block's entry outlives its block, for the block's next mount.
 */

/**
 * Bytes retained per character of highlighted HTML. A shiki span is roughly
 * `<span style="color:#RRGGBB">token</span>` - about 40 characters that parse
 * into an element object, a props object, a style object, and the token
 * string, landing near 300 bytes. That is ~8 bytes per character; 10 keeps a
 * margin without pretending to more precision than an estimate has.
 *
 * It is an estimate, and the safe direction is over-eviction: too high only
 * costs re-highlights, while too low re-creates the unbounded-cache bug.
 */
export const ESTIMATED_BYTES_PER_HTML_CHAR = 10;

/** ~6.4M characters of highlighted HTML at the factor above. */
// Sized so the byte budget does not quietly shrink the cache's working set:
// the previous character-count bound admitted ~20M highlighted-HTML chars,
// which at the estimate below is ~200 MB. Dropping straight to 64 MB cut
// capacity ~3x and would have traded a measured memory win for unmeasured
// re-highlight CPU on scrollback. 128 MB keeps most of the old working set
// while still bounding what the cache can retain.
export const HIGHLIGHT_CACHE_BYTE_BUDGET = 128 * 1024 * 1024;

export function estimatedHighlightBytes(htmlChars: number): number {
  return htmlChars * ESTIMATED_BYTES_PER_HTML_CHAR;
}

interface HighlightCacheEntry {
  node: ReactNode;
  bytes: number;
  /** Slots whose block shows this entry now. */
  owners: number;
}

// Map iteration order is insertion order; a slot read re-inserts to mark MRU, so
// the first key is always the least-recently-used entry.
const cache = new Map<string, HighlightCacheEntry>();
let totalBytes = 0;

/**
 * NUL separators keep the key unambiguous for any theme/lang. The code itself
 * is hashed rather than embedded: keying by the source meant every cached
 * block also retained a full second copy of its own text, which the budget
 * never counted. A collision would render one block with another's
 * highlighting - cosmetic, and vanishingly unlikely at 106 bits plus an exact
 * length match.
 */
function cacheKey(theme: string, lang: string, code: string): string {
  return `${theme}\u0000${lang}\u0000${contentFingerprint(code)}`;
}

export interface HighlightRender {
  readonly node: ReactNode;
  /**
   * Length of the highlighted HTML the `node` was parsed from - available
   * pre-parse, and what the retained-bytes estimate is derived from.
   */
  readonly htmlChars: number;
}

function removeEntry(key: string): void {
  const existing = cache.get(key);
  if (existing === undefined) return;
  cache.delete(key);
  orphans.delete(key);
  totalBytes -= existing.bytes;
}

/**
 * Stores `render` under `key` as the most recent entry, or returns null when it
 * is larger than the whole budget. Re-storing a key keeps its entry object, so
 * the slots that own it keep owning it.
 */
function storeEntry(
  key: string,
  render: HighlightRender,
): HighlightCacheEntry | null {
  const bytes = estimatedHighlightBytes(render.htmlChars);
  // A single block larger than the whole budget would evict everything and
  // then exceed the bound anyway; just skip caching it.
  if (bytes > HIGHLIGHT_CACHE_BYTE_BUDGET) return null;
  const entry = cache.get(key) ?? { node: null, bytes: 0, owners: 0 };
  cache.delete(key);
  totalBytes += bytes - entry.bytes;
  entry.node = render.node;
  entry.bytes = bytes;
  cache.set(key, entry);
  while (totalBytes > HIGHLIGHT_CACHE_BYTE_BUDGET) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    removeEntry(oldestKey);
  }
  return cache.get(key) ?? null;
}

interface OrphanedPrefix {
  readonly theme: string;
  readonly lang: string;
  readonly code: string;
}

/**
 * Entries a block left behind when it unmounted mid-stream, oldest first: kept
 * so the block highlights at once if it comes back before its code grows. Each
 * goes once a block reads or writes code that extends it (that block's later
 * prefix, or its settled code), or once {@link MAX_ORPHANED_PREFIXES} newer
 * ones are left; the budget's eviction can take it before either.
 */
const orphans = new Map<string, OrphanedPrefix>();
const MAX_ORPHANED_PREFIXES = 64;

function dropIfUnowned(key: string): void {
  const entry = cache.get(key);
  if (entry !== undefined && entry.owners === 0) removeEntry(key);
}

function orphan(key: string, prefix: OrphanedPrefix): void {
  orphans.set(key, prefix);
  for (const oldest of orphans.keys()) {
    if (orphans.size <= MAX_ORPHANED_PREFIXES) break;
    orphans.delete(oldest);
    dropIfUnowned(oldest);
  }
}

function dropExtendedOrphans(theme: string, lang: string, code: string): void {
  for (const [key, prefix] of orphans) {
    if (
      prefix.theme === theme &&
      prefix.lang === lang &&
      code.length > prefix.code.length &&
      code.startsWith(prefix.code)
    ) {
      orphans.delete(key);
      dropIfUnowned(key);
    }
  }
}

/**
 * One fenced block's way into the cache. The slot owns the entry its block
 * shows now, and gives it up the moment the block asks for other code.
 */
export interface HighlightCacheSlot {
  /** The cached render of `code`, which the slot then owns. */
  read(theme: string, lang: string, code: string): ReactNode | undefined;
  /** Caches `render` for `code` and owns it. */
  write(
    theme: string,
    lang: string,
    code: string,
    render: HighlightRender,
  ): void;
  /**
   * The block unmounted. A settled block's entry stays for its next mount; a
   * streaming block's stays only as an orphaned prefix.
   */
  detach(streaming: boolean): void;
}

interface OwnedEntry extends OrphanedPrefix {
  readonly key: string;
  readonly entry: HighlightCacheEntry;
}

export function createHighlightCacheSlot(): HighlightCacheSlot {
  let owned: OwnedEntry | null = null;

  /** Gives up the owned entry; whether it is still the cached one for its key. */
  function disown(): OwnedEntry | null {
    const previous = owned;
    owned = null;
    if (previous === null || cache.get(previous.key) !== previous.entry) {
      return null;
    }
    previous.entry.owners -= 1;
    return previous;
  }

  function own(
    key: string,
    entry: HighlightCacheEntry,
    prefix: OrphanedPrefix,
  ): void {
    if (owned !== null && owned.entry === entry) return;
    const previous = disown();
    if (previous !== null) dropIfUnowned(previous.key);
    entry.owners += 1;
    orphans.delete(key);
    owned = { key, entry, ...prefix };
  }

  function moveTo(key: string): void {
    if (owned === null || owned.key === key) return;
    const previous = disown();
    if (previous !== null) dropIfUnowned(previous.key);
  }

  return {
    read(theme, lang, code) {
      const key = cacheKey(theme, lang, code);
      moveTo(key);
      if (orphans.size > 0) dropExtendedOrphans(theme, lang, code);
      const entry = cache.get(key);
      if (entry === undefined) return undefined;
      cache.delete(key);
      cache.set(key, entry);
      own(key, entry, { theme, lang, code });
      return entry.node;
    },
    write(theme, lang, code, render) {
      const key = cacheKey(theme, lang, code);
      moveTo(key);
      if (orphans.size > 0) dropExtendedOrphans(theme, lang, code);
      const entry = storeEntry(key, render);
      if (entry !== null) own(key, entry, { theme, lang, code });
    },
    detach(streaming) {
      const previous = disown();
      if (previous === null || previous.entry.owners > 0 || !streaming) return;
      orphan(previous.key, {
        theme: previous.theme,
        lang: previous.lang,
        code: previous.code,
      });
    },
  };
}

export function resetHighlightCacheForTests(): void {
  cache.clear();
  orphans.clear();
  totalBytes = 0;
}

/** The cached render of `code`, without touching its recency or owners. */
export function cachedHighlightForTests(
  theme: string,
  lang: string,
  code: string,
): ReactNode | undefined {
  return cache.get(cacheKey(theme, lang, code))?.node;
}

export function highlightCacheSizeForTests(): number {
  return cache.size;
}

export function highlightCacheBytesForTests(): number {
  return totalBytes;
}
