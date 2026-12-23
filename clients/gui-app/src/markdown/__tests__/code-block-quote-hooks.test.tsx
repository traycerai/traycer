import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { CodeBlock } from "@/markdown/components/code-block";
import { getOrCreateHighlighter } from "@/markdown/shiki-highlighter";
import { waitForHighlighterReady } from "@/markdown/test-support/wait-for-highlighter-ready";

beforeAll(async () => {
  await getOrCreateHighlighter();
  await waitForHighlighterReady();
});

describe("<CodeBlock /> quote hooks", () => {
  afterEach(() => {
    cleanup();
  });

  it("adds quote code-block hooks on the highlighted DOM path", () => {
    const { container } = render(
      <CodeBlock className="language-ts">{"const x = 1;\n"}</CodeBlock>,
    );

    const root = container
      .querySelector("pre.shiki")
      ?.closest<HTMLElement>("[data-quote-code-block]");
    expect(root).not.toBe(undefined);
    expect(root?.getAttribute("data-language")).toBe("ts");
    expect(root?.querySelectorAll("pre")).toHaveLength(1);
  });

  it("adds quote code-block hooks on the plain fallback DOM path", () => {
    render(
      <CodeBlock className="language-haskell">
        {'main = putStrLn "hi"\n'}
      </CodeBlock>,
    );

    const root = screen
      .getByText('main = putStrLn "hi"')
      .closest<HTMLElement>("[data-quote-code-block]");
    expect(root).not.toBeNull();
    expect(root?.getAttribute("data-language")).toBe("haskell");
    expect(root?.querySelector("pre")).not.toBeNull();
  });

  it("keeps a plain fence marked with an empty language", () => {
    render(<CodeBlock className={undefined}>{"plain fence\n"}</CodeBlock>);

    const root = screen
      .getByText("plain fence")
      .closest<HTMLElement>("[data-quote-code-block]");
    expect(root).not.toBeNull();
    expect(root?.getAttribute("data-language")).toBe("");
  });
});
