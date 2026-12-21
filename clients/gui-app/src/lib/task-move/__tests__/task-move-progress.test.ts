import { formatSettingsDate } from "@/lib/settings/settings-date";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { taskMoveResponseSchema } from "@traycer/protocol/host/epic/task-move-cloud";
import { baseMove, surroundingsOf } from "./task-move-fixtures";
import {
  buildTaskMoveFinalModel,
  buildTaskMoveMovingModel,
  taskMoveFreezes,
  taskMoveRequestLine,
} from "@/lib/task-move/task-move-progress";

const SURROUNDINGS = surroundingsOf({
  toName: "Acme Platform",
  agentTitles: new Map([
    ["busy", "Refactor retry loop"],
    ["idle", "Write the incident summary"],
  ]),
  agentHosts: new Map([
    ["busy", "host-laptop"],
    ["idle", "host-mini"],
  ]),
  busyChatIds: new Set(["busy"]),
  hostLabels: new Map([
    ["host-laptop", "MacBook Pro"],
    ["host-mini", "Mac mini"],
    ["host-box", "build-box-01"],
  ]),
  names: new Map([["env-north", "Northwind"]]),
  viewer: { userId: "user-me", adminOfEnvironmentIds: new Set(["env-north"]) },
});

function statuses(target: TaskMove): ReadonlyArray<string> {
  return buildTaskMoveMovingModel(target, SURROUNDINGS).rows.map(
    (row) => `${row.title}: ${row.status}${row.canStop ? " +stop" : ""}`,
  );
}

describe("the moving dialog's status words", () => {
  it("says each agent's step, with Stop now only for a turn that holds the move", () => {
    const target = baseMove({
      chats: [
        { chatId: "busy", state: "pending", sourceHostId: null },
        { chatId: "idle", state: "pending", sourceHostId: null },
        { chatId: "c", state: "copied", sourceHostId: null },
      ],
    });
    expect(statuses(target)).toEqual([
      "Refactor retry loop: Finishing its turn +stop",
      "Write the incident summary: Waiting",
      "Untitled agent: Ready",
    ]);
    // Saved in the cloud before the owner changes: counted, and the move can
    // still be cancelled.
    const model = buildTaskMoveMovingModel(target, SURROUNDINGS);
    expect(model.moved).toBe(1);
    expect(model.canCancel).toBe(true);
  });

  it("only finishes once the owner changed: saved agents count, no Cancel", () => {
    const model = buildTaskMoveMovingModel(
      baseMove({
        state: "committed",
        chats: [
          { chatId: "busy", state: "rekeyed", sourceHostId: null },
          { chatId: "idle", state: "copied", sourceHostId: null },
        ],
      }),
      SURROUNDINGS,
    );
    expect(model.moved).toBe(2);
    expect(model.finishing).toBe(true);
    expect(model.canCancel).toBe(false);
  });

  it("reads a step a newer server added as moving, not as a failure", () => {
    const parsed = taskMoveResponseSchema.parse({
      move: {
        ...baseMove({}),
        chats: [{ chatId: "idle", state: "teleporting", sourceHostId: null }],
      },
      startsAllowed: true,
    }).move;
    if (parsed === null) throw new Error("expected a move");
    const model = buildTaskMoveMovingModel(
      { ...parsed, state: "unknown" },
      SURROUNDINGS,
    );
    expect(model.rows.map((row) => row.status)).toEqual(["Moving"]);
    expect(model.description).toBe("Moving…");
    expect(model.canCancel).toBe(false);
  });

  it("names where each agent went back while a cancel puts things back", () => {
    expect(
      statuses(
        baseMove({
          state: "rolling_back",
          chats: [
            { chatId: "busy", state: "pending", sourceHostId: null },
            { chatId: "idle", state: "copied", sourceHostId: null },
          ],
        }),
      ),
    ).toEqual([
      "Refactor retry loop: Back on MacBook Pro",
      "Write the incident summary: Back on Mac mini",
    ]);
  });
});

describe("which moves freeze the task", () => {
  it("freezes on a state this build does not know only while the move has no end reason", () => {
    expect(
      taskMoveFreezes(baseMove({ state: "unknown", endReason: null })),
    ).toBe(true);
    expect(
      taskMoveFreezes(baseMove({ state: "unknown", endReason: "unknown" })),
    ).toBe(false);
    expect(
      taskMoveFreezes(baseMove({ state: "done", endReason: "moved" })),
    ).toBe(false);
  });
});

describe("who may cancel a move", () => {
  it.each([
    ["the owner who started it, before the owner changed", baseMove({}), true],
    ["after the owner changed", baseMove({ state: "committed" }), false],
    [
      "someone else on a person's task",
      baseMove({ from: { kind: "personal", userId: "user-other" } }),
      false,
    ],
    [
      "an Admin of the team it leaves",
      baseMove({ from: { kind: "team", environmentId: "env-north" } }),
      true,
    ],
    [
      "a member who is no Admin of the team it leaves",
      baseMove({ from: { kind: "team", environmentId: "env-south" } }),
      false,
    ],
  ] as const)("%s", (_name, target, allowed) => {
    expect(buildTaskMoveMovingModel(target, SURROUNDINGS).canCancel).toBe(
      allowed,
    );
  });
});

describe("the status word of every agent state", () => {
  it.each([
    ["published", "Moving"],
    ["copying", "Moving"],
    ["copied", "Ready"],
    ["rekeyed", "Moved"],
    ["unknown", "Moving"],
  ] as const)(
    "%s reads as %s, with dots only while it moves",
    (state, word) => {
      const row = buildTaskMoveMovingModel(
        baseMove({ chats: [{ chatId: "idle", state, sourceHostId: null }] }),
        SURROUNDINGS,
      ).rows[0];
      expect(row).toMatchObject({
        status: word,
        working: word === "Moving",
        canStop: false,
      });
    },
  );
});

describe("a request that lapses today", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("says today, not a bare time", () => {
    vi.useFakeTimers({ now: new Date(2031, 2, 14, 8, 0) });
    const expiresAt = new Date(2031, 2, 14, 9, 30).getTime();
    const line = taskMoveRequestLine(
      baseMove({
        from: { kind: "team", environmentId: "env-north" },
        to: { kind: "personal", userId: "user-dana" },
        targetHostId: null,
        state: "requested",
        expiresAt,
      }),
      SURROUNDINGS,
    )?.line;
    expect(line).toBe(
      `Waiting for them to accept. Expires today at ${formatSettingsDate(expiresAt, true)}.`,
    );
  });
});

describe("two agents in separate copies of one repository", () => {
  function copy(
    folderPath: string,
    branch: string | null,
    state: TaskMove["folders"][number]["state"],
  ): TaskMove["folders"][number] {
    return {
      sourceHostId: "host-a",
      folderPath,
      workspacePath: "/code/web",
      repo: { owner: "acme", repo: "web" },
      branch,
      bring: false,
      state,
    };
  }

  it("are named from the move itself, with no plan in this window, in progress, a failure and the done view", () => {
    const moving = buildTaskMoveMovingModel(
      baseMove({
        folders: [
          copy("/wt/web/main", "main", "ready"),
          copy("/wt/web/search", "search", "failed"),
        ],
      }),
      SURROUNDINGS,
    );
    expect(moving.prep?.sub).toBe("Setting up web · main and web · search");
    expect(moving.problems.map((problem) => problem.line)).toEqual([
      "web · search could not be brought to build-box-01.",
    ]);
    const done = buildTaskMoveFinalModel(
      baseMove({
        state: "done",
        endReason: "moved",
        folders: [
          copy("/wt/web/main", "main", "ready"),
          copy("/wt/web/search", "search", "skipped"),
        ],
      }),
      SURROUNDINGS,
    );
    expect(done.after).toBe(
      ". web · search moved without its code. Setting up web · main on it.",
    );
    const placed = buildTaskMoveFinalModel(
      baseMove({
        state: "done",
        endReason: "moved",
        folders: [copy("/wt/web/main", "main", "placed")],
      }),
      SURROUNDINGS,
    );
    expect(placed.after).not.toContain("Setting up");
    const arriving = buildTaskMoveFinalModel(
      baseMove({
        state: "done",
        endReason: "moved",
        chats: [
          { chatId: "busy", state: "rekeyed", sourceHostId: null },
          { chatId: "idle", state: "rekeyed", sourceHostId: null },
        ],
      }),
      SURROUNDINGS,
    );
    expect(arriving.before).toContain("Its agents arrive on ");
    expect(arriving.after).toBe(
      " as soon as it is on, and open once they have.",
    );
  });

  it("keep their name when the branch arrives, a copy named for its branch before it is packed", () => {
    const named = (branch: string | null) =>
      buildTaskMoveMovingModel(
        baseMove({ folders: [copy("/wt/web/search", branch, "pending")] }),
        SURROUNDINGS,
      ).prep?.sub;
    expect(named(null)).toBe("Setting up web · search");
    expect(named("search")).toBe(named(null));
  });
});

describe("a folder the move does not bring", () => {
  it("is not set up, and the prep line names only the folders that come", () => {
    const folders: TaskMove["folders"] = [
      {
        sourceHostId: "host-a",
        folderPath: "/code/web",
        workspacePath: "/code/web",
        repo: null,
        branch: null,
        bring: false,
        state: "ready",
      },
      {
        sourceHostId: "host-a",
        folderPath: "/code/notes",
        workspacePath: "/code/notes",
        repo: null,
        branch: null,
        bring: false,
        state: "skipped",
      },
    ];
    const prep = buildTaskMoveMovingModel(
      baseMove({ folders }),
      SURROUNDINGS,
    ).prep;
    expect(prep?.sub).toBe("Setting up web");
    expect(prep?.status).toBe("Ready");
    expect(
      buildTaskMoveMovingModel(
        baseMove({ folders: folders.slice(1) }),
        SURROUNDINGS,
      ).prep,
    ).toBeNull();
  });
});

describe("the line about unpushed work", () => {
  const folder = (
    path: string,
    bring: boolean,
    state: TaskMove["folders"][number]["state"],
  ): TaskMove["folders"][number] => ({
    sourceHostId: "host-a",
    folderPath: path,
    workspacePath: path,
    repo: { owner: "acme", repo: "web" },
    branch: null,
    bring,
    state,
  });
  const sub = (folders: TaskMove["folders"]) =>
    buildTaskMoveMovingModel(baseMove({ folders }), SURROUNDINGS).prep?.sub;

  it("is absent when no folder brings work, even if its code comes", () => {
    expect(sub([folder("/code/web", false, "pending")])).toBe("Setting up web");
  });

  it("waits for the source to pack the folder before saying work comes", () => {
    expect(sub([folder("/code/web", true, "pending")])).toBe("Setting up web");
    expect(sub([folder("/code/web", true, "ready")])).toBe(
      "Setting up web and bringing your unpushed work",
    );
    expect(sub([folder("/code/web", false, "packed")])).toBe("Setting up web");
  });

  it("shows once a folder that is not skipped or failed brings work", () => {
    expect(
      sub([
        folder("/code/web", false, "pending"),
        folder("/code/api", true, "packed"),
      ]),
    ).toBe("Setting up web and api and bringing your unpushed work");
    expect(
      sub([
        folder("/code/web", true, "skipped"),
        folder("/code/api", false, "pending"),
      ]),
    ).toBe("Setting up api");
    expect(sub([folder("/code/web", true, "failed")])).toBe("Setting up web");
  });
});

describe("a team's task moving to one of its members", () => {
  const expiresAt = Date.UTC(2031, 2, 14, 9, 30);
  const request = baseMove({
    from: { kind: "team", environmentId: "env-north" },
    to: { kind: "personal", userId: "user-dana" },
    targetHostId: null,
    state: "requested",
    requestedByUserId: "user-lee",
    expiresAt,
  });

  it("tells the member asked to open it, lets a source Admin cancel it, and lets others only read it", () => {
    const named = {
      ...SURROUNDINGS,
      names: new Map([...SURROUNDINGS.names, ["user-dana", "Dana Whitfield"]]),
    };
    expect(taskMoveRequestLine(request, named)).toEqual({
      line: `Waiting for Dana Whitfield to accept. Expires ${formatSettingsDate(expiresAt, true)}.`,
      action: "cancel",
      teamName: "Northwind",
    });
    // No display name: never an email or an id.
    expect(taskMoveRequestLine(request, SURROUNDINGS)?.line).toMatch(
      /^Waiting for them to accept\./,
    );
    expect(
      taskMoveRequestLine(request, {
        ...SURROUNDINGS,
        viewer: { userId: "user-lee", adminOfEnvironmentIds: new Set() },
      })?.action,
    ).toBeNull();
    expect(
      taskMoveRequestLine(request, {
        ...SURROUNDINGS,
        viewer: { userId: "user-dana", adminOfEnvironmentIds: new Set() },
      }),
    ).toEqual({
      line: "Northwind asks you to take over this task",
      action: "open",
      teamName: "Northwind",
    });
    expect(
      taskMoveRequestLine({ ...request, state: "preparing" }, SURROUNDINGS),
    ).toBeNull();
  });

  it("lets the member who accepted cancel before the owner changes, and tells them they own it after", () => {
    const dana = {
      ...SURROUNDINGS,
      toName: "Personal",
      viewer: { userId: "user-dana", adminOfEnvironmentIds: new Set<string>() },
    };
    expect(
      buildTaskMoveMovingModel({ ...request, state: "preparing" }, dana)
        .canCancel,
    ).toBe(true);
    expect(
      buildTaskMoveFinalModel(
        { ...request, state: "done", targetHostId: "host-box" },
        dana,
      ).before,
    ).toBe("You own this task and pay for it from now on. Its computer is ");
  });
});
