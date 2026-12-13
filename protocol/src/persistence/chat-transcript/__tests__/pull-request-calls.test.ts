import { beforeEach, describe, expect, it } from "vitest";
import {
  pullRequestCallOf,
  pullRequestCallOfCommand,
  pullRequestCallOfTool,
} from "@traycer/protocol/persistence/chat-transcript/pull-request-calls";
import {
  commandBlock,
  parseBlock,
  resetBlockSeq,
  text,
  toolCall,
} from "./support/focused-records";

function field(
  key: string,
  value: string,
): { readonly key: string; readonly label: string; readonly value: string } {
  return { key, label: key, value };
}

beforeEach(() => {
  resetBlockSeq();
});

describe("repository normalization through pullRequestCallOfCommand", () => {
  it("normalizes Owner/Repo, github.com paths, https .git URLs, and trailing slashes to lower-case owner/repo", () => {
    for (const form of [
      "Owner/Repo",
      "github.com/Owner/Repo",
      "https://github.com/Owner/Repo.git",
      "https://github.com/Owner/Repo/",
      "Owner/Repo/",
    ]) {
      expect(pullRequestCallOfCommand(`gh pr create --repo ${form}`)).toEqual({
        repository: "owner/repo",
      });
    }
  });

  it("returns repository null for malformed, multi-segment, overlong, or empty repository strings", () => {
    for (const form of [
      "Acme/Widgets?tag=X",
      "/tmp/x/local.txt",
      "'a/b c'",
      "a/b/c",
      "-bad/repo",
      `${"a".repeat(40)}/repo`,
      '""',
      "/repo",
      "owner/",
      "/",
    ]) {
      expect(pullRequestCallOfCommand(`gh pr create --repo ${form}`)).toEqual({
        repository: null,
      });
    }
  });
});

describe("pullRequestCallOf", () => {
  describe("command blocks and pullRequestCallOfCommand", () => {
    it("extracts owner/repo from gh pr create across --repo, -R, --repo=, -R=, and quoted forms", () => {
      for (const command of [
        "gh pr create --repo Owner/Repo --title t",
        "gh pr create -R owner/repo --title t",
        "gh pr create --repo=owner/repo",
        "gh pr create -R=Acme/A --fill",
        'gh pr create -R "owner/repo"',
      ]) {
        const expected = command.includes("Acme/A") ? "acme/a" : "owner/repo";
        expect(
          pullRequestCallOf(parseBlock(commandBlock({ command }))),
        ).toEqual({ repository: expected });
      }
    });

    it("unwraps shell -lc scripts, skips env assignments, and accepts gh by path", () => {
      const wrapped = "/bin/zsh -lc 'gh pr create --repo Acme/A --fill'";
      expect(pullRequestCallOfCommand(wrapped)).toEqual({
        repository: "acme/a",
      });
      expect(
        pullRequestCallOf(parseBlock(commandBlock({ command: wrapped }))),
      ).toEqual({ repository: "acme/a" });
      expect(
        pullRequestCallOf(
          parseBlock(
            toolCall({
              toolName: "Bash",
              inputDetail: { kind: "command", command: wrapped },
            }),
          ),
        ),
      ).toEqual({ repository: "acme/a" });

      expect(
        pullRequestCallOfCommand("/usr/bin/gh pr create --repo Acme/A"),
      ).toEqual({ repository: "acme/a" });
      expect(
        pullRequestCallOfCommand("GH_PAGER=cat gh pr create --repo Acme/A"),
      ).toEqual({ repository: "acme/a" });
    });

    it("reads simple commands chained by && or ; including inside shell -lc", () => {
      expect(
        pullRequestCallOfCommand("cd x && gh pr create --repo Acme/A"),
      ).toEqual({ repository: "acme/a" });
      expect(
        pullRequestCallOfCommand("cd x; gh pr create --repo Acme/A"),
      ).toEqual({ repository: "acme/a" });
      expect(
        pullRequestCallOfCommand(
          "git push && gh pr create --repo Acme/A --fill",
        ),
      ).toEqual({ repository: "acme/a" });
      expect(
        pullRequestCallOfCommand(
          "/bin/zsh -lc 'git push && gh pr create --repo Acme/A'",
        ),
      ).toEqual({ repository: "acme/a" });
    });

    it("consumes option values with their flags, handles short groups, and fails closed on unknown options or --", () => {
      const bodyWithRepo = pullRequestCallOfCommand(
        'gh pr create --body "--repo=PRIVATE-X/local.txt" --repo Acme/A',
      );
      expect(bodyWithRepo).toEqual({ repository: "acme/a" });
      expect(JSON.stringify(bodyWithRepo)).not.toContain("PRIVATE-X");

      const titleWithFlag = pullRequestCallOfCommand(
        'gh pr create --title "-R=PRIVATE-X/local.txt" --fill',
      );
      expect(titleWithFlag).toEqual({ repository: null });
      expect(JSON.stringify(titleWithFlag)).not.toContain("PRIVATE-X");

      expect(
        pullRequestCallOfCommand('gh pr create --title "#123" -R=Acme/A'),
      ).toEqual({ repository: "acme/a" });
      expect(
        pullRequestCallOfCommand('gh pr create --title "" --repo Acme/A'),
      ).toEqual({ repository: "acme/a" });
      expect(
        pullRequestCallOfCommand("gh pr create --repo Acme/A --unknown x"),
      ).toEqual({ repository: null });
      expect(pullRequestCallOfCommand("gh pr create -dfR Acme/A")).toEqual({
        repository: "acme/a",
      });
      expect(pullRequestCallOfCommand("gh pr create -RAcme/A")).toEqual({
        repository: "acme/a",
      });
      expect(
        pullRequestCallOfCommand("gh pr create --repo Acme/A -- extra"),
      ).toEqual({ repository: null });
    });

    it("removes backslash-newline line continuations unquoted and inside double quotes", () => {
      const continuedBody = pullRequestCallOfCommand(
        'gh pr create --body \\\n  "--repo=PRIVATE-X/local.txt" --fill',
      );
      expect(continuedBody).toEqual({ repository: null });
      expect(JSON.stringify(continuedBody).toLowerCase()).not.toContain(
        "private-x",
      );

      expect(
        pullRequestCallOfCommand("gh pr create -R \\\n  Acme/A --fill"),
      ).toEqual({ repository: "acme/a" });
      expect(
        pullRequestCallOfCommand("gh pr create --repo \\\n Acme/A"),
      ).toEqual({ repository: "acme/a" });
      expect(
        pullRequestCallOfCommand('gh pr create --title "a\\\nb" --repo Acme/A'),
      ).toEqual({ repository: "acme/a" });
    });

    it("escapes only shell-special characters inside double quotes and preserves literal backslashes", () => {
      expect(
        pullRequestCallOfCommand('gh pr create --repo "Acme/\\Repo"'),
      ).toEqual({ repository: null });
      expect(
        pullRequestCallOfCommand('gh pr create --repo "Acme/A\\\\"'),
      ).toEqual({ repository: null });

      expect(
        pullRequestCallOfCommand(
          'gh pr create --title "a \\"b\\"" --repo Acme/A',
        ),
      ).toEqual({ repository: "acme/a" });
      expect(
        pullRequestCallOfCommand('gh pr create --title "a\\\\b" --repo Acme/A'),
      ).toEqual({ repository: "acme/a" });
      expect(
        pullRequestCallOfCommand(
          'gh pr create --title "cost \\$5" --repo Acme/A',
        ),
      ).toEqual({ repository: "acme/a" });
    });

    it("fails closed on pipes, ||, expansions, here-docs, printf tricks, echo, other binaries/subcommands, and unbalanced quotes", () => {
      expect(
        pullRequestCallOfCommand("git push | gh pr create --repo Acme/A"),
      ).toBeNull();
      expect(
        pullRequestCallOfCommand("git push || gh pr create --repo Acme/A"),
      ).toBeNull();
      expect(
        pullRequestCallOfCommand("gh pr create --title $T --repo Acme/A"),
      ).toBeNull();

      const heredoc =
        "cat <<'DOC'\ngh pr create --repo PRIVATE-X/local.txt\nDOC";
      const heredocResult = pullRequestCallOfCommand(heredoc);
      expect(heredocResult).toBeNull();
      expect(JSON.stringify(heredocResult)).not.toContain("PRIVATE-X");

      const printfResult = pullRequestCallOfCommand(
        'printf "%s\\n" ";" gh pr create --repo PRIVATE-X/local.txt',
      );
      expect(printfResult).toBeNull();
      expect(JSON.stringify(printfResult)).not.toContain("PRIVATE-X");

      expect(
        pullRequestCallOf(
          parseBlock(
            commandBlock({ command: 'echo "run gh pr create later"' }),
          ),
        ),
      ).toBeNull();
      expect(
        pullRequestCallOf(
          parseBlock(commandBlock({ command: "ghx pr create" })),
        ),
      ).toBeNull();
      expect(
        pullRequestCallOf(parseBlock(commandBlock({ command: "gh pr list" }))),
      ).toBeNull();
      expect(
        pullRequestCallOf(
          parseBlock(
            commandBlock({ command: 'gh pr create --title "unclosed' }),
          ),
        ),
      ).toBeNull();
    });

    it("stops reading flags at a shell comment and ignores --repo inside quoted body arguments", () => {
      const commented = pullRequestCallOfCommand(
        "gh pr create --fill # example --repo PRIVATE-X/local.txt",
      );
      expect(commented).toEqual({ repository: null });
      expect(JSON.stringify(commented)).not.toContain("PRIVATE-X");

      const quotedBody = pullRequestCallOf(
        parseBlock(
          commandBlock({
            command: "gh pr create --body 'a --repo /tmp/PRIVATE/local.txt'",
          }),
        ),
      );
      expect(quotedBody).toEqual({ repository: null });
    });
  });

  describe("tool_call blocks and pullRequestCallOfTool", () => {
    it("reads command inputDetail and does not read inputSummary", () => {
      expect(
        pullRequestCallOf(
          parseBlock(
            toolCall({
              toolName: "Bash",
              inputDetail: {
                kind: "command",
                command: "gh pr create --repo Owner/Repo --title t",
              },
            }),
          ),
        ),
      ).toEqual({ repository: "owner/repo" });

      expect(
        pullRequestCallOf(
          parseBlock(
            toolCall({
              toolName: "Bash",
              inputDetail: {
                kind: "command",
                command: 'echo "run gh pr create later"',
              },
            }),
          ),
        ),
      ).toBeNull();

      expect(
        pullRequestCallOf(
          parseBlock(
            toolCall({
              toolName: "Bash",
              inputSummary: "gh pr create --repo Acme/A",
              inputDetail: null,
            }),
          ),
        ),
      ).toBeNull();
    });

    it("recognizes create_pull_request, github/create_pull_request, and mcp__github__create_pull_request", () => {
      const entries = [field("owner", "Acme"), field("repo", "A")];
      expect(
        pullRequestCallOfTool("github/create_pull_request", {
          kind: "fields",
          entries,
        }),
      ).toEqual({ repository: "acme/a" });

      expect(
        pullRequestCallOfTool("mcp__github__create_pull_request", {
          kind: "fields",
          entries,
        }),
      ).toEqual({ repository: "acme/a" });

      expect(
        pullRequestCallOf(
          parseBlock(
            toolCall({
              toolName: "create_pull_request",
              inputDetail: {
                kind: "fields",
                entries: [field("repository", "Owner/Repo")],
              },
            }),
          ),
        ),
      ).toEqual({ repository: "owner/repo" });
    });

    it("returns repository null for invalid or missing fields on a create tool, and null for non-create tools", () => {
      expect(
        pullRequestCallOf(
          parseBlock(
            toolCall({
              toolName: "create_pull_request",
              inputDetail: {
                kind: "fields",
                entries: [field("owner", "a"), field("repo", "b PRIVATE")],
              },
            }),
          ),
        ),
      ).toEqual({ repository: null });

      expect(
        pullRequestCallOf(
          parseBlock(
            toolCall({
              toolName: "create_pull_request",
              inputDetail: null,
            }),
          ),
        ),
      ).toEqual({ repository: null });

      expect(
        pullRequestCallOf(
          parseBlock(
            toolCall({
              toolName: "not_create_pull_request_tool",
              inputDetail: {
                kind: "fields",
                entries: [field("owner", "owner"), field("repo", "repo")],
              },
            }),
          ),
        ),
      ).toBeNull();
    });
  });

  describe("private-string rejection", () => {
    it("never yields a repository containing private tokens from query params, body flags, or space-bearing fields", () => {
      const cases = [
        pullRequestCallOf(
          parseBlock(
            commandBlock({
              command: "gh pr create --repo Acme/Widgets?tag=PRIVATE-X",
            }),
          ),
        ),
        pullRequestCallOf(
          parseBlock(
            commandBlock({
              command:
                "gh pr create --body 'a --repo /tmp/PRIVATE-X/local.txt'",
            }),
          ),
        ),
        pullRequestCallOf(
          parseBlock(
            toolCall({
              toolName: "create_pull_request",
              inputDetail: {
                kind: "fields",
                entries: [field("repo", "a/b PRIVATE-X")],
              },
            }),
          ),
        ),
      ];

      for (const call of cases) {
        expect(call).toEqual({ repository: null });
        expect((call?.repository ?? "").toLowerCase()).not.toContain("private");
      }

      expect(
        pullRequestCallOf(parseBlock(text({ text: "gh pr create" }))),
      ).toBeNull();
    });
  });
});
