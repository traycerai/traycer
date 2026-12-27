import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import { censusOf } from "@/lib/bots-in-tasks/classify-task-chat";
import { afterEach, describe, expect, it } from "vitest";
import { act } from "@testing-library/react";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  SESSION_HOST_ID,
  warmSendToTask,
} from "@/components/task-bots/__tests__/send-to-task";
import {
  botBehindChat,
  preferredRecipient,
  taskRecipients,
  type Recipient,
} from "@/components/task-bots/recipients";
import {
  summarizeTaskBots,
  taskChatRowOf,
} from "@/components/task-bots/task-panel/task-bots-model";
import { newestStartedFirst } from "@/components/task-bots/task-panel/task-thread-state";
import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
import {
  recordHostOlderThanDataRefusal,
  resetHostOlderThanDataRefusalsForTests,
} from "@/lib/chats/host-older-than-data-refusals";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

afterEach(() => {
  coolAllEpics();
  resetHostOlderThanDataRefusalsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

const HERE = SESSION_HOST_ID;
const ELSEWHERE = "host-b";
const EPIC_ID = "recipients-epic";

function bot(id: string, overrides: Partial<ChatProjection>): ChatProjection {
  return chatProjection(id, { chatKind: "bot", title: id, ...overrides });
}

function thread(
  id: string,
  botId: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return chatProjection(id, {
    chatKind: "thread",
    threadOf: botId,
    title: id,
    ...overrides,
  });
}

function worker(
  id: string,
  parentId: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return chatProjection(id, {
    chatKind: "agent",
    parentId,
    title: id,
    ...overrides,
  });
}

/** A task the way its open session holds it: through its real store. */
function openTask(chats: ReadonlyArray<ChatProjection>): OpenEpicStoreHandle {
  return warmSendToTask(EPIC_ID, chats);
}

function recipientsOf(
  chats: ReadonlyArray<ChatProjection>,
  sourceHostId: string | null,
): ReadonlyArray<Recipient> {
  return taskRecipients(openTask(chats).store.getState(), HERE, sourceHostId);
}

function ids(recipients: ReadonlyArray<Recipient>): string[] {
  return recipients.map((recipient) => recipient.chatId);
}

describe("taskRecipients", () => {
  it("keeps the full task census stable across a Send to projection", () => {
    const task = openTask([
      bot("stated", { hostId: HERE }),
      chatProjection("team-orphan", {
        hostId: HERE,
        userId: "env_team",
        parentId: "missing-parent",
      }),
    ]);
    task.store.setState((state) => ({
      ordinaryTeamCensusHostId: HERE,
      chatRecords: state.chats,
      chatRecordListAuthoritative: true,
      hostTransportStatus: "open",
      snapshotLoaded: true,
      accessLost: false,
      permissionRole: "editor",
      chatMigration: {
        ...state.chatMigration,
        result: {
          runId: 0,
          quiet: false,
          outcome: "done",
          reason: null,
          kindlessAreUpdating: false,
          chatCreateReadiness: "ready",
          uncheckedChatIds: [],
          setAsideChatIds: [],
          counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
        },
      },
    }));
    const full = task.store.getState();
    const { epicId, chats, chatMigration } = full;
    const before = taskChatCensus(full);
    expect(before.ordinaryTeamChatIds).toEqual(new Set(["team-orphan"]));
    expect(
      ids(taskRecipients({ epicId, chats, chatMigration }, HERE, null)),
    ).toEqual(["stated"]);
    expect(taskChatCensus(full)).toBe(before);
  });

  it("lists bots in the order they were added, each followed by its threads, the newest started first", () => {
    // Started order, last-written order and id order all differ, so only the
    // started order puts these threads where the task panel does.
    const recipients = recipientsOf(
      [
        bot("bot-second", { createdAt: 20 }),
        thread("second-a", "bot-second", { createdAt: 3, updatedAt: 80 }),
        bot("bot-first", { createdAt: 10 }),
        thread("first-a", "bot-first", { createdAt: 30, updatedAt: 5 }),
        thread("first-b", "bot-first", { createdAt: 90, updatedAt: 1 }),
        thread("first-c", "bot-first", { createdAt: 60, updatedAt: 99 }),
        thread("second-b", "bot-second", { createdAt: 9, updatedAt: 10 }),
      ],
      null,
    );

    expect(recipients.map(({ chatId, kind }) => [chatId, kind])).toEqual([
      ["bot-first", "bot"],
      ["first-b", "thread"],
      ["first-c", "thread"],
      ["first-a", "thread"],
      ["bot-second", "bot"],
      ["second-b", "thread"],
      ["second-a", "thread"],
    ]);
  });

  it("keeps a thread below one started after it when it is written in later", () => {
    expect(
      ids(
        recipientsOf(
          [
            bot("bot-a", {}),
            thread("started-earlier-written-later", "bot-a", {
              createdAt: 10,
              updatedAt: 900,
            }),
            thread("started-later-written-earlier", "bot-a", {
              createdAt: 20,
              updatedAt: 50,
            }),
          ],
          null,
        ),
      ),
    ).toEqual([
      "bot-a",
      "started-later-written-earlier",
      "started-earlier-written-later",
    ]);
  });

  it("breaks an equal start on the chat id", () => {
    expect(
      ids(
        recipientsOf(
          [
            bot("bot-a", {}),
            thread("tie-b", "bot-a", { createdAt: 5, updatedAt: 1 }),
            thread("tie-a", "bot-a", { createdAt: 5, updatedAt: 2 }),
          ],
          null,
        ),
      ),
    ).toEqual(["bot-a", "tie-a", "tie-b"]);
  });

  it("lists a bot's threads in the order the task panel does", () => {
    const chats = [
      bot("bot-a", {}),
      thread("thread-1", "bot-a", { createdAt: 40, updatedAt: 5 }),
      thread("thread-2", "bot-a", { createdAt: 10, updatedAt: 90 }),
      thread("thread-3", "bot-a", { createdAt: 40, updatedAt: 60 }),
      thread("thread-4", "bot-a", { createdAt: 25, updatedAt: 30 }),
    ];

    const panelThreads = summarizeTaskBots({
      chats: chats.map((chat) => taskChatRowOf(chat, {})),
      census: censusOf({
        chatIds: chats.map((chat) => chat.id),
        uncheckedChatIds: [],
      }),
      activity: EMPTY_EPIC_AGENT_ACTIVITY,
      needsYou: new Map(),
      failures: new Map(),
    }).flatMap((summary) => newestStartedFirst(summary.threads));

    expect(
      recipientsOf(chats, null)
        .filter((recipient) => recipient.kind === "thread")
        .map((recipient) => recipient.chatId),
    ).toEqual(panelThreads.map((entry) => entry.chat.id));
  });

  it("names a bot and a thread as the task panel does", () => {
    const recipients = recipientsOf(
      [
        bot("bot-named", { title: "Release helper" }),
        bot("bot-untitled", { title: "", createdAt: 5 }),
        thread("thread-named", "bot-named", {
          title: "Changelog",
          createdAt: 9,
        }),
        thread("thread-branched", "bot-named", {
          title: "",
          anchorMessageId: "message-1",
          createdAt: 1,
        }),
      ],
      null,
    );

    expect(recipients.map((entry) => entry.title)).toEqual([
      "Release helper",
      "Changelog",
      "New thread",
      "New bot",
    ]);
  });

  it("lists a live thread with an empty title, and leaves out workers, archived chats, an artifact's chat and the threads of an archived bot", () => {
    const state = openTask([
      bot("bot-live", { createdAt: 1 }),
      bot("bot-archived", { createdAt: 2, archivedAt: 100 }),
      thread("thread-written", "bot-live", { updatedAt: 9 }),
      thread("thread-empty", "bot-live", { title: "", updatedAt: 8 }),
      thread("thread-archived", "bot-live", { archivedAt: 100 }),
      thread("thread-of-archived-bot", "bot-archived", {}),
      worker("worker-of-bot", "bot-live", {}),
      worker("worker-of-thread", "thread-written", {}),
      chatProjection("artifact-chat", {
        parentId: "artifact-1",
        parentKind: "artifact",
      }),
    ]).store.getState();

    expect(ids(taskRecipients(state, HERE, null))).toEqual([
      "bot-live",
      "thread-empty",
      "thread-written",
    ]);
  });

  describe("with a source on one computer", () => {
    it("marks a bot on another computer as unable to receive and lists none of its threads", () => {
      const recipients = recipientsOf(
        [
          bot("bot-here", { hostId: HERE, createdAt: 1 }),
          bot("bot-away", { hostId: ELSEWHERE, createdAt: 2 }),
          thread("thread-of-here", "bot-here", { hostId: HERE }),
          thread("thread-of-away", "bot-away", { hostId: ELSEWHERE }),
        ],
        HERE,
      );

      expect(
        recipients.map(({ chatId, canReceive }) => [chatId, canReceive]),
      ).toEqual([
        ["bot-here", true],
        ["thread-of-here", true],
        ["bot-away", false],
      ]);
    });

    it("leaves out a thread on another computer under a bot that can receive", () => {
      expect(
        ids(
          recipientsOf(
            [
              bot("bot-here", { hostId: HERE }),
              thread("thread-here", "bot-here", {
                hostId: HERE,
                updatedAt: 1,
              }),
              thread("thread-away", "bot-here", {
                hostId: ELSEWHERE,
                updatedAt: 2,
              }),
            ],
            HERE,
          ),
        ),
      ).toEqual(["bot-here", "thread-here"]);
    });

    it("lets a chat with no computer recorded receive, as it adopts the tab's when opened", () => {
      expect(
        recipientsOf(
          [
            bot("bot-unplaced", { hostId: null }),
            thread("thread-unplaced", "bot-unplaced", { hostId: null }),
          ],
          HERE,
        ).map(({ chatId, canReceive }) => [chatId, canReceive]),
      ).toEqual([
        ["bot-unplaced", true],
        ["thread-unplaced", true],
      ]);
    });
  });

  it("lets every chat receive when the source lives on no computer in particular", () => {
    expect(
      recipientsOf(
        [
          bot("bot-here", { hostId: HERE, createdAt: 1 }),
          bot("bot-away", { hostId: ELSEWHERE, createdAt: 2 }),
          thread("thread-away", "bot-away", { hostId: ELSEWHERE }),
        ],
        null,
      ).map(({ chatId, canReceive }) => [chatId, canReceive]),
    ).toEqual([
      ["bot-here", true],
      ["bot-away", true],
      ["thread-away", true],
    ]);
  });

  describe("whose message box it is", () => {
    it("leaves out a teammate's bot, and its threads with it", () => {
      expect(
        ids(
          recipientsOf(
            [
              bot("bot-mine", { createdAt: 1 }),
              thread("thread-of-mine", "bot-mine", { updatedAt: 1 }),
              bot("bot-teammates", { createdAt: 2, ownedByViewer: false }),
              thread("thread-of-teammates", "bot-teammates", {
                updatedAt: 2,
              }),
            ],
            null,
          ),
        ),
      ).toEqual(["bot-mine", "thread-of-mine"]);
    });

    it("leaves out a teammate's thread under the person's own bot", () => {
      expect(
        ids(
          recipientsOf(
            [
              bot("bot-mine", {}),
              thread("thread-mine", "bot-mine", { updatedAt: 1 }),
              thread("thread-teammates", "bot-mine", {
                updatedAt: 2,
                ownedByViewer: false,
              }),
            ],
            null,
          ),
        ),
      ).toEqual(["bot-mine", "thread-mine"]);
    });

    it("leaves out a bot that opens as a read-only published copy, and its threads", () => {
      recordHostOlderThanDataRefusal({
        hostId: "host-too-old",
        epicId: EPIC_ID,
        hostVersion: null,
        now: 1,
      });

      expect(
        ids(
          recipientsOf(
            [
              bot("bot-mine", { createdAt: 1 }),
              bot("bot-published", {
                createdAt: 2,
                hostId: "host-too-old",
                userId: "owner-1",
              }),
              thread("thread-of-published", "bot-published", {
                hostId: "host-too-old",
                userId: "owner-1",
              }),
            ],
            null,
          ),
        ),
      ).toEqual(["bot-mine"]);
    });

    it("leaves out a bot whose computer refuses the task, also with its live tab open", () => {
      const task = openTask([
        bot("bot-mine", { createdAt: 1 }),
        bot("bot-refused", {
          createdAt: 2,
          hostId: "host-too-old",
          userId: "owner-1",
        }),
      ]);
      const canvas = useEpicCanvasStore.getState();
      const tabId = canvas.openEpicTab(EPIC_ID, "Task");
      canvas.openBotsPaneTileInTab(tabId, {
        id: "bot-refused",
        instanceId: "live-tab",
        type: "chat",
        name: "bot-refused",
        hostId: "host-too-old",
        ownerUserId: "owner-1",
      });
      const listed = (): string[] =>
        ids(taskRecipients(task.store.getState(), HERE, null));
      expect(listed()).toEqual(["bot-mine", "bot-refused"]);

      recordHostOlderThanDataRefusal({
        hostId: "host-too-old",
        epicId: EPIC_ID,
        hostVersion: null,
        now: 1,
      });

      expect(listed()).toEqual(["bot-mine"]);
    });

    it("leaves out a bot whose address another owner's tab holds, until that tab is closed", () => {
      const task = openTask([
        bot("bot-mine", { createdAt: 1 }),
        bot("bot-shared", { createdAt: 2, userId: "owner-1" }),
        thread("thread-of-shared", "bot-shared", { userId: "owner-1" }),
      ]);
      const canvas = useEpicCanvasStore.getState();
      const tabId = canvas.openEpicTab(EPIC_ID, "Task");
      canvas.openBotsPaneTileInTab(tabId, {
        id: "bot-shared",
        instanceId: "their-tab",
        type: "chat",
        name: "Another owner's",
        hostId: HERE,
        ownerUserId: "someone-else",
      });
      const listed = (): string[] =>
        ids(taskRecipients(task.store.getState(), HERE, null));

      expect(listed()).toEqual(["bot-mine"]);

      const pane = collectPanes(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.root ?? null,
      ).find((candidate) => candidate.tabInstanceIds.includes("their-tab"));
      if (pane === undefined) throw new Error("the other owner's tab is shut");
      canvas.closeCanvasTab(tabId, pane.id, "their-tab");

      expect(listed()).toEqual(["bot-mine", "bot-shared", "thread-of-shared"]);
    });

    it("leaves out a bot its computer could not check, and its threads", () => {
      const task = openTask([
        chatProjection("bot-unchecked", {
          title: "bot-unchecked",
          userId: "owner-1",
          hostId: HERE,
          createdAt: 1,
        }),
        thread("thread-of-unchecked", "bot-unchecked", {
          userId: "owner-1",
          hostId: HERE,
        }),
        bot("bot-mine", { createdAt: 2 }),
      ]);
      act(() => {
        task.store.setState((state) => ({
          chatMigration: {
            ...state.chatMigration,
            result: {
              runId: 1,
              quiet: false,
              outcome: "done",
              reason: null,
              kindlessAreUpdating: false,
              chatCreateReadiness: "ready",
              uncheckedChatIds: [
                {
                  chatId: "bot-unchecked",
                  ownerUserId: "owner-1",
                  reason: "no-evidence",
                },
              ],
              setAsideChatIds: [],
              counts: { labelled: 0, unchecked: 1, setAside: 0, waiting: 0 },
            },
          },
        }));
      });

      expect(ids(taskRecipients(task.store.getState(), HERE, null))).toEqual([
        "bot-mine",
      ]);
    });

    it("lists nothing while no computer serves the task's session", () => {
      const state = openTask([bot("bot-mine", {})]).store.getState();

      expect(taskRecipients(state, null, null)).toEqual([]);
    });
  });
});

describe("taskRecipients and threads nobody has written in", () => {
  it("lists a thread whose host says it was written in, or says nothing, and leaves out one nobody has written in", () => {
    const recipients = recipientsOf(
      [
        bot("bot-a", { createdAt: 1 }),
        thread("never", "bot-a", { createdAt: 5, firstMessageAt: null }),
        thread("numbered", "bot-a", { createdAt: 4, firstMessageAt: 9 }),
        thread("older-host", "bot-a", { createdAt: 3 }),
      ],
      null,
    );

    expect(ids(recipients)).toEqual(["bot-a", "numbered", "older-host"]);
  });
});

describe("botBehindChat", () => {
  const chats = [
    bot("bot-a", {}),
    thread("thread-written", "bot-a", { title: "Written" }),
    thread("thread-empty", "bot-a", { title: "" }),
    worker("worker-of-bot", "bot-a", {}),
    worker("worker-of-written", "thread-written", {}),
    worker("worker-of-worker", "worker-of-written", {}),
    worker("worker-of-empty", "thread-empty", {}),
    thread("thread-never", "bot-a", { firstMessageAt: null }),
    thread("thread-numbered", "bot-a", { firstMessageAt: 5 }),
    worker("worker-of-never", "thread-never", {}),
    worker("worker-of-numbered", "thread-numbered", {}),
    chatProjection("loop-1", { parentId: "loop-2" }),
    chatProjection("loop-2", { parentId: "loop-1" }),
  ];

  it.each([
    ["a worker under a bot", "worker-of-bot", "bot-a"],
    [
      "a worker under a worker under a written thread",
      "worker-of-worker",
      "thread-written",
    ],
    [
      "a worker under a thread with an empty title",
      "worker-of-empty",
      "thread-empty",
    ],
    ["a thread", "thread-written", "bot-a"],
    ["a thread a number says was written in", "thread-numbered", "bot-a"],
    [
      "a worker under a thread a number says was written in",
      "worker-of-numbered",
      "thread-numbered",
    ],
    [
      "a worker under a thread nobody has written in, which has no panel row",
      "worker-of-never",
      "bot-a",
    ],
    ["a bot", "bot-a", null],
    ["a chat in a parent loop", "loop-1", null],
  ])("answers for %s", (_name, chatId, expected) => {
    expect(botBehindChat(openTask(chats).store.getState(), chatId)).toBe(
      expected,
    );
  });
});

describe("preferredRecipient", () => {
  function recipient(chatId: string, canReceive: boolean): Recipient {
    return {
      chatId,
      kind: "bot",
      title: chatId,
      appearance: null,
      canReceive,
    };
  }
  const recipients = [
    recipient("away", false),
    recipient("first", true),
    recipient("second", true),
  ];

  it("takes the first preferred id that is a recipient able to receive", () => {
    expect(
      preferredRecipient(recipients, [null, "unknown", "away", "second"])
        ?.chatId,
    ).toBe("second");
  });
});
