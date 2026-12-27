import { Session } from "node:inspector/promises";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TraycerMarkdown } from "@/markdown/traycer-markdown";

const STREAMING_CONTENT = [
  "# Title",
  "",
  "Stable paragraph.",
  "",
  "Tail paragraph.",
].join("\n");

// Tailmark marks the open streaming tail with `data-md-streaming` (empty
// attribute) on a `display: contents` wrapper. Settled blocks omit the attr.
const STREAMING_TAIL_SELECTOR = "[data-md-streaming]";

function renderMarkdown(content: string, isStreaming: boolean) {
  return render(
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
    </TraycerMarkdown>,
  );
}

describe("<TraycerMarkdown /> streaming tail markers", () => {
  afterEach(() => {
    cleanup();
  });

  it("wraps only blocks at or after the frozen-prefix boundary while streaming", () => {
    const { container } = renderMarkdown(STREAMING_CONTENT, true);

    expect(container.querySelectorAll(STREAMING_TAIL_SELECTOR)).toHaveLength(1);
    expect(
      screen
        .getByRole("heading", { name: "Title" })
        .closest(STREAMING_TAIL_SELECTOR),
    ).toBeNull();
    expect(
      screen.getByText("Stable paragraph.").closest(STREAMING_TAIL_SELECTOR),
    ).toBeNull();

    const tailWrapper = screen
      .getByText("Tail paragraph.")
      .closest<HTMLElement>(STREAMING_TAIL_SELECTOR);
    expect(tailWrapper).not.toBeNull();
    expect(tailWrapper?.classList.contains("contents")).toBe(true);
  });

  it("removes every streaming-tail marker after streaming completes", () => {
    const { container, rerender } = renderMarkdown(STREAMING_CONTENT, true);

    expect(container.querySelectorAll(STREAMING_TAIL_SELECTOR)).toHaveLength(1);

    rerender(
      <TraycerMarkdown
        className={null}
        proseSize="normal"
        components={null}
        remarkPlugins={null}
        rehypePlugins={null}
        quotable={false}
        isStreaming={false}
      >
        {STREAMING_CONTENT}
      </TraycerMarkdown>,
    );

    expect(container.querySelectorAll(STREAMING_TAIL_SELECTOR)).toHaveLength(0);
  });
});

// Rechecking the whole prefix at each bracket costs 16× the work for 4×
// the lines. Count executions of the busiest repair loop, independent of CPU.
it("keeps repair of a growing code fence near linear", async () => {
  const session = new Session();
  session.connect();
  async function work(lines: number): Promise<number> {
    const code = "items[i] = rows[i].tags[0];\n".repeat(lines);
    const view = renderMarkdown("```\n" + code, true);
    const { result } = await session.post("Profiler.takePreciseCoverage");
    expect(view.container.querySelector("pre")?.textContent.trimEnd()).toBe(
      code.trimEnd(),
    );
    view.unmount();
    const counts = result
      .filter((script) => script.url.includes("/remend/"))
      .flatMap((script) => script.functions)
      .flatMap((fn) => fn.ranges.map((range) => range.count));
    const busiest = Math.max(0, ...counts);
    expect(busiest).toBeGreaterThan(lines);
    return busiest;
  }

  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: true,
    });
    const small = await work(25);
    expect(await work(100)).toBeLessThan(6 * small);
  } finally {
    session.disconnect();
  }
});
