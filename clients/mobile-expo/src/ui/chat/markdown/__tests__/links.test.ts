import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MarkdownHost } from "../host";
import { openable } from "../links";

const openLink = vi.fn<MarkdownHost["openLink"]>();
const openFile = vi.fn<(path: string, line: number | null) => void>();

const host: MarkdownHost = {
  openLink,
  openFile,
  openMention: null,
  title: () => null,
  openPicture: null,
  renderPicture: null,
};

describe("openable", () => {
  beforeEach(() => {
    openLink.mockReset();
    openFile.mockReset();
  });

  it.each(["https://example.com/a", "mailto:sam@example.com"])(
    "opens %s as an address that can be shared",
    (href) => {
      const link = openable(href, host);
      link?.open();

      expect(link?.url).toBe(href);
      expect(openLink.mock.calls).toEqual([[href]]);
      expect(openFile).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["src/a.ts:12", "src/a.ts"],
    ["a.ts:12", "./a.ts"],
    ["a.ts:12:3", "./a.ts"],
  ])("opens %s as a file at its line", (href, path) => {
    const link = openable(href, host);
    link?.open();

    expect(link?.url).toBeNull();
    expect(openFile.mock.calls).toEqual([[path, 12]]);
    expect(openLink).not.toHaveBeenCalled();
  });

  it("opens no file when the screen cannot show one", () => {
    expect(openable("src/a.ts:12", { ...host, openFile: null })).toBeNull();
  });

  it.each([
    "javascript:run()",
    "JavaScript:run()",
    "data:text/html,hello",
    "#heading",
  ])("never opens %s", (href) => {
    expect(openable(href, host)).toBeNull();
  });
});
