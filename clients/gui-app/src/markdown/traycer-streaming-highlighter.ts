import type { HighlightOutput, StreamingHighlighter } from "@tailmark/react";
import type { GrammarState } from "shiki/core";
import { subscribeResolvedTheme } from "@/lib/theme-applier";
import { createHighlightCacheSlot } from "./shiki-highlight-cache";
import {
  shikiRunsToReact,
  shikiRunToReact,
  type ShikiRun,
} from "./shiki-hast-to-react";
import {
  ensureActiveThemePair,
  getOrCreateHighlighter,
  type CuratedHighlighter,
  highlightCode,
  MAX_HIGHLIGHT_CHARS,
  resolveActiveShikiTheme,
} from "./shiki-highlighter";

type ReadyListener = () => void;

/**
 * Lines per run of a fence. Each run is highlighted from where the grammar
 * stood at the end of the run before it, so a streaming fence re-highlights
 * from the run its new text landed in instead of from its first line, and the
 * runs before that keep their elements.
 */
const FENCE_RUN_LINES = 100;

interface FenceRun {
  readonly text: string;
  readonly drawn: ShikiRun;
  readonly endState: GrammarState | null;
  /** False when a line of it may have been cut short (see `highlightCode`). */
  readonly complete: boolean;
}

/** A block's last highlight, in runs, for its next one to start from. */
interface FenceRuns {
  readonly theme: string;
  readonly lang: string;
  readonly runs: readonly FenceRun[];
}

/**
 * `code` cut after every `FENCE_RUN_LINES`th newline, without that newline;
 * joined with newlines they are `code` again. The last run holds the rest,
 * which is empty when the code ends on a cut. Shiki splits lines on `\r?\n`,
 * but a fence reaches here from markdown's block lexer, which has already
 * turned every line ending into `\n`.
 */
function runTexts(code: string): [...string[], string] {
  const texts: string[] = [];
  let start = 0;
  let lines = 0;
  for (
    let at = code.indexOf("\n");
    at !== -1;
    at = code.indexOf("\n", at + 1)
  ) {
    lines += 1;
    if (lines < FENCE_RUN_LINES) continue;
    texts.push(code.slice(start, at));
    start = at + 1;
    lines = 0;
  }
  return [...texts, code.slice(start)];
}

/**
 * Theme-aware highlighting over Traycer's multi-preset Shiki core. Theme is
 * resolved live so light/dark and preset swaps stay correct.
 *
 * Module singleton: one readiness bus and one engine for every markdown and
 * workspace surface. Caching is per block, through
 * {@link createCodeBlockHighlighter}.
 */
class TraycerStreamingHighlighter {
  private core: CuratedHighlighter | null = null;
  private readonly listeners = new Set<ReadyListener>();
  private unsubscribeTheme: (() => void) | null = null;
  /** One-time palette observer - not cleared on core load failure. */
  private observersAttached = false;
  /**
   * In-flight core load. Cleared on rejection so a later `highlight` /
   * `subscribe` can retry after a transient chunk or theme failure. Successful
   * loads leave the promise settled with `core` set.
   */
  private coreLoad: Promise<void> | null = null;

  get cold(): boolean {
    return this.core === null;
  }

  private ensureBoot(): void {
    this.attachObserversOnce();
    void this.ensureCore();
  }

  private attachObserversOnce(): void {
    if (this.observersAttached) return;
    this.observersAttached = true;

    this.unsubscribeTheme = subscribeResolvedTheme(() => {
      this.onThemeSurfaceChange();
    });
  }

  private ensureCore(): Promise<void> {
    if (this.core !== null) return Promise.resolve();
    if (this.coreLoad !== null) return this.coreLoad;

    this.coreLoad = getOrCreateHighlighter()
      .then(async (highlighter) => {
        await ensureActiveThemePair(highlighter);
        this.core = highlighter;
        this.notify();
      })
      .catch(() => {
        // Leave core null for plain <pre> fallback, and clear the latch so a
        // later call can retry (transient import / theme load failures).
        this.core = null;
        this.coreLoad = null;
      });

    return this.coreLoad;
  }

  /** Test-only: drop core and observers so suites can re-boot cleanly. */
  resetForTests(): void {
    this.core = null;
    this.coreLoad = null;
    this.listeners.clear();
    this.unsubscribeTheme?.();
    this.unsubscribeTheme = null;
    this.observersAttached = false;
  }

  private onThemeSurfaceChange(): void {
    const core = this.core;
    if (core !== null) {
      void ensureActiveThemePair(core)
        .then(() => {
          this.notify();
        })
        .catch(() => {
          this.notify();
        });
      return;
    }
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  /**
   * Highlights `code` in runs, re-using each run of `previous` (the block's
   * last highlight) whose text is unchanged and whose runs before it all were.
   */
  highlight(
    code: string,
    lang: string,
    previous: FenceRuns | null,
  ): { readonly output: HighlightOutput; readonly runs: FenceRuns } | null {
    this.ensureBoot();
    if (lang.length === 0) return null;
    if (code.length > MAX_HIGHLIGHT_CHARS) return null;
    const core = this.core;
    if (core === null) return null;

    const theme = resolveActiveShikiTheme();
    if (!core.getLoadedThemes().includes(theme)) {
      void ensureActiveThemePair(core)
        .then(() => {
          this.notify();
        })
        .catch(() => {});
      return null;
    }

    const reusable =
      previous !== null && previous.theme === theme && previous.lang === lang
        ? previous.runs
        : [];
    const runs: FenceRun[] = [];
    let startState: GrammarState | null = null;
    // A run's tokens depend on where the grammar stood when it began, so it is
    // re-used only while every run before it was. A run that may hold a cut
    // line is drawn but highlighted again on the next pass, as a whole-fence
    // pass would be, rather than handing its state on for good.
    let reusing = true;
    for (const [index, text] of runTexts(code).entries()) {
      const before = reusing ? reusable.at(index) : undefined;
      if (before?.text === text && before.complete) {
        runs.push(before);
        startState = before.endState;
        continue;
      }
      reusing = false;
      const highlighted = highlightCode(core, {
        code: text,
        lang,
        theme,
        startState,
      });
      const drawn =
        highlighted === null ? null : shikiRunToReact(highlighted.tree);
      if (highlighted === null || drawn === null) return null;
      runs.push({
        text,
        drawn,
        endState: highlighted.endState,
        complete: highlighted.complete,
      });
      startState = highlighted.endState;
    }
    const [first, ...rest] = runs.map((run) => run.drawn);
    const { node, spans } = shikiRunsToReact([first, ...rest]);
    return { output: { node, weight: spans }, runs: { theme, lang, runs } };
  }

  subscribe(onReadyChange: () => void): () => void {
    this.ensureBoot();
    this.listeners.add(onReadyChange);
    return () => {
      this.listeners.delete(onReadyChange);
      // Keep palette subscription for the process lifetime: other
      // CodeBlock instances still need it. Only detach when empty would
      // thrash observers under list virtualization; leave it on.
      void this.unsubscribeTheme;
    };
  }
}

const traycerStreamingHighlighter = new TraycerStreamingHighlighter();

/** One fenced block's highlighter, kept for the block's life. */
export interface CodeBlockHighlighter extends StreamingHighlighter {
  readonly cold: boolean;
  highlight(
    code: string,
    lang: string,
  ): (HighlightOutput & { readonly complete: boolean }) | null;
  /** Whether the block's markdown is streaming (see the cache slot). */
  setStreaming(streaming: boolean): void;
  /** The block committed (see the cache slot). */
  attach(): void;
  /** The block unmounted (see the cache slot). */
  detach(): void;
}

/**
 * The shared engine and readiness bus, with the cache reached through one
 * {@link createHighlightCacheSlot} slot, so the block owns only the entry it
 * shows now however many of its streaming prefixes tailmark caches.
 */
export function createCodeBlockHighlighter(): CodeBlockHighlighter {
  const slot = createHighlightCacheSlot();
  let lastRuns: FenceRuns | null = null;
  return {
    get cold() {
      return traycerStreamingHighlighter.cold;
    },
    highlight: (code, lang) => {
      const highlighted = traycerStreamingHighlighter.highlight(
        code,
        lang,
        lastRuns,
      );
      if (highlighted === null) return null;
      lastRuns = highlighted.runs;
      return {
        ...highlighted.output,
        complete: lastRuns.runs.every((run) => run.complete),
      };
    },
    getCached: (code, lang) => {
      if (lang.length === 0) return null;
      return slot.read(resolveActiveShikiTheme(), lang, code) ?? null;
    },
    setCached: (code, lang, output) => {
      if (lang.length === 0) return;
      slot.write(resolveActiveShikiTheme(), lang, code, {
        node: output.node,
        spans: output.weight,
      });
    },
    subscribe: (onReadyChange) =>
      traycerStreamingHighlighter.subscribe(onReadyChange),
    setStreaming: (streaming) => {
      // Runs are kept for the next streamed pass; settled code has none, and
      // each kept run holds on to the code it was cut from.
      if (!streaming) lastRuns = null;
      slot.setStreaming(streaming);
    },
    attach: () => slot.attach(),
    detach: () => slot.detach(),
  };
}

/** Drop singleton readiness state between tests that mock the Shiki boot path. */
export function resetTraycerStreamingHighlighterForTests(): void {
  traycerStreamingHighlighter.resetForTests();
}
