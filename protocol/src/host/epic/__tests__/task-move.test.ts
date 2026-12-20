import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  epicMoveNudgeV10,
  epicMoveSourceFactsResponseSchema,
  epicMoveSourceFactsV10,
} from "@traycer/protocol/host/epic/task-move";
import {
  taskMovePreviewResponseSchema,
  taskMoveRequestRequestSchema,
  taskMoveResponseSchema,
  taskMoveStartRequestSchema,
} from "@traycer/protocol/host/epic/task-move-cloud";

const MOVE_ID = "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f";

const MOVE = {
  moveId: MOVE_ID,
  from: { kind: "personal", userId: "user-1" },
  to: { kind: "team", environmentId: "env-1" },
  targetHostId: "host-2",
  state: "preparing",
  endReason: null,
  chats: [],
  folders: [],
  requestedByUserId: null,
  expiresAt: null,
  pausedThreads: [],
};

const PREVIEW = {
  refusals: [],
  losesAccess: [],
  blockingChats: [],
  stayingChats: 0,
  attachmentBytes: 0,
  repos: [],
  foldersNotBrought: [],
  reposNeededOnTarget: [],
};

function answer(move: object) {
  return { move, startsAllowed: true };
}

describe("task move host methods", () => {
  it.each([
    ["epic.move.sourceFacts", epicMoveSourceFactsV10],
    ["epic.move.nudge", epicMoveNudgeV10],
  ] as const)(
    "registers %s as optional 1.0, off the released floor",
    (method, contract) => {
      const entry = hostRpcRegistry[method];
      expect(entry.degrade).toEqual({ kind: "unsupported" });
      expect(entry[1].latestMinor).toBe(0);
      expect(entry[1].versions[0].contract).toBe(contract);
      expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);
    },
  );

  it("carries a worktree folder with the workspace it belongs to, and one whose unpushed work could not be counted", () => {
    const facts = epicMoveSourceFactsResponseSchema.parse({
      chats: [],
      folders: [
        {
          folderPath: "/worktrees/web/fix-login",
          workspacePath: "/code/web",
          repo: { owner: "acme", repo: "web" },
          branch: "main",
          unpushedCommits: 0,
          editedFiles: 0,
          newFiles: 0,
          limits: ["not-checked"],
        },
      ],
    });
    expect(facts.folders[0]).toMatchObject({
      folderPath: "/worktrees/web/fix-login",
      workspacePath: "/code/web",
      limits: ["not-checked"],
    });
  });
});

describe("task move cloud routes", () => {
  it("refuses a start whose move id is not a uuid, so a repeat cannot be a second move", () => {
    const start = {
      taskId: "task-1",
      plan: {
        to: { kind: "team", environmentId: "env-1" },
        targetHostId: "host-2",
        privateChatIds: [],
        leaveChatIds: [],
        cloudCopyChatIds: [],
        folders: [
          {
            sourceHostId: "host-1",
            folderPath: "/worktrees/web/fix-login",
            workspacePath: "/code/web",
            repo: { owner: "acme", repo: "web" },
            bring: true,
          },
          {
            sourceHostId: "host-1",
            folderPath: "/code/notes",
            workspacePath: "/code/notes",
            repo: null,
            bring: false,
          },
        ],
        bringUnpushedWork: true,
      },
    };
    expect(
      taskMoveStartRequestSchema.safeParse({ ...start, moveId: MOVE_ID })
        .success,
    ).toBe(true);
    expect(
      taskMoveStartRequestSchema.safeParse({ ...start, moveId: "move-1" })
        .success,
    ).toBe(false);
    // A folder must name the task's workspace it belongs to.
    expect(
      taskMoveStartRequestSchema.safeParse({
        ...start,
        moveId: MOVE_ID,
        plan: {
          ...start.plan,
          folders: [
            {
              sourceHostId: "host-1",
              folderPath: "/code/web",
              repo: null,
              bring: true,
            },
          ],
        },
      }).success,
    ).toBe(false);
  });

  it("refuses a move request aimed at a team instead of a person", () => {
    expect(
      taskMoveRequestRequestSchema.safeParse({
        taskId: "task-1",
        moveId: MOVE_ID,
        to: { kind: "team", environmentId: "env-2" },
      }).success,
    ).toBe(false);
  });

  it("names each folder of a move by its workspace, repo and branch, and refuses one without them", () => {
    const folder = {
      sourceHostId: "host-1",
      folderPath: "/worktrees/web/fix-login",
      workspacePath: "/code/web",
      repo: { owner: "acme", repo: "web" },
      branch: null,
      state: "pending",
    };
    expect(
      taskMoveResponseSchema.parse(answer({ ...MOVE, folders: [folder] })).move
        ?.folders,
    ).toEqual([folder]);
    expect(
      taskMoveResponseSchema.safeParse(
        answer({
          ...MOVE,
          folders: [
            {
              sourceHostId: "host-1",
              folderPath: "/code/web",
              state: "pending",
            },
          ],
        }),
      ).success,
    ).toBe(false);
  });

  it("reads a state and an end reason a newer server added as unknown", () => {
    const read = taskMoveResponseSchema.parse(
      answer({ ...MOVE, state: "paused", endReason: "superseded" }),
    );
    expect(read.move?.state).toBe("unknown");
    expect(read.move?.endReason).toBe("unknown");
  });

  it("reads a place and a lost access a newer server added as unknown", () => {
    const read = taskMoveResponseSchema.parse(
      answer({
        ...MOVE,
        from: { kind: "organization", organizationId: "org-1" },
        to: { kind: "personal", userId: "user-2" },
      }),
    );
    expect(read.move?.from).toEqual({ kind: "unknown" });
    expect(read.move?.to).toEqual({ kind: "personal", userId: "user-2" });
    const preview = taskMovePreviewResponseSchema.parse({
      ...PREVIEW,
      losesAccess: [{ kind: "link" }, { kind: "guest", guestId: "g-1" }],
    });
    expect(preview.losesAccess).toEqual([
      { kind: "link" },
      { kind: "unknown" },
    ]);
  });

  it("carries who asked and when a request lapses, and refuses an answer that leaves them out", () => {
    const request = {
      ...MOVE,
      state: "requested",
      requestedByUserId: "user-1",
      expiresAt: 1_767_225_600_000,
    };
    const read = taskMoveResponseSchema.parse(answer(request));
    expect(read.move?.requestedByUserId).toBe("user-1");
    expect(read.move?.expiresAt).toBe(1_767_225_600_000);
    const { expiresAt: _expiresAt, ...withoutExpiry } = request;
    expect(
      taskMoveResponseSchema.safeParse(answer(withoutExpiry)).success,
    ).toBe(false);
  });

  it("reads the folders a move does not bring and the repos a person's computer needs", () => {
    const preview = taskMovePreviewResponseSchema.parse({
      ...PREVIEW,
      foldersNotBrought: [
        {
          sourceHostId: "host-1",
          folderPath: "/code/notes",
          reason: "no-remote-to-person",
        },
        {
          sourceHostId: "host-3",
          folderPath: "/code/api",
          reason: "no-common-owner",
        },
        { sourceHostId: "host-2", folderPath: "/code/web", reason: "later" },
      ],
      reposNeededOnTarget: [{ owner: "acme", repo: "web" }],
    });
    expect(preview.foldersNotBrought.map((folder) => folder.reason)).toEqual([
      "no-remote-to-person",
      "no-common-owner",
      "unknown",
    ]);
    expect(preview.reposNeededOnTarget).toEqual([
      { owner: "acme", repo: "web" },
    ]);
  });

  it("names the agents whose connector thread a move paused", () => {
    const read = taskMoveResponseSchema.parse(
      answer({
        ...MOVE,
        state: "done",
        endReason: "moved",
        pausedThreads: [
          { chatId: "chat-1", provider: "slack" },
          { chatId: "chat-2", provider: "jira" },
          { chatId: "chat-3", provider: "linear" },
        ],
      }),
    );
    expect(read.move?.pausedThreads).toEqual([
      { chatId: "chat-1", provider: "slack" },
      { chatId: "chat-2", provider: "jira" },
      { chatId: "chat-3", provider: "unknown" },
    ]);
  });

  it("answers whether starting is allowed beside the move, and refuses an answer without it", () => {
    expect(
      taskMoveResponseSchema.parse({ move: null, startsAllowed: false }),
    ).toEqual({ move: null, startsAllowed: false });
    expect(taskMoveResponseSchema.safeParse({ move: null }).success).toBe(
      false,
    );
  });

  it("reads the newer blocking reasons and refusal as themselves, and a retired reason as unknown", () => {
    const preview = taskMovePreviewResponseSchema.parse({
      ...PREVIEW,
      refusals: ["CHAT_NOT_MOVABLE", "TOO_MANY_CHATS"],
      blockingChats: [
        { chatId: "chat-1", reason: "kept-copy-on-target" },
        { chatId: "chat-2", reason: "no-synced-copy" },
        { chatId: "chat-3", reason: "owner-clash" },
        { chatId: "chat-4", reason: "on-target-computer" },
      ],
    });
    expect(preview.refusals).toEqual(["CHAT_NOT_MOVABLE", "TOO_MANY_CHATS"]);
    expect(preview.blockingChats).toEqual([
      { chatId: "chat-1", reason: "unknown" },
      { chatId: "chat-2", reason: "no-synced-copy" },
      { chatId: "chat-3", reason: "owner-clash" },
      { chatId: "chat-4", reason: "on-target-computer" },
    ]);
  });
});
