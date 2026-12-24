import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MatchedText } from "@/components/matched-text";

afterEach(cleanup);

/** The text with each mark in brackets. */
function marked(container: HTMLElement): string {
  return Array.from(container.childNodes, (node) =>
    node.nodeName === "MARK" ? `[${node.textContent}]` : node.textContent,
  ).join("");
}

describe("<MatchedText />", () => {
  it.each([
    ["Fix #42", "#42", "Fix [#42]"],
    ["Remote host remote", "rem mote", "[Remote] host [remote]"],
    ["Remote host", "r", "Remote host"],
    ["Remote host", "tsoh", "Remote host"],
  ])("marks %j for %j", (text, query, expected) => {
    const { container } = render(
      <MatchedText text={text} query={query} part={null} />,
    );
    expect(marked(container)).toBe(expected);
  });

  it("underlines a mark, which its tint alone may not show", () => {
    const { container } = render(
      <MatchedText text="Remote host" query="host" part={null} />,
    );
    expect(container.querySelector("mark")?.classList).toContain("underline");
  });

  it("marks both sides of the seam where a match runs across it", () => {
    const path = "app/src/index.ts";
    const seam = path.lastIndexOf("/") + 1;
    const directory = render(
      <MatchedText
        text={path}
        query="src/index"
        part={{ from: 0, to: seam }}
      />,
    );
    const name = render(
      <MatchedText
        text={path}
        query="src/index"
        part={{ from: seam, to: path.length }}
      />,
    );
    expect(marked(directory.container)).toBe("app/[src/]");
    expect(marked(name.container)).toBe("[index].ts");
  });
});
