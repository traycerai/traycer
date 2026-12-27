import { Profiler, StrictMode } from "react";
import { act, cleanup, render } from "@testing-library/react";
import type { HighlighterCore } from "shiki/core";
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
  ESTIMATED_BYTES_PER_SPAN,
  highlightCacheBytesForTests,
  highlightCacheSizeForTests,
  resetHighlightCacheForTests,
} from "@/markdown/shiki-highlight-cache";
import {
  getOrCreateHighlighter,
  MAX_HIGHLIGHT_CHARS,
  resolveActiveShikiTheme,
} from "@/markdown/shiki-highlighter";
import { createCodeBlockHighlighter } from "@/markdown/traycer-streaming-highlighter";
import { STREAMING_HIGHLIGHT_THROTTLE_MS } from "@tailmark/react";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { TraycerMarkdown } from "@/markdown/traycer-markdown";
import { waitForHighlighterReady } from "@/markdown/test-support/wait-for-highlighter-ready";

/** Longer than tailmark's throttle (150 ms) plus settle (300 ms) windows: a
 * hidden chat flushes its stream only this often. */
const FLUSH_INTERVAL_MS = 500;

let core: HighlighterCore;

beforeAll(async () => {
  core = await getOrCreateHighlighter();
  await waitForHighlighterReady();
});

const originalTheme = useSettingsStore.getState().theme;
const originalPreset = useSettingsStore.getState().themePreset;

beforeEach(() => {
  resetHighlightCacheForTests();
  vi.useFakeTimers();
});

afterEach(() => {
  useSettingsStore.setState({
    theme: originalTheme,
    themePreset: originalPreset,
  });
  vi.restoreAllMocks();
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

function cutFirstLine(passes: number) {
  const tokenize = core.codeToHast.bind(core);
  let calls = 0;
  return vi.spyOn(core, "codeToHast").mockImplementation((code, options) => {
    calls += 1;
    if (calls > passes) return tokenize(code, options);
    // Step past Shiki's line budget just after it starts the first line.
    const now = Date.now();
    vi.setSystemTime(now + 600);
    const clock = vi.spyOn(Date, "now").mockReturnValueOnce(now);
    try {
      return tokenize(code, options);
    } finally {
      clock.mockRestore();
    }
  });
}

function selectPlainCode(container: HTMLElement): Selection {
  const plain = container.querySelector("pre");
  const selection = document.getSelection();
  if (!plain || !selection) throw new Error("Expected selectable code");
  const range = document.createRange();
  range.selectNode(plain);
  selection.addRange(range);
  return selection;
}

function clearSelection(selection: Selection): void {
  act(() => {
    selection.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
  });
}

describe("a fence that ran out of time on its first line", () => {
  it("draws the warm colours after the turn ends without another edit", () => {
    const content = "```ts\n/* opens\ncloses */ const next = 1;\n```\n";
    const warm = render(<Message content={content} isStreaming={false} />);
    const expected = warm.container.querySelector("pre.shiki")?.innerHTML;
    expect(expected).toBeTruthy();
    warm.unmount();
    resetHighlightCacheForTests();

    const highlights = cutFirstLine(1);
    const { container, rerender } = render(
      <Message content={content} isStreaming />,
    );
    expect(container.querySelector("pre")?.innerHTML).not.toBe(expected);
    rerender(<Message content={content} isStreaming={false} />);
    pause();

    expect(container.querySelector("pre.shiki")?.innerHTML).toBe(expected);
    expect(highlights).toHaveBeenCalledTimes(2);
    expect(highlightCacheSizeForTests()).toBe(1);
  });

  it.each(["before", "after"])(
    "keeps text selected %s a theme notification inside the streaming window",
    async (when) => {
      useSettingsStore.setState({ theme: "dark" });
      const highlights = cutFirstLine(1);
      const { container } = render(
        <Message content={closedFence(1)} isStreaming />,
      );
      if (when === "after") {
        await switchTheme("light");
        // Let the readiness frames run before selecting, still inside the throttle.
        act(() => {
          vi.advanceTimersByTime(STREAMING_HIGHLIGHT_THROTTLE_MS / 2);
        });
      }
      const selection = selectPlainCode(container);
      if (when === "before") await switchTheme("light");

      act(() => {
        vi.advanceTimersByTime(STREAMING_HIGHLIGHT_THROTTLE_MS);
      });
      pause();
      expect(selection.toString()).toContain(LINES[0]);
      expect(highlights).toHaveBeenCalledTimes(1);

      clearSelection(selection);
      expect(container.querySelector("pre.shiki")?.className).toContain(
        resolveActiveShikiTheme(),
      );
      expect(highlights).toHaveBeenCalledTimes(2);
    },
  );

  it("waits for a selection to clear and never caches or retries a second cut", () => {
    const highlights = cutFirstLine(2);
    const { container } = render(
      <Message content={closedFence(1)} isStreaming={false} />,
    );
    const selection = selectPlainCode(container);
    pause();
    expect(selection.toString()).toContain(LINES[0]);
    expect(highlights).toHaveBeenCalledTimes(1);
    expect(highlightCacheSizeForTests()).toBe(0);

    clearSelection(selection);
    pause();
    expect(highlights).toHaveBeenCalledTimes(2);
    expect(container.querySelector("pre code")?.textContent).toContain(
      LINES[0],
    );
    expect(highlightCacheSizeForTests()).toBe(0);
  });
});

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

  it("weighs a finished block by the highlighted spans it draws", () => {
    const { container } = render(
      <Message content={closedFence(3)} isStreaming={false} />,
    );
    pause();

    const spans = container.querySelectorAll("pre.shiki span").length;
    expect(spans).toBeGreaterThan(LINES.length);
    expect(highlightCacheBytesForTests()).toBe(
      spans * ESTIMATED_BYTES_PER_SPAN,
    );
  });

  it("highlights the first render of a block remounted mid-stream", () => {
    const content = openFence(2);
    const first = render(<Message content={content} isStreaming />);
    pause();
    expect(first.container.querySelector("pre.shiki")).not.toBeNull();
    first.unmount();
    const highlights = vi.spyOn(core, "codeToHast");

    const second = render(<Message content={content} isStreaming />);

    expect(second.container.querySelector("pre.shiki")).not.toBeNull();
    expect(highlights).not.toHaveBeenCalled();
  });

  it("draws a streaming fence's new code in the render that hands it over once its window has opened", () => {
    const { container, rerender } = render(
      <Message content={openFence(1)} isStreaming />,
    );
    pause();

    rerender(<Message content={openFence(3)} isStreaming />);

    expect(container.querySelector("pre.shiki")?.textContent).toBe(
      `${LINES.join("\n")}\n`,
    );
  });

  it("holds code that arrives inside the window until the window opens", () => {
    const { container, rerender } = render(
      <Message content={openFence(1)} isStreaming />,
    );
    pause();
    rerender(<Message content={openFence(2)} isStreaming />);
    rerender(<Message content={openFence(3)} isStreaming />);

    const shown = container.querySelector("pre.shiki")?.textContent;
    expect(shown).toContain(LINES[1]);
    expect(shown).not.toContain(LINES[2]);

    act(() => {
      vi.advanceTimersByTime(STREAMING_HIGHLIGHT_THROTTLE_MS);
    });

    expect(container.querySelector("pre.shiki")?.textContent).toContain(
      LINES[2],
    );
  });

  it("highlights a block that mounts mid-stream with nothing cached in its first render", () => {
    const { container } = render(
      <Message content={openFence(2)} isStreaming />,
    );

    expect(container.querySelector("pre.shiki")?.textContent).toBe(
      `${LINES.slice(0, 2).join("\n")}\n`,
    );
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
    const highlights = vi.spyOn(core, "codeToHast");

    const remounted = render(<Message content={at} isStreaming />);

    expect(remounted.container.querySelector(".shiki")).not.toBeNull();
    expect(highlights).not.toHaveBeenCalled();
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
    const highlights = vi.spyOn(core, "codeToHast");

    const second = render(<Message content={content} isStreaming />);

    expect(second.container.querySelectorAll("pre.shiki")).toHaveLength(2);
    expect(highlights).not.toHaveBeenCalled();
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

describe("the cache write and the throttle window of a block", () => {
  it("writes a still streaming block's entry 300 ms after it drew, not later", () => {
    render(<Message content={openFence(1)} isStreaming />);
    const code = `${LINES[0]}\n`;
    let written: number | null = null;
    for (let elapsed = 10; elapsed <= 310; elapsed += 10) {
      // One act per step, so React flushes the window's re-render between
      // timers as it does between real ones.
      act(() => {
        vi.advanceTimersByTime(10);
      });
      if (written === null && cached(code) !== undefined) written = elapsed;
    }

    expect(written).toBe(300);
  });

  it("follows a theme picked within the window of a settled block's draw", async () => {
    useSettingsStore.setState({ theme: "dark", themePreset: "github" });
    const { container } = render(
      <Message content={closedFence(2)} isStreaming={false} />,
    );
    expect(container.querySelector("pre.shiki")?.className).toBe(
      "shiki github-dark",
    );
    act(() => {
      vi.advanceTimersByTime(100);
    });
    // A preset whose pair is not loaded: the block must wait for it.
    expect(core.getLoadedThemes()).not.toContain("dracula");
    act(() => {
      useSettingsStore.setState({ themePreset: "dracula" });
      vi.advanceTimersByTime(60);
    });
    // The pair's import settles on real timers.
    vi.useRealTimers();
    await act(async () => {
      await waitForHighlighterReady();
    });

    expect(container.querySelector("pre.shiki")?.className).toBe(
      "shiki dracula",
    );
  });

  it("does not render a settled block again once it has drawn", () => {
    let commits = 0;
    render(
      <Profiler
        id="settled"
        onRender={() => {
          commits += 1;
        }}
      >
        <Message content={closedFence(2)} isStreaming={false} />
      </Profiler>,
    );
    const afterDraw = commits;

    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(commits).toBe(afterDraw);
  });

  it("draws the grown code of a settled block that starts streaming again", () => {
    const { container, rerender } = render(
      <Message content={closedFence(1)} isStreaming={false} />,
    );

    rerender(<Message content={openFence(3)} isStreaming />);

    expect(container.querySelector("pre.shiki")?.textContent).toBe(
      `${LINES.join("\n")}\n`,
    );
  });
});
