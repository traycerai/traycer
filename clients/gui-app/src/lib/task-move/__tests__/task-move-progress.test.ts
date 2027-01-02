import { describe, expect, it } from "vitest";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { baseMove, surroundingsOf } from "./task-move-fixtures";
import {
  buildTaskMoveMovingModel,
  taskMoveEndedLine,
  taskMoveFreezes,
  taskMoveHiddenLine,
  taskMoveRequestLine,
  taskMoveSlowLines,
} from "../task-move-progress";

const savedAppearance: ChatAppearance = {
  mark: { kind: "mascot", shape: "fox" },
  color: "coral",
};

const defaultSurroundings = surroundingsOf({
  toName: "Acme Platform",
  agentTitles: new Map([
    ["active", "Refactor retry loop"],
    ["ready", "Write incident summary"],
    ["offline-chat", "Repair checkout job"],
  ]),
  agentAppearances: new Map([["active", savedAppearance]]),
  agentHosts: new Map([
    ["active", "host-laptop"],
    ["ready", "host-laptop"],
    ["offline-chat", "host-offline"],
  ]),
  busyChatIds: new Set(["active"]),
  stoppableChatIds: new Set(["active"]),
  hostLabels: new Map([
    ["host-offline", "Home Linux"],
    ["host-laptop", "Work MacBook Pro"],
  ]),
  names: new Map([
    ["user-dana", "Dana Lee"],
    ["user-me", "Mira Patel"],
    ["env-acme", "Acme Platform"],
  ]),
});

type ChatState = TaskMove["chats"][number]["state"];
const chat = (chatId: string, state: ChatState) => ({
  chatId,
  state,
  sourceHostId: "host-laptop",
});
const savedChat = (chatId: string, state: ChatState) => ({
  ...chat(chatId, state),
  sourceHostId: null,
});

const chatStates: ReadonlyArray<ChatState> = [
  "pending",
  "published",
  "copying",
  "copied",
  "rekeyed",
  "unknown",
];
const stateMixes = chatStates.flatMap((state) =>
  chatStates.map((other) => [state, other] as const),
);
const moveStates: ReadonlyArray<readonly [TaskMove["state"], string]> = [
  ["requested", "unknown"],
  ["preparing", "handover"],
  ["committed", "handover"],
  ["rolling_back", "undo"],
  ["done", "unknown"],
  ["cancelled", "unknown"],
  ["unknown", "unknown"],
];

function expectedStep(first: ChatState, second: ChatState): string {
  if (first === "unknown" || second === "unknown") return "unknown";
  if (first === "pending" || second === "pending") return "save";
  if (first === "published" || first === "copying") return "copy";
  if (second === "published" || second === "copying") return "copy";
  return "handover";
}

describe("task move progress", () => {
  it.each(moveStates)(
    "selects the earliest step for every two-chat state mix in %s",
    (state, fallback) => {
      for (const [first, second] of stateMixes) {
        const model = buildTaskMoveMovingModel(
          baseMove({ state, chats: [chat("a", first), chat("b", second)] }),
          defaultSurroundings,
        );
        expect(model.step, `${first} + ${second}`).toBe(
          state === "preparing" || state === "committed"
            ? expectedStep(first, second)
            : fallback,
        );
      }
    },
  );
  it.each(moveStates)(
    "handles empty chat lists for move state %s",
    (state, expected) => {
      const move = baseMove({ state, chats: [] });
      const model = buildTaskMoveMovingModel(move, defaultSurroundings);
      expect(model.step).toBe(expected);
    },
  );

  it("keeps saved copies marked and outside the saved count", () => {
    const mixed = buildTaskMoveMovingModel(
      baseMove({
        chats: [
          chat("active", "pending"),
          savedChat("saved", "copied"),
          chat("ready", "copied"),
        ],
      }),
      defaultSurroundings,
    );
    expect(mixed.rows.map((row) => [row.status, row.savedCopy])).toEqual([
      ["Still answering", false],
      ["Saved copy", true],
      ["Copied", false],
    ]);
    expect([mixed.saved, mixed.total]).toEqual([1, 2]);
    expect(mixed.rows[0]?.appearance).toEqual(savedAppearance);

    const onlySavedCopy = buildTaskMoveMovingModel(
      baseMove({ chats: [savedChat("saved", "published")] }),
      defaultSurroundings,
    );
    expect(
      onlySavedCopy.rows.map((row) => [row.status, row.savedCopy]),
    ).toEqual([["Saved copy", true]]);
    expect([
      onlySavedCopy.saved,
      onlySavedCopy.total,
      onlySavedCopy.step,
    ]).toEqual([0, 0, "copy"]);
  });

  it.each([
    {
      status: "Saving…",
      offline: false,
      busy: false,
      allowed: false,
      canStop: false,
    },
    {
      status: "Still answering",
      offline: false,
      busy: true,
      allowed: false,
      canStop: false,
    },
    {
      status: "Still answering",
      offline: false,
      busy: true,
      allowed: true,
      canStop: true,
    },
    {
      status: "Waiting for Work MacBook Pro",
      offline: true,
      busy: true,
      allowed: true,
      canStop: false,
    },
  ])(
    "pending chat shows $status with stop permission $allowed",
    ({ status, busy, allowed, canStop, offline }) => {
      const model = buildTaskMoveMovingModel(
        baseMove({ chats: [chat("active", "pending")] }),
        surroundingsOf({
          ...defaultSurroundings,
          busyChatIds: new Set(busy ? ["active"] : []),
          stoppableChatIds: new Set(allowed ? ["active"] : []),
          offlineHostIds: new Set(offline ? ["host-laptop"] : []),
        }),
      );
      expect(model.rows[0]?.status).toBe(status);
      expect(model.rows[0]?.canStop).toBe(canStop);
    },
  );

  it("names an offline source only while its chat is pending", () => {
    const surroundings = surroundingsOf({
      ...defaultSurroundings,
      offlineHostIds: new Set(["host-offline"]),
    });
    const pending = buildTaskMoveMovingModel(
      baseMove({
        chats: [
          { ...chat("offline-chat", "pending"), sourceHostId: "host-offline" },
        ],
      }),
      surroundings,
    );
    expect(pending.offline).toBe("Home Linux");
    expect(pending.headline).toBe("Home Linux went offline");
    expect(pending.description).toBe(
      "Turn it on to go on, or cancel the move.",
    );
    const pendingWithoutCancel = buildTaskMoveMovingModel(
      baseMove({
        from: { kind: "team", environmentId: "env-acme" },
        chats: [
          { ...chat("offline-chat", "pending"), sourceHostId: "host-offline" },
        ],
      }),
      surroundings,
    );
    expect(pendingWithoutCancel.canCancel).toBe(false);
    expect(pendingWithoutCancel.description).toBe(
      "The move goes on when it’s back.",
    );
    const copied = buildTaskMoveMovingModel(
      baseMove({
        chats: [
          { ...chat("offline-chat", "copied"), sourceHostId: "host-offline" },
        ],
      }),
      surroundings,
    );
    expect(copied.offline).toBeNull();
  });

  it("uses the same current step and offline detail in the hidden line", () => {
    const model = buildTaskMoveMovingModel(
      baseMove({
        chats: [
          { ...chat("offline-chat", "pending"), sourceHostId: "host-offline" },
        ],
      }),
      surroundingsOf({
        ...defaultSurroundings,
        offlineHostIds: new Set(["host-offline"]),
      }),
    );
    expect(taskMoveHiddenLine(model)).toBe(
      "Moving to Acme Platform: saving the latest work · Home Linux went offline",
    );
  });

  it("omits long saving lines for offline and answering chats", () => {
    const move = baseMove({
      chats: [
        chat("active", "pending"),
        { ...chat("offline-chat", "pending"), sourceHostId: "host-offline" },
        chat("ready", "pending"),
      ],
    });
    expect(
      taskMoveSlowLines(
        move,
        surroundingsOf({
          ...defaultSurroundings,
          offlineHostIds: new Set(["host-offline"]),
        }),
        {
          waitingChatIds: new Set(["active", "offline-chat", "ready"]),
          undoingLong: false,
          finishingLong: false,
        },
      ),
    ).toEqual([
      "Still saving “Write incident summary” from Work MacBook Pro. If that computer is off or offline, turn it on, or cancel.",
    ]);
  });

  it("lets the owner cancel through preparing, while observers and committed moves cannot", () => {
    const chats = [chat("ready", "copied")];
    const preparing = buildTaskMoveMovingModel(
      baseMove({ state: "preparing", chats }),
      defaultSurroundings,
    );
    const committed = buildTaskMoveMovingModel(
      baseMove({ state: "committed", chats }),
      defaultSurroundings,
    );
    const observer = buildTaskMoveMovingModel(
      baseMove({
        state: "preparing",
        chats,
        from: { kind: "personal", userId: "user-dana" },
      }),
      defaultSurroundings,
    );
    expect(preparing.canCancel).toBe(true);
    expect(committed.canCancel).toBe(false);
    expect(committed.description).toBe("It can’t be cancelled any more.");
    expect(observer.step).toBe("handover");
    expect(observer.note).toContain("Dana Lee is moving this task");
    expect(observer.canCancel).toBe(false);
  });

  it("lets the starter of a team-to-team move cancel even without a requester id", () => {
    const move = baseMove({
      from: { kind: "team", environmentId: "env-source" },
      to: { kind: "team", environmentId: "env-acme" },
      requestedByUserId: null,
    });
    expect(
      buildTaskMoveMovingModel(move, {
        ...defaultSurroundings,
        startedHere: true,
      }).canCancel,
    ).toBe(true);
    expect(
      buildTaskMoveMovingModel(move, {
        ...defaultSurroundings,
        startedHere: false,
      }).canCancel,
    ).toBe(false);
  });

  it("lets an accepted recipient, source admin, and original starter cancel", () => {
    const move = baseMove({
      from: { kind: "team", environmentId: "env-acme" },
      to: { kind: "personal", userId: "user-dana" },
      requestedByUserId: "user-me",
      chats: [chat("ready", "copied")],
    });
    const recipient = buildTaskMoveMovingModel(move, {
      ...defaultSurroundings,
      viewer: { userId: "user-dana", adminOfEnvironmentIds: new Set() },
    });
    const admin = buildTaskMoveMovingModel(
      { ...move, requestedByUserId: null },
      {
        ...defaultSurroundings,
        viewer: {
          userId: "user-lee",
          adminOfEnvironmentIds: new Set(["env-acme"]),
        },
      },
    );
    const starter = buildTaskMoveMovingModel(move, defaultSurroundings);
    expect(recipient.canCancel).toBe(true);
    expect(admin.canCancel).toBe(true);
    expect(starter.canCancel).toBe(true);
    expect(starter.description).toBe("You can still cancel.");
  });

  it("freezes only active moves without an end reason", () => {
    expect(taskMoveFreezes(baseMove({ state: "preparing" }))).toBe(true);
    expect(
      taskMoveFreezes(baseMove({ state: "done", endReason: "moved" })),
    ).toBe(false);
    expect(taskMoveFreezes(null)).toBe(false);
    expect(taskMoveFreezes(baseMove({ state: "rolling_back" }))).toBe(true);
  });

  it("shows the recipient request line with the sender's display name", () => {
    const line = taskMoveRequestLine(
      baseMove({
        from: { kind: "team", environmentId: "env-acme" },
        to: { kind: "personal", userId: "user-me" },
        targetHostId: null,
        state: "requested",
        requestedByUserId: "user-dana",
        expiresAt: null,
      }),
      defaultSurroundings,
      Date.now(),
    );
    expect(line).toEqual(
      expect.objectContaining({
        line: "Dana Lee asked you to take over this task from Acme Platform",
        action: "open",
      }),
    );
  });

  it("uses concise terminal notices", () => {
    expect(
      taskMoveEndedLine(baseMove({ endReason: "cancelled" }), "Acme"),
    ).toBe("Move cancelled. Everything is back as it was.");
  });
});
