import { beforeEach, describe, expect, it } from "vitest";
import {
  pullRequestCallOf,
  repositoryOf,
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

describe("repositoryOf", () => {
  it("normalizes Owner/Repo, github.com paths, https .git URLs, and trailing slashes to lower-case owner/repo", () => {
    expect(repositoryOf("Owner/Repo")).toBe("owner/repo");
    expect(repositoryOf("github.com/Owner/Repo")).toBe("owner/repo");
    expect(repositoryOf("https://github.com/Owner/Repo.git")).toBe(
      "owner/repo",
    );
    expect(repositoryOf("https://github.com/Owner/Repo/")).toBe("owner/repo");
    expect(repositoryOf("Owner/Repo/")).toBe("owner/repo");
  });

  it("returns null for malformed, multi-segment, overlong, or empty repository strings", () => {
    expect(repositoryOf("Acme/Widgets?tag=X")).toBeNull();
    expect(repositoryOf("/tmp/x/local.txt")).toBeNull();
    expect(repositoryOf("a/b c")).toBeNull();
    expect(repositoryOf("a/b/c")).toBeNull();
    expect(repositoryOf("-bad/repo")).toBeNull();
    expect(repositoryOf(`${"a".repeat(40)}/repo`)).toBeNull();
    expect(repositoryOf("")).toBeNull();
    expect(repositoryOf("/repo")).toBeNull();
    expect(repositoryOf("owner/")).toBeNull();
    expect(repositoryOf("/")).toBeNull();
  });
});

describe("pullRequestCallOf", () => {
  describe("command blocks", () => {
    it("extracts owner/repo from gh pr create across --repo, -R, --repo=, and quoted forms", () => {
      expect(
        pullRequestCallOf(
          parseBlock(
            commandBlock({
              command: "cd repo && gh pr create --repo Owner/Repo --title t",
            }),
          ),
        ),
      ).toEqual({ repository: "owner/repo" });

      expect(
        pullRequestCallOf(
          parseBlock(
            commandBlock({ command: "gh pr create -R owner/repo --title t" }),
          ),
        ),
      ).toEqual({ repository: "owner/repo" });

      expect(
        pullRequestCallOf(
          parseBlock(
            commandBlock({ command: "gh pr create --repo=owner/repo" }),
          ),
        ),
      ).toEqual({ repository: "owner/repo" });

      expect(
        pullRequestCallOf(
          parseBlock(commandBlock({ command: 'gh pr create -R "owner/repo"' })),
        ),
      ).toEqual({ repository: "owner/repo" });
    });

    it("ignores --repo inside a quoted body argument and returns repository null", () => {
      const call = pullRequestCallOf(
        parseBlock(
          commandBlock({
            command: "gh pr create --body 'a --repo /tmp/PRIVATE/local.txt'",
          }),
        ),
      );
      expect(call).toEqual({ repository: null });
    });

    it("returns null for mentions in echo, other binaries, other gh subcommands, and unbalanced quotes", () => {
      expect(
        pullRequestCallOf(
          parseBlock(commandBlock({ command: 'echo "run gh pr create later"' })),
        ),
      ).toBeNull();
      expect(
        pullRequestCallOf(parseBlock(commandBlock({ command: "ghx pr create" }))),
      ).toBeNull();
      expect(
        pullRequestCallOf(parseBlock(commandBlock({ command: "gh pr list" }))),
      ).toBeNull();
      expect(
        pullRequestCallOf(
          parseBlock(commandBlock({ command: 'gh pr create --title "unclosed' })),
        ),
      ).toBeNull();
    });
  });

  describe("tool_call blocks", () => {
    it("reads command inputDetail the same as a command block and ignores inputSummary-only mentions", () => {
      expect(
        pullRequestCallOf(
          parseBlock(
            toolCall({
              toolName: "Bash",
              inputDetail: {
                kind: "command",
                command: "cd repo && gh pr create --repo Owner/Repo --title t",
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
              inputSummary: "gh pr create --repo owner/repo",
              inputDetail: null,
            }),
          ),
        ),
      ).toBeNull();
    });

    it("recognizes create_pull_request and prefixed MCP tools with owner/repo or repository fields", () => {
      expect(
        pullRequestCallOf(
          parseBlock(
            toolCall({
              toolName: "create_pull_request",
              inputDetail: {
                kind: "fields",
                entries: [field("owner", "Owner"), field("repo", "Repo")],
              },
            }),
          ),
        ),
      ).toEqual({ repository: "owner/repo" });

      expect(
        pullRequestCallOf(
          parseBlock(
            toolCall({
              toolName: "mcp__github__create_pull_request",
              inputDetail: {
                kind: "fields",
                entries: [field("owner", "Owner"), field("repo", "Repo")],
              },
            }),
          ),
        ),
      ).toEqual({ repository: "owner/repo" });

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
