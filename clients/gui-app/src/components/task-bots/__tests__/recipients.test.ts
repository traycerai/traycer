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
  recordHostOlderThanDataRefusal,
  resetHostOlderThanDataRefusalsForTests,
} from "@/lib/chats/host-older-than-data-refusals";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

afterEach(() => {
  coolAllEpics();
  resetHostOlderThanDataRefusalsForTests();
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
function openTask(
  chats: ReadonlyArray<ChatProjection>,
  artifactIds: ReadonlyArray<string>,
): OpenEpicStoreHandle {
  const task = warmSendToTask(EPIC_ID, chats);
  act(() => {
    task.store.setState({ artifacts: { allIds: artifactIds, byId: {} } });
  });
  return task;
}

function recipientsOf(
  chats: ReadonlyArray<ChatProjection>,
  sourceHostId: string | null,
): ReadonlyArray<Recipient> {
  return taskRecipients(
    openTask(chats, []).store.getState(),
    HERE,
    sourceHostId,
  );
}

function ids(recipients: ReadonlyArray<Recipient>): string[] {
  return recipients.map((recipient) => recipient.chatId);
}

describe("taskRecipients", () => {
  it("lists bots in the order they were added, each followed by its threads, newest first", () => {
    const recipients = recipientsOf(
      [
        bot("bot-second", { createdAt: 20 }),
        thread("second-old", "bot-second", { updatedAt: 5 }),
        bot("bot-first", { createdAt: 10 }),
        thread("first-old", "bot-first", { updatedAt: 30 }),
        thread("first-new", "bot-first", { updatedAt: 90 }),
        thread("second-new", "bot-second", { updatedAt: 50 }),
      ],
      null,
    );

    expect(recipients.map(({ chatId, kind }) => [chatId, kind])).toEqual([
      ["bot-first", "bot"],
      ["first-new", "thread"],
      ["first-old", "thread"],
      ["bot-second", "bot"],
      ["second-new", "thread"],
      ["second-old", "thread"],
    ]);
  });

  it("names a bot and a thread as the task panel does", () => {
    const recipients = recipientsOf(
      [
        bot("bot-named", { title: "Release helper" }),
        bot("bot-untitled", { title: "", createdAt: 5 }),
        thread("thread-named", "bot-named", {
          title: "Changelog",
          updatedAt: 9,
        }),
        thread("thread-branched", "bot-named", {
          title: "",
          anchorMessageId: "message-1",
          updatedAt: 1,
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

  it("leaves out workers, archived chats, threads nobody has written in, an artifact's chat and the threads of an archived bot", () => {
    const state = openTask(
      [
        bot("bot-live", { createdAt: 1 }),
        bot("bot-archived", { createdAt: 2, archivedAt: 100 }),
        thread("thread-written", "bot-live", { updatedAt: 9 }),
        thread("thread-archived", "bot-live", { archivedAt: 100 }),
        thread("thread-unwritten", "bot-live", { title: "" }),
        thread("thread-blank-anchor", "bot-live", {
          title: "",
          anchorMessageId: "",
        }),
        thread("thread-of-archived-bot", "bot-archived", {}),
        worker("worker-of-bot", "bot-live", {}),
        worker("worker-of-thread", "thread-written", {}),
        chatProjection("artifact-chat", { parentId: "artifact-1" }),
      ],
      ["artifact-1"],
    ).store.getState();

    expect(ids(taskRecipients(state, HERE, null))).toEqual([
      "bot-live",
      "thread-written",
    ]);
  });

  it("lists a thread that branched from a message although it has no title yet", () => {
    expect(
      ids(
        recipientsOf(
          [
            bot("bot-live", {}),
            thread("thread-branched", "bot-live", {
              title: "",
              anchorMessageId: "message-1",
            }),
          ],
          null,
        ),
      ),
    ).toEqual(["bot-live", "thread-branched"]);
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

    it("leaves out a bot its computer could not check, and its threads", () => {
      const task = openTask(
        [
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
        ],
        [],
      );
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
              exemptChatIds: [],
              uncheckedChatIds: [
                { chatId: "bot-unchecked", ownerUserId: "owner-1" },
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
      const state = openTask([bot("bot-mine", {})], []).store.getState();

      expect(taskRecipients(state, null, null)).toEqual([]);
    });
  });
});

describe("botBehindChat", () => {
  const chats = [
    bot("bot-a", {}),
    thread("thread-written", "bot-a", { title: "Written" }),
    thread("thread-unwritten", "bot-a", { title: "" }),
    worker("worker-of-bot", "bot-a", {}),
    worker("worker-of-written", "thread-written", {}),
    worker("worker-of-worker", "worker-of-written", {}),
    worker("worker-of-unwritten", "thread-unwritten", {}),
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
      "a worker under a thread nobody has written in",
      "worker-of-unwritten",
      "bot-a",
    ],
    ["a thread", "thread-written", "bot-a"],
    ["a bot", "bot-a", null],
    ["a chat in a parent loop", "loop-1", null],
  ])("answers for %s", (_name, chatId, expected) => {
    expect(botBehindChat(openTask(chats, []).store.getState(), chatId)).toBe(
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

  it("falls back to the first recipient able to receive", () => {
    expect(
      preferredRecipient(recipients, [null, "unknown", "away"])?.chatId,
    ).toBe("first");
  });

  it("answers nothing when no recipient can receive", () => {
    expect(preferredRecipient([recipient("away", false)], ["away"])).toBeNull();
    expect(preferredRecipient([], [])).toBeNull();
  });
});
