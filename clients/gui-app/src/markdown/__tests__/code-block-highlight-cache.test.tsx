import { StrictMode } from "react";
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
  cachedHighlightForTests,
  highlightCacheSizeForTests,
  resetHighlightCacheForTests,
} from "@/markdown/shiki-highlight-cache";
import {
  getOrCreateHighlighter,
  MAX_HIGHLIGHT_CHARS,
  resolveActiveShikiTheme,
} from "@/markdown/shiki-highlighter";
import { createCodeBlockHighlighter } from "@/markdown/traycer-streaming-highlighter";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { TraycerMarkdown } from "@/markdown/traycer-markdown";
import { waitForHighlighterReady } from "@/markdown/test-support/wait-for-highlighter-ready";

/** Longer than tailmark's throttle (150 ms) plus settle (300 ms) windows: a
 * hidden chat flushes its stream only this often. */
const FLUSH_INTERVAL_MS = 500;

beforeAll(async () => {
  await getOrCreateHighlighter();
  await waitForHighlighterReady();
});

const originalTheme = useSettingsStore.getState().theme;

beforeEach(() => {
  resetHighlightCacheForTests();
  vi.useFakeTimers();
});

afterEach(() => {
  useSettingsStore.setState({ theme: originalTheme });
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
  return cachedHighlightForTests(resolveActiveShikiTheme(), "ts", code);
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

/** Switches the theme and resolves once the highlighter reports it ready. */
async function switchTheme(theme: "light" | "dark"): Promise<void> {
  const ready = new Promise<void>((resolve) => {
    const unsubscribe = createCodeBlockHighlighter().subscribe(() => {
      unsubscribe();
      resolve();
    });
  });
  await act(async () => {
    useSettingsStore.setState({ theme });
    await ready;
  });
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

  it("keeps a prefix another block still shows when its twin grows past it", () => {
    const at = openFence(2);
    const a = render(<Message content={at} isStreaming />);
    const b = render(<Message content={at} isStreaming />);
    pause();

    a.rerender(<Message content={openFence(3)} isStreaming />);
    pause();
    b.unmount();

    const remounted = render(<Message content={at} isStreaming />);

    expect(remounted.container.querySelector(".shiki")).not.toBeNull();
  });

  it("leaves one entry for a block that streamed, unmounted, came back and finished", () => {
    const first = render(<Message content={openFence(1)} isStreaming />);
    pause();
    expect(highlightCacheSizeForTests()).toBe(1);
    first.unmount();

    const second = render(<Message content={openFence(2)} isStreaming />);
    pause();
    second.rerender(<Message content={openFence(3)} isStreaming />);
    pause();
    second.rerender(<Message content={closedFence(3)} isStreaming={false} />);
    pause();

    expect(highlightCacheSizeForTests()).toBe(1);
    expect(cached(`${LINES.join("\n")}\n`)).not.toBe(undefined);
    expect(cached(`${LINES[0]}\n`)).toBe(undefined);
  });

  it("replaces the last prefix when the final code was already cached", () => {
    render(<Message content={closedFence(3)} isStreaming={false} />);
    pause();
    expect(highlightCacheSizeForTests()).toBe(1);

    const streamed = render(<Message content={openFence(2)} isStreaming />);
    pause();
    expect(highlightCacheSizeForTests()).toBe(2);
    streamed.rerender(<Message content={closedFence(3)} isStreaming={false} />);
    pause();

    expect(highlightCacheSizeForTests()).toBe(1);
    expect(cached(`${LINES.join("\n")}\n`)).not.toBe(undefined);
    expect(cached(`${LINES.slice(0, 2).join("\n")}\n`)).toBe(undefined);
  });

  it("drops the last prefix when the final code is too long to cache", () => {
    const { rerender } = render(<Message content={openFence(2)} isStreaming />);
    pause();
    expect(highlightCacheSizeForTests()).toBe(1);

    const huge = `\`\`\`ts\n${"x".repeat(MAX_HIGHLIGHT_CHARS + 1)}\n\`\`\`\n`;
    rerender(<Message content={huge} isStreaming={false} />);
    pause();

    expect(highlightCacheSizeForTests()).toBe(0);
  });

  it("shows a settled block's entry on the first render of a streaming remount", () => {
    const settled = render(
      <Message content={closedFence(2)} isStreaming={false} />,
    );
    pause();
    settled.unmount();
    expect(highlightCacheSizeForTests()).toBe(1);

    const streaming = render(<Message content={openFence(2)} isStreaming />);

    expect(streaming.container.querySelector(".shiki")).not.toBeNull();
  });

  it("leaves one entry for a block cut mid-line across many remounts", () => {
    const tokens = [
      "const",
      " alpha",
      " =",
      " 1",
      ";\nconst",
      " beta",
      " =",
      " 2",
      ";\nlet",
      " c",
    ];
    let content = "```ts\n";
    for (const token of tokens) {
      content += token;
      const visit = render(<Message content={content} isStreaming />);
      pause();
      visit.unmount();
    }

    render(<Message content={`${content}\n\`\`\`\n`} isStreaming={false} />);
    pause();

    expect(highlightCacheSizeForTests()).toBe(1);
  });

  it("paints both blocks highlighted when a remounted reply's earlier fence extends its later one", () => {
    const content =
      "```bash\nbun install\nbun run dev\n```\n\ntext\n\n```bash\nbun install\n```\n\nmore";
    const first = render(<Message content={content} isStreaming />);
    pause();
    first.unmount();

    const second = render(<Message content={content} isStreaming />);

    expect(second.container.querySelectorAll(".traycer-md-shiki")).toHaveLength(
      2,
    );
  });

  it("keeps a settled block's entry through a theme switch and back", async () => {
    useSettingsStore.setState({ theme: "dark" });
    const content = closedFence(2);
    const settled = render(<Message content={content} isStreaming={false} />);
    pause();
    const theme = resolveActiveShikiTheme();

    // The theme change re-highlights the block under the other theme.
    await switchTheme("light");
    pause();
    expect(resolveActiveShikiTheme()).not.toBe(theme);
    expect(highlightCacheSizeForTests()).toBe(2);
    await switchTheme("dark");
    pause();
    settled.unmount();

    const streaming = render(<Message content={openFence(2)} isStreaming />);

    expect(streaming.container.querySelector(".shiki")).not.toBeNull();
  });

  it("leaves one entry for a settled block edited twice under StrictMode", () => {
    const strict = (count: number) => (
      <StrictMode>
        <Message content={closedFence(count)} isStreaming={false} />
      </StrictMode>
    );
    const { rerender } = render(strict(1));
    pause();
    for (const count of [2, 3]) {
      rerender(strict(count));
      pause();
    }

    expect(highlightCacheSizeForTests()).toBe(1);
    expect(cached(`${LINES.join("\n")}\n`)).not.toBe(undefined);
  });

  it("keeps one entry for a fence shown by a streaming and a finished markdown at once", () => {
    const tokens = ["const", " a", " =", " 1", ";\nconst", " b", " =", " 2"];
    let content = "```ts\n";
    const streaming = render(<Message content={content} isStreaming />);
    const finished = render(<Message content={content} isStreaming={false} />);

    for (const token of tokens) {
      content += token;
      act(() => {
        streaming.rerender(<Message content={content} isStreaming />);
        finished.rerender(<Message content={content} isStreaming={false} />);
      });
      pause();
      expect(highlightCacheSizeForTests()).toBe(1);
    }

    const ended = `${content}\n\`\`\`\n`;
    streaming.rerender(<Message content={ended} isStreaming={false} />);
    finished.rerender(<Message content={ended} isStreaming={false} />);
    pause();

    expect(highlightCacheSizeForTests()).toBe(1);
  });
});
