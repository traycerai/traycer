import type { HighlightOutput, StreamingHighlighter } from "@tailmark/react";
import type { HighlighterCore } from "shiki/core";
import { trustedMarkupToReactNodes } from "@/lib/trusted-markup";
import { subscribeResolvedTheme } from "@/lib/theme-applier";
import { createHighlightCacheSlot } from "./shiki-highlight-cache";
import {
  ensureActiveThemePair,
  getOrCreateHighlighter,
  highlightCode,
  MAX_HIGHLIGHT_CHARS,
  resolveActiveShikiTheme,
} from "./shiki-highlighter";

type ReadyListener = () => void;

/** Highlights with the shared engine and reports when it becomes ready. */
export interface TraycerHighlightEngine {
  highlight(code: string, lang: string): HighlightOutput | null;
  /** Calls `onReadyChange` when the engine or the active theme becomes ready. */
  subscribe(onReadyChange: () => void): () => void;
}

/**
 * Theme-aware highlighting over Traycer's multi-preset Shiki core. Theme is
 * resolved live so light/dark and preset swaps stay correct.
 *
 * Module singleton: one readiness bus and one engine for every markdown and
 * workspace surface. Caching is per block, through
 * {@link createCodeBlockHighlighter}.
 */
class TraycerStreamingHighlighter implements TraycerHighlightEngine {
  private core: HighlighterCore | null = null;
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

  highlight(code: string, lang: string): HighlightOutput | null {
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

    const html = highlightCode(core, code, lang, theme);
    if (html === null) return null;
    return {
      node: trustedMarkupToReactNodes(html, "html"),
      weight: html.length,
    };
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

export function getTraycerStreamingHighlighter(): TraycerHighlightEngine {
  return traycerStreamingHighlighter;
}

/** One fenced block's highlighter, kept for the block's life. */
export interface CodeBlockHighlighter extends StreamingHighlighter {
  /** Whether the block's markdown is still streaming. */
  setStreaming(streaming: boolean): void;
  /** The block unmounted. */
  detach(): void;
}

/**
 * The shared engine and readiness bus, with the cache reached through one
 * {@link createHighlightCacheSlot} slot, so the block owns only the entry it
 * shows now however many of its streaming prefixes tailmark caches.
 */
export function createCodeBlockHighlighter(): CodeBlockHighlighter {
  const slot = createHighlightCacheSlot();
  let streaming = false;
  return {
    highlight: (code, lang) =>
      traycerStreamingHighlighter.highlight(code, lang),
    getCached: (code, lang) => {
      if (lang.length === 0) return null;
      return slot.read(resolveActiveShikiTheme(), lang, code) ?? null;
    },
    setCached: (code, lang, output) => {
      if (lang.length === 0) return;
      slot.write(resolveActiveShikiTheme(), lang, code, {
        node: output.node,
        htmlChars: output.weight,
      });
    },
    subscribe: (onReadyChange) =>
      traycerStreamingHighlighter.subscribe(onReadyChange),
    setStreaming: (next) => {
      streaming = next;
    },
    detach: () => slot.detach(streaming),
  };
}

/** Drop singleton readiness state between tests that mock the Shiki boot path. */
export function resetTraycerStreamingHighlighterForTests(): void {
  traycerStreamingHighlighter.resetForTests();
}
