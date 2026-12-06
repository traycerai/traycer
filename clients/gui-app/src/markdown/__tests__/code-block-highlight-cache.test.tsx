import { act, cleanup, render } from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  getCachedHighlight,
  highlightCacheSizeForTests,
  resetHighlightCacheForTests,
} from "@/markdown/shiki-highlight-cache";
import {
  getOrCreateHighlighter,
  resolveActiveShikiTheme,
} from "@/markdown/shiki-highlighter";
import { TraycerMarkdown } from "@/markdown/traycer-markdown";
import { waitForHighlighterReady } from "@/markdown/test-support/wait-for-highlighter-ready";

/** Longer than tailmark's throttle (150 ms) plus settle (300 ms) windows: a
 * hidden chat flushes its stream only this often. */
const FLUSH_INTERVAL_MS = 500;

beforeAll(async () => {
  await getOrCreateHighlighter();
  await waitForHighlighterReady();
});

beforeEach(() => {
  resetHighlightCacheForTests();
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Message({
  content,
  isStreaming,
}: {
  content: string;
  isStreaming: boolean;
}) {
  return (
    <TraycerMarkdown
      className={null}
      proseSize="normal"
      components={null}
      remarkPlugins={null}
      rehypePlugins={null}
      quotable={false}
      isStreaming={isStreaming}
    >
      {content}
    </TraycerMarkdown>
  );
}

function cached(code: string): unknown {
  return getCachedHighlight(resolveActiveShikiTheme(), "ts", code);
}

function pause(): void {
  act(() => {
    vi.advanceTimersByTime(FLUSH_INTERVAL_MS);
  });
}

const LINES = ["const a = 1;", "const b = 2;", "const c = 3;"];

/** An unclosed ts fence holding the first `count` lines. */
function openFence(count: number): string {
  return `\`\`\`ts\n${LINES.slice(0, count).join("\n")}`;
}

function closedFence(count: number): string {
  return `${openFence(count)}\n\`\`\`\n`;
}

describe("streamed fenced code blocks in a hidden chat", () => {
  it("keeps one cache entry per block while streaming and after it ends", () => {
    const { rerender } = render(<Message content={openFence(1)} isStreaming />);
    pause();
    for (const count of [2, 3]) {
      rerender(<Message content={openFence(count)} isStreaming />);
      pause();
      expect(highlightCacheSizeForTests()).toBe(1);
      expect(cached(`${LINES.slice(0, count).join("\n")}\n`)).not.toBe(
        undefined,
      );
    }
    expect(cached(`${LINES[0]}\n`)).toBe(undefined);

    const finalContent = closedFence(3);
    rerender(<Message content={finalContent} isStreaming={false} />);
    pause();

    expect(highlightCacheSizeForTests()).toBe(1);
    expect(cached(`${LINES.join("\n")}\n`)).not.toBe(undefined);
  });

  it("highlights the first render of a block remounted mid-stream", () => {
    const content = openFence(2);
    const first = render(<Message content={content} isStreaming />);
    pause();
    expect(first.container.querySelector(".traycer-md-shiki")).not.toBeNull();
    first.unmount();

    const second = render(<Message content={content} isStreaming />);

    expect(second.container.querySelector(".traycer-md-shiki")).not.toBeNull();
    expect(second.container.querySelector(".shiki")).not.toBeNull();
  });

  it("gives each fenced block in a message its own entry", () => {
    const two = (a: number, b: number): string =>
      `${closedFence(a)}\nbetween\n\n${closedFence(b)}`;
    const { rerender } = render(<Message content={two(1, 1)} isStreaming />);
    pause();
    rerender(<Message content={two(2, 3)} isStreaming />);
    pause();
    rerender(<Message content={two(2, 3)} isStreaming={false} />);
    pause();

    expect(highlightCacheSizeForTests()).toBe(2);
    expect(cached(`${LINES.slice(0, 2).join("\n")}\n`)).not.toBe(undefined);
    expect(cached(`${LINES.join("\n")}\n`)).not.toBe(undefined);
  });
});
