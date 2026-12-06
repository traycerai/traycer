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
 * A streamed prefix goes when no committed block shows it any more; finished
 * code (shown by a block that is not streaming) stays for the block's next
 * mount and, like an old theme's entries, leaves only by the budget, unless
 * the block showing it is edited to other code.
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
  /** Committed slots whose block shows this entry now. */
  owners: number;
  /**
   * Shown by a block whose markdown is not streaming: finished code, which
   * stays for that block's next mount and leaves only by the budget.
   */
  settled: boolean;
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
  const entry = cache.get(key) ?? {
    node: null,
    bytes: 0,
    owners: 0,
    settled: false,
  };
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
 * Prefixes a block left behind when it unmounted mid-stream, oldest first:
 * kept so the block highlights at once if it comes back before its code grows.
 * Each goes once a block misses on, or writes, code that extends it (that
 * block's later prefix, or its finished code), or once
 * {@link MAX_ORPHANED_PREFIXES} newer ones are left; the budget's eviction can
 * take it before either.
 */
const orphans = new Map<string, OrphanedPrefix>();
const MAX_ORPHANED_PREFIXES = 64;

/** Removes a streamed prefix no committed block shows any more. */
function dropIfUnowned(key: string): void {
  const entry = cache.get(key);
  if (entry !== undefined && entry.owners === 0 && !entry.settled) {
    removeEntry(key);
  }
}

/** Removes finished code no block shows once the block showing it was edited. */
function dropSupersededIfUnowned(key: string): void {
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

/**
 * Markdown ends an open fence's text with a newline, so a prefix cut mid-line
 * ("const a\n") is not a prefix of the code it grew into ("const a = 1;\n")
 * until that newline is set aside.
 */
function extendsPrefix(code: string, prefix: string): boolean {
  if (code.length <= prefix.length) return false;
  const body = prefix.endsWith("\n") ? prefix.slice(0, -1) : prefix;
  return code.startsWith(body);
}

function dropExtendedOrphans(theme: string, lang: string, code: string): void {
  for (const [key, prefix] of orphans) {
    if (
      prefix.theme === theme &&
      prefix.lang === lang &&
      extendsPrefix(code, prefix.code)
    ) {
      orphans.delete(key);
      dropIfUnowned(key);
    }
  }
}

/**
 * One fenced block's way into the cache. Once its block has committed
 * (`attach`) the slot owns the entry the block shows now, and gives it up the
 * moment the block shows other code. A streamed prefix goes when no committed
 * block shows it; finished code stays.
 */
export interface HighlightCacheSlot {
  /** The cached render of `code`, which the block now shows. */
  read(theme: string, lang: string, code: string): ReactNode | undefined;
  /** Caches `render` for `code`, which the block now shows. */
  write(
    theme: string,
    lang: string,
    code: string,
    render: HighlightRender,
  ): void;
  /** Whether the block's markdown is streaming. */
  setStreaming(streaming: boolean): void;
  /** The block committed: from now on the slot owns what it shows. */
  attach(): void;
  /**
   * The block unmounted. Finished code stays for its next mount; a streamed
   * prefix stays only as an orphaned prefix.
   */
  detach(): void;
}

interface ShownCode extends OrphanedPrefix {
  readonly key: string;
}

interface OwnedEntry {
  readonly shown: ShownCode;
  readonly entry: HighlightCacheEntry;
}

export function createHighlightCacheSlot(): HighlightCacheSlot {
  let attached = false;
  let streaming = false;
  /** The code the block asked for last, cached or not. */
  let requested: OrphanedPrefix | null = null;
  let shown: ShownCode | null = null;
  let owned: OwnedEntry | null = null;

  /** The owned entry, released; null when the cache no longer holds it. */
  function disown(): OwnedEntry | null {
    const previous = owned;
    owned = null;
    if (previous === null) return null;
    if (cache.get(previous.shown.key) !== previous.entry) return null;
    previous.entry.owners -= 1;
    return previous;
  }

  /**
   * After the block moved off `previous`: a streamed prefix goes once no one
   * shows it. Finished code stays (an old theme's render, or code a streaming
   * block only passed through), unless this settled block was edited away
   * from it.
   */
  function release(previous: OwnedEntry): void {
    if (!previous.entry.settled) {
      dropIfUnowned(previous.shown.key);
      return;
    }
    const edited =
      !streaming &&
      requested !== null &&
      (requested.lang !== previous.shown.lang ||
        requested.code !== previous.shown.code);
    if (edited) dropSupersededIfUnowned(previous.shown.key);
  }

  /** Owns the entry for `shown`, once committed, in place of the last one. */
  function claim(): void {
    if (!attached) return;
    const entry = shown === null ? undefined : cache.get(shown.key);
    if (owned !== null && owned.entry === entry) {
      if (!streaming) owned.entry.settled = true;
      return;
    }
    const previous = disown();
    if (previous !== null) release(previous);
    if (shown === null || entry === undefined) return;
    entry.owners += 1;
    if (!streaming) entry.settled = true;
    orphans.delete(shown.key);
    owned = { shown, entry };
  }

  return {
    read(theme, lang, code) {
      requested = { theme, lang, code };
      const key = cacheKey(theme, lang, code);
      const entry = cache.get(key);
      if (entry === undefined) {
        // A miss means the block's code moved past what it showed: a hit does
        // not, since equal code may also be another block's finished render.
        if (orphans.size > 0) dropExtendedOrphans(theme, lang, code);
        shown = null;
        claim();
        return undefined;
      }
      cache.delete(key);
      cache.set(key, entry);
      shown = { key, theme, lang, code };
      claim();
      return entry.node;
    },
    write(theme, lang, code, render) {
      requested = { theme, lang, code };
      if (orphans.size > 0) dropExtendedOrphans(theme, lang, code);
      const key = cacheKey(theme, lang, code);
      shown =
        storeEntry(key, render) === null ? null : { key, theme, lang, code };
      claim();
    },
    setStreaming(next) {
      streaming = next;
      if (!streaming && owned !== null) owned.entry.settled = true;
    },
    attach() {
      attached = true;
      claim();
    },
    detach() {
      attached = false;
      const previous = disown();
      if (
        previous === null ||
        previous.entry.owners > 0 ||
        previous.entry.settled
      ) {
        return;
      }
      orphan(previous.shown.key, {
        theme: previous.shown.theme,
        lang: previous.shown.lang,
        code: previous.shown.code,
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
