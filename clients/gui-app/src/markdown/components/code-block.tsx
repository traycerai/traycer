import { Check, Copy } from "lucide-react";
import {
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import {
  STREAMING_HIGHLIGHT_SETTLE_MS,
  STREAMING_HIGHLIGHT_THROTTLE_MS,
  type HighlightOutput,
} from "@tailmark/react";
import { useIsTraycerMarkdownStreaming } from "../markdown-streaming-context";
import { useChatRowTurnId } from "@/components/chat/chat-row-turn-context";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import {
  watchAfterLayout,
  type AfterLayoutWatch,
} from "@/lib/dom/after-layout";
import { cn } from "@/lib/utils";
import { MAX_HIGHLIGHT_CHARS } from "../shiki-highlighter";
import { extractText } from "./extract-react-node-text";
import {
  createCodeBlockHighlighter,
  type CodeBlockHighlighter,
} from "../traycer-streaming-highlighter";

interface CodeBlockProps {
  children?: ReactNode;
  className?: string;
  containerClassName?: string;
  node?: unknown;
  [key: string]: unknown;
}

export function CodeBlock({
  children,
  className,
  containerClassName,
}: CodeBlockProps) {
  const langMatch = className?.match(/language-(\S+)/);
  const language = langMatch?.[1] ?? "";

  const codeStr = extractText(children);
  const isInline = !className && !codeStr.includes("\n");

  if (isInline) {
    return <InlineCode>{children}</InlineCode>;
  }

  return (
    <FencedCodeBlock
      language={language}
      code={codeStr}
      containerClassName={containerClassName}
    />
  );
}

function InlineCode({ children }: { children?: ReactNode }) {
  return <code>{children}</code>;
}

function FencedCodeBlock({
  language,
  code,
  containerClassName,
}: {
  language: string;
  code: string;
  containerClassName: string | undefined;
}) {
  // Kept for the block's life: the cache entry the block shows is owned
  // through it once the block commits, and given up when the block moves on
  // or unmounts. Declared before the highlight hook so these effects run first.
  const [highlighter] = useState(createCodeBlockHighlighter);
  const isStreaming = useIsTraycerMarkdownStreaming();
  useEffect(() => {
    highlighter.setStreaming(isStreaming);
  }, [highlighter, isStreaming]);
  useEffect(() => {
    highlighter.attach();
    return () => highlighter.detach();
  }, [highlighter]);
  // Empty fence info stays unhighlighted (plain path) but still quoteable.
  const highlightLang = language.length > 0 ? language : null;
  const inReply = useChatRowTurnId() !== null;
  const { highlightedNodes, fallback, cold } = useCodeBlockHighlight(
    code,
    highlightLang ?? "text",
    highlightLang === null ? null : highlighter,
    isStreaming,
  );

  const { copied, copy } = useClipboardCopy({
    resetMs: 2000,
    onSuccess: null,
    onError: null,
  });

  const handleCopy = useCallback(() => copy(code), [copy, code]);

  const displayLang = language || "text";

  return (
    <div
      data-quote-code-block=""
      data-language={language}
      className={cn(
        "group/code relative my-3 overflow-hidden rounded-lg border border-border/60",
        "bg-[color-mix(in_oklch,var(--color-muted)_55%,transparent)]",
        "shadow-[0_0_0_1px_color-mix(in_oklch,var(--color-foreground)_3%,transparent)]",
        containerClassName,
      )}
    >
      <div
        // The language is the app's label for the code, not part of the reply.
        data-find-skip=""
        className={cn(
          "flex items-center justify-between gap-2 px-3 py-1.5",
          "border-b border-border/40",
          "bg-[color-mix(in_oklch,var(--color-foreground)_3%,transparent)]",
        )}
      >
        <span className="select-none font-mono text-code-xs font-medium text-muted-foreground/85">
          {displayLang}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? "Copied" : "Copy code"}
          data-before-access=""
          className={cn(
            "inline-flex size-6 shrink-0 items-center justify-center rounded-md",
            "text-muted-foreground/70 transition-all",
            "opacity-0 group-hover/code:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
            "hover:bg-accent hover:text-foreground",
            "focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
          )}
        >
          {copied ? (
            <Check className="size-3.5" aria-hidden />
          ) : (
            <Copy className="size-3.5" aria-hidden />
          )}
        </button>
      </div>

      <div className="traycer-md-shiki overflow-x-auto px-3.5 py-3 font-mono text-code">
        {highlightedNodes ?? (
          <pre ref={inReply && cold && !isStreaming ? fallback : null}>
            <code className="text-foreground">{code}</code>
          </pre>
        )}
      </div>
    </div>
  );
}

/** The highlight a block draws, and what it was taken of. */
interface DrawnHighlight {
  /** Null until the block has drawn a highlight of any code. */
  readonly code: string | null;
  readonly lang: string;
  /** The engine's readiness bump it was taken at (a theme or core load). */
  readonly readiness: number;
  readonly node: ReactNode | null;
  /** Set when the highlight was computed, not read from the cache. */
  readonly fresh: HighlightOutput | null;
  readonly cold: boolean;
  /**
   * Whether new code may be drawn at once: always after a settled draw, and
   * {@link STREAMING_HIGHLIGHT_THROTTLE_MS} after a streaming one.
   */
  readonly windowOpen: boolean;
}

/** What a block draws now, and the window it is drawn with. */
interface Drawing {
  readonly code: string;
  readonly lang: string;
  readonly readiness: number;
  readonly windowOpen: boolean;
}

/**
 * `code` highlighted now, taken at `readiness`. The engine's state is read
 * here, outside React, so `readiness` is an argument rather than something the
 * caller only compares: the packaged renderer runs the React Compiler over
 * every module, and it memoizes a call on its arguments. Without it, a block
 * first drawn before the engine was ready kept that empty answer however often
 * readiness re-rendered it, and a theme switch kept the old theme's colours.
 */
function drawHighlight(
  highlighter: CodeBlockHighlighter,
  { code, lang, readiness, windowOpen }: Drawing,
): DrawnHighlight {
  const cached = highlighter.getCached(code, lang);
  const output = cached === null ? highlighter.highlight(code, lang) : null;
  return {
    code,
    lang,
    readiness,
    node: cached ?? output?.node ?? null,
    fresh: output,
    cold: highlighter.cold && code.length <= MAX_HIGHLIGHT_CHARS,
    windowOpen,
  };
}

// A cold grammar can take several frames to tokenize its first fence. Let
// a measuring transcript show the plain reply before starting that work.
// A hidden tab need not keep a frame loop alive waiting for its reader.
const MAX_REVEAL_FRAMES = 16;

function subscribeToHighlight(
  highlighter: CodeBlockHighlighter,
  fallback: RefObject<HTMLPreElement | null>,
  notify: () => void,
): () => void {
  let frame: number | null = null;
  let frames = 0;
  let afterLayout: AfterLayoutWatch | null = null;
  let waitingForSelection = false;

  function selected(): boolean {
    const plain = fallback.current;
    const selection = document.getSelection();
    return (
      plain !== null &&
      selection !== null &&
      !selection.isCollapsed &&
      selection.containsNode(plain, true)
    );
  }

  function draw(keepSelection: boolean): void {
    // Replacing the selected nodes would silently drop a copy or quote.
    waitingForSelection = keepSelection;
    if (keepSelection) {
      document.addEventListener("selectionchange", selectionChanged, {
        once: true,
      });
      return;
    }
    // Commit the replacement before another selection can start in the plain text.
    flushSync(notify);
  }

  function selectionChanged(): void {
    draw(selected());
  }

  function drawAfterLayout(): void {
    frame = null;
    // Even rangeCount can force layout on an empty selection. Read every
    // fence after layout, before any replacement dirties the page again.
    afterLayout = watchAfterLayout([document.documentElement], () => {
      const keepSelection = selected();
      return () => {
        afterLayout?.stop();
        afterLayout = null;
        draw(keepSelection);
      };
    });
  }

  function afterReveal(): void {
    const plain = fallback.current;
    frame = requestAnimationFrame(
      plain &&
        ++frames < MAX_REVEAL_FRAMES &&
        typeof plain.checkVisibility === "function" &&
        !plain.checkVisibility({ checkOpacity: true })
        ? afterReveal
        : drawAfterLayout,
    );
  }

  function schedule(): void {
    if (fallback.current === null) {
      notify();
      return;
    }
    if (frame !== null || afterLayout !== null || waitingForSelection) return;
    frames = 0;
    frame = requestAnimationFrame(afterReveal);
  }
  const unsubscribe = highlighter.subscribe(schedule);
  // The shared engine can finish between render and this subscription.
  if (fallback.current !== null && !highlighter.cold) schedule();
  return () => {
    unsubscribe();
    if (frame !== null) cancelAnimationFrame(frame);
    afterLayout?.stop();
    document.removeEventListener("selectionchange", selectionChanged);
  };
}

/**
 * Tailmark's highlight cadence: settled code highlights synchronously, and
 * growing code at most once per {@link STREAMING_HIGHLIGHT_THROTTLE_MS}, its
 * cache entry written once the code has held still for
 * {@link STREAMING_HIGHLIGHT_SETTLE_MS} (the block's slot decides what stays).
 *
 * One difference: a render that finds the throttle window open highlights in
 * that render, and only code that arrives inside the window waits for it to
 * open. So the commit that hands a block new code draws it wherever the window
 * allows: a chat revealed after streaming hidden draws its caught-up code in
 * the reveal, not the code it showed when it was hidden until a timer behind
 * the reveal's own work re-highlights it. Any block draws in its first render,
 * from the cache when it holds the code.
 */
function useCodeBlockHighlight(
  code: string,
  lang: string,
  highlighter: CodeBlockHighlighter | null,
  isStreaming: boolean,
) {
  const fallback = useRef<HTMLPreElement>(null);
  const [readiness, notifyReady] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    if (highlighter === null) return;
    return subscribeToHighlight(highlighter, fallback, notifyReady);
  }, [fallback, highlighter]);

  // Nothing drawn and the window open: the first render draws, from the cache
  // when it holds this code.
  const [drawn, setDrawn] = useState<DrawnHighlight>(() => ({
    code: null,
    lang,
    readiness,
    node: null,
    fresh: null,
    cold: false,
    windowOpen: true,
  }));
  let shown = drawn;
  if (
    highlighter !== null &&
    (drawn.code !== code ||
      drawn.lang !== lang ||
      drawn.readiness !== readiness) &&
    (!isStreaming || drawn.windowOpen)
  ) {
    // Settled code has no window: drawn open, a block that starts streaming
    // again draws its new code in that render.
    shown = drawHighlight(highlighter, {
      code,
      lang,
      readiness,
      windowOpen: !isStreaming,
    });
    setDrawn(shown);
  }
  // Only streaming code waits for the window, so only it arms the timer.
  useEffect(() => {
    if (!isStreaming || shown.windowOpen) return;
    const timer = setTimeout(() => {
      setDrawn((current) =>
        current === shown ? { ...shown, windowOpen: true } : current,
      );
    }, STREAMING_HIGHLIGHT_THROTTLE_MS);
    return () => clearTimeout(timer);
  }, [isStreaming, shown]);
  // Keyed on what it writes, not on `shown`: the window opening copies `shown`,
  // and a re-run then would restart a streaming block's settle.
  const { fresh, code: drawnCode, lang: drawnLang } = shown;
  useEffect(() => {
    if (highlighter === null || fresh === null || drawnCode !== code) return;
    if (!isStreaming) {
      highlighter.setCached(code, drawnLang, fresh);
      return;
    }
    const timer = setTimeout(() => {
      highlighter.setCached(code, drawnLang, fresh);
    }, STREAMING_HIGHLIGHT_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [isStreaming, highlighter, code, fresh, drawnCode, drawnLang]);

  return {
    highlightedNodes: highlighter === null ? null : shown.node,
    fallback,
    cold: highlighter !== null && shown.cold,
  };
}

export function PreBlock({ children }: { children?: ReactNode }) {
  return <>{children}</>;
}
