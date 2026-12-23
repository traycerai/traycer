import { describe, expect, it } from "vitest";
import {
  commandRowText,
  splitWorkspacePrefixes,
} from "@/components/chat/segments/tool-row-display";

function shown(text: string, roots: ReadonlyArray<string>): string {
  const parts = splitWorkspacePrefixes(text, roots);
  // What is hidden stays in the row, so a copy and find still see all of it.
  expect(parts.map((part) => part.text).join("")).toBe(text);
  return parts.flatMap((part) => (part.hidden ? [] : [part.text])).join("");
}

describe("splitWorkspacePrefixes", () => {
  it.each([
    ["/w/app/src/a.ts", ["/w/app"], "src/a.ts"],
    ["foo in /w/app/src", ["/w/app/"], "foo in src"],
    ["/w/app/a.ts /w/app/b.ts", ["/w/app"], "a.ts b.ts"],
    // Two folders: the folder's name says which one.
    ["/w/app/a.ts", ["/w/app", "/w/lib"], "app/a.ts"],
    ["/w/app/sub/a.ts", ["/w/app", "/w/app/sub"], "sub/a.ts"],
    ["C:\\w\\app\\a.ts", ["C:\\w\\app"], "a.ts"],
    // Not under a folder: untouched.
    ["/w/app-two/a.ts", ["/w/app"], "/w/app-two/a.ts"],
    ["/x/w/app/a.ts", ["/w/app"], "/x/w/app/a.ts"],
    ["/w/app", ["/w/app"], "/w/app"],
    ["/w/app/a.ts", [], "/w/app/a.ts"],
  ])("%s under %j reads %s", (text, roots, expected) => {
    expect(shown(text, roots)).toBe(expected);
  });
});

describe("commandRowText", () => {
  it("drops the shell a provider ran the command under, and nothing else", () => {
    expect(commandRowText("/usr/bin/zsh -lc 'git status --short'")).toBe(
      "git status --short",
    );
    expect(commandRowText("bash script.sh")).toBe("bash script.sh");
  });
});
