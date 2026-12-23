import { describe, expect, it } from "vitest";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { deriveToolInputSummary } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import {
  commandRowText,
  hiddenPathPrefixLength,
  isPathTitle,
} from "@/components/chat/segments/tool-row-display";

describe("hiddenPathPrefixLength", () => {
  it.each([
    ["/w/app/src/a.ts", ["/w/app"], "src/a.ts"],
    ["/w/app/src/a.ts:3-9", ["/w/app/"], "src/a.ts:3-9"],
    ["/w/my app/my file.ts", ["/w/my app"], "my file.ts"],
    // One path: a second prefix inside it is part of its name.
    ["/w/app/logs /w/app/a.ts", ["/w/app"], "logs /w/app/a.ts"],
    // Two folders: enough of the folder's path says which one.
    ["/w/app/a.ts", ["/w/app", "/w/lib"], "app/a.ts"],
    ["/work/app/a.ts", ["/work/app", "/checkouts/app"], "work/app/a.ts"],
    ["/w/app/a.ts", ["/w/app", "/x/w/app"], "/w/app/a.ts"],
    ["/w/app/sub/a.ts", ["/w/app", "/w/app/sub"], "sub/a.ts"],
    // Windows: either separator, any case.
    ["C:\\w\\app\\a.ts", ["C:\\w\\app"], "a.ts"],
    ["c:/work/app/a.ts", ["C:\\Work\\App"], "a.ts"],
    ["\\\\nas\\code\\app\\a.ts", ["\\\\nas\\code\\app"], "a.ts"],
    // Not under a folder: untouched. A POSIX backslash is part of a name.
    ["/w/app\\backup/notes.md", ["/w/app"], "/w/app\\backup/notes.md"],
    ["/W/App/a.ts", ["/w/app"], "/W/App/a.ts"],
    ["/w/app/../secret.txt", ["/w/app"], "/w/app/../secret.txt"],
    ["/w/app-two/a.ts", ["/w/app"], "/w/app-two/a.ts"],
    ["/x/w/app/a.ts", ["/w/app"], "/x/w/app/a.ts"],
    ["/w/app", ["/w/app"], "/w/app"],
    ["/etc/hosts", ["/"], "/etc/hosts"],
    ["/w/app/a.ts", [], "/w/app/a.ts"],
  ])("%s under %j reads %s", (path, roots, expected) => {
    expect(path.slice(hiddenPathPrefixLength(path, roots))).toBe(expected);
  });
});

describe("isPathTitle", () => {
  it.each([
    ["Read", { path: "/w/app/a.ts", startLine: 3, endLine: 9 }, true],
    ["Read", { file_path: "/w/app/a.ts" }, true],
    ["list_files", { dir: "/w/app/src" }, true],
    ["WebSearch", { query: "error at /w/app/a.ts" }, false],
    ["WebSearch", { query: "/w/app/a.ts" }, false],
    ["Glob", { pattern: "/w/app/**/*.ts", path: "/w/app" }, false],
    ["note", { text: "/w/app/a.ts" }, false],
    ["Bash", { command: "/w/app/run.sh" }, false],
  ])("%s with %j: %s", (toolName, input, expected) => {
    expect(
      isPathTitle(
        deriveToolInputSummary(toolName, input),
        deriveToolInputDetail(toolName, input),
      ),
    ).toBe(expected);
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
