import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";

const line = hostRpcRegistry["chat.continueHere"][1];
const requestV12 = {
  epicId: "epic-1",
  chatId: "chat-1",
  operationId: "8f669ad0-e396-4f2b-95a7-da5a2d962ef3",
  force: false,
};
const folder = {
  workspacePath: "/work/repo",
  repoIdentifier: { owner: "acme", repo: "repo" },
  isPrimary: true,
};

const intents = [
  { kind: "local", ...folder },
  { kind: "import", ...folder, worktreePath: "/worktrees/feature" },
  {
    kind: "worktree",
    ...folder,
    branch: { type: "existing", name: "feature" },
    scripts: null,
  },
  {
    kind: "worktree",
    ...folder,
    branch: {
      type: "new",
      name: "feature",
      source: "upstream/feature",
      carryUncommittedChanges: false,
    },
    scripts: null,
  },
] as const;

describe("chat.continueHere v1.3 worktree intent", () => {
  it("parses omitted intent and an explicitly empty intent exactly", () => {
    expect(
      line.versions[line.latestMinor].contract.requestSchema.parse(requestV12),
    ).toStrictEqual(requestV12);
    expect(
      line.versions[line.latestMinor].contract.requestSchema.parse({
        ...requestV12,
        worktreeIntent: { entries: [] },
      }),
    ).toStrictEqual({ ...requestV12, worktreeIntent: { entries: [] } });
  });

  it.each(intents)("parses a $kind entry exactly", (entry) => {
    expect(
      line.versions[line.latestMinor].contract.requestSchema.parse({
        ...requestV12,
        worktreeIntent: { entries: [entry] },
      }),
    ).toStrictEqual({ ...requestV12, worktreeIntent: { entries: [entry] } });
  });

  it("upgrades frozen v1.2 requests without adding a property", () => {
    expect(
      line.versions[2].contract.requestSchema.parse({
        ...requestV12,
        worktreeIntent: { entries: [] },
      }),
    ).toStrictEqual(requestV12);
    expect(
      line.versions[3].upgradeFromPreviousVersion.upgradeRequest(requestV12),
    ).toStrictEqual(requestV12);
  });
});
