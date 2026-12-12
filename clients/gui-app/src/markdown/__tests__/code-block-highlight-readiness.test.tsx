import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { resetHighlightCacheForTests } from "@/markdown/shiki-highlight-cache";
import { resolveActiveShikiTheme } from "@/markdown/shiki-highlighter";
import { createCodeBlockHighlighter } from "@/markdown/traycer-streaming-highlighter";
import { waitForHighlighterReady } from "@/markdown/test-support/wait-for-highlighter-ready";
import { TraycerMarkdown } from "@/markdown/traycer-markdown";
import { useSettingsStore } from "@/stores/settings/settings-store";

// No setup readies the engine: these cases render before it is ready.

const originalTheme = useSettingsStore.getState().theme;

afterEach(() => {
  useSettingsStore.setState({ theme: originalTheme });
  cleanup();
  resetHighlightCacheForTests();
});

function Message({ content }: { content: string }) {
  return (
    <TraycerMarkdown
      className={null}
      proseSize="normal"
      components={null}
      remarkPlugins={null}
      rehypePlugins={null}
      quotable={false}
      isStreaming={false}
    >
      {content}
    </TraycerMarkdown>
  );
}

const LINE_COUNT = 250;

function settledFence(): string {
  const lines = Array.from(
    { length: LINE_COUNT },
    (_, index) => `const value${index} = ${index};`,
  );
  return `\`\`\`ts\n${lines.join("\n")}\n\`\`\`\n`;
}

describe("a settled fence drawn before the highlighter is ready", () => {
  it("shows the plain cold fallback, then highlights every line once the engine is ready", async () => {
    const { container } = render(<Message content={settledFence()} />);

    expect(container.querySelector("pre.shiki")).toBeNull();
    expect(container.querySelector("pre code")?.textContent).toContain(
      "const value0 = 0;",
    );

    await act(async () => {
      await waitForHighlighterReady();
    });

    expect(container.querySelector("pre.shiki")).not.toBeNull();
    expect(
      container.querySelectorAll("pre.shiki span.line").length,
    ).toBeGreaterThan(LINE_COUNT - 1);
  });

  it("repaints under the new theme after a theme switch", async () => {
    useSettingsStore.setState({ theme: "dark" });
    const { container } = render(<Message content={settledFence()} />);
    await act(async () => {
      await waitForHighlighterReady();
    });
    const darkTheme = resolveActiveShikiTheme();

    const ready = new Promise<void>((resolve) => {
      const unsubscribe = createCodeBlockHighlighter().subscribe(() => {
        unsubscribe();
        resolve();
      });
    });
    await act(async () => {
      useSettingsStore.setState({ theme: "light" });
      await ready;
    });

    const lightTheme = resolveActiveShikiTheme();
    expect(lightTheme).not.toBe(darkTheme);
    expect(container.querySelector("pre.shiki")?.className).toContain(
      lightTheme,
    );
  });
});
