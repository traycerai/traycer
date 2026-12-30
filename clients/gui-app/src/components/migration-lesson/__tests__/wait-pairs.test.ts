import { describe, expect, it } from "vitest";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { ChatDuringMigration } from "@traycer/protocol/host/epic/chats-during-migration";
import {
  rolesAreKnown,
  waitChats,
  waitPairs,
} from "@/components/migration-lesson/wait-pairs";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";

function row(input: {
  readonly chatId: string;
  readonly createdAt: number;
  readonly parentChatId: string | null;
  readonly isArchived: boolean;
  readonly title: string | null;
}): CloudChatSummary {
  return {
    ...cloudRowOwnedBy({
      taskId: "task",
      chatId: input.chatId,
      ownerUserId: "viewer",
      isOwnedByViewer: true,
      ownerHostId: "host",
    }),
    createdAt: input.createdAt,
    parentChatId: input.parentChatId,
    isArchived: input.isArchived,
    title: input.title,
  };
}

function computer(input: {
  readonly chatId: string;
  readonly createdAt: number;
  readonly parentChatId: string | null;
  readonly archived?: boolean;
  readonly title?: string;
  readonly role: ChatDuringMigration["role"];
}): ChatDuringMigration {
  return {
    chatId: input.chatId,
    createdAt: input.createdAt,
    parentChatId: input.parentChatId,
    archived: input.archived ?? false,
    title: input.title ?? input.chatId,
    role: input.role,
    canChoose: false,
  };
}

describe("waitPairs", () => {
  it("puts a parent missing from the list at the top", () => {
    const pairs = waitPairs(
      waitChats(
        [
          row({
            chatId: "child",
            createdAt: 1,
            parentChatId: "missing",
            isArchived: false,
            title: "child",
          }),
        ],
        [],
        false,
      ),
    );
    expect(
      pairs.flatMap(({ before }) =>
        before.map(({ chat, depth }) => [chat.id, depth]),
      ),
    ).toEqual([["child", 0]]);
    expect(pairs.flatMap(({ now }) => now.map(({ top }) => top.id))).toEqual([
      "child",
    ]);
  });

  it("keeps chats with the same title distinct", () => {
    const pairs = waitPairs(
      waitChats(
        [
          row({
            chatId: "a",
            createdAt: 1,
            parentChatId: null,
            isArchived: false,
            title: "Same title",
          }),
          row({
            chatId: "b",
            createdAt: 2,
            parentChatId: null,
            isArchived: false,
            title: "Same title",
          }),
        ],
        [],
        false,
      ),
    );
    expect(pairs.map(({ before }) => before[0]?.chat.name)).toEqual([
      "Same title",
      "Same title",
    ]);
    expect(pairs.map(({ id }) => id)).toEqual(["a", "b"]);
  });

  it("uses the sidebar word when a chat has no title", () => {
    expect(
      waitPairs(
        waitChats(
          [
            row({
              chatId: "untitled",
              createdAt: 1,
              parentChatId: null,
              isArchived: false,
              title: null,
            }),
          ],
          [],
          false,
        ),
      )[0]?.before[0]?.chat.name,
    ).toBe("Untitled agent");
  });

  it("leaves archived chats out unless an active chat stands under them", () => {
    const pairs = waitPairs(
      waitChats(
        [
          row({
            chatId: "archived-alone",
            createdAt: 1,
            parentChatId: null,
            isArchived: true,
            title: "archived-alone",
          }),
          row({
            chatId: "archived-parent",
            createdAt: 2,
            parentChatId: null,
            isArchived: true,
            title: "archived-parent",
          }),
          row({
            chatId: "active-child",
            createdAt: 3,
            parentChatId: "archived-parent",
            isArchived: false,
            title: "active-child",
          }),
        ],
        [],
        false,
      ),
    );
    expect(
      pairs.flatMap(({ before }) => before.map(({ chat }) => chat.id)),
    ).toEqual(["archived-parent", "active-child"]);
    expect(
      pairs.flatMap(({ now }) => now.flatMap(({ top }) => top.id)),
    ).toEqual(["archived-parent", "active-child"]);
    expect(pairs[0]?.before[0]?.chat.isArchived).toBe(true);
  });

  it("cuts parent circles and orders rows by creation time", () => {
    const pairs = waitPairs(
      waitChats(
        [
          row({
            chatId: "later",
            createdAt: 30,
            parentChatId: "earlier",
            isArchived: false,
            title: "later",
          }),
          row({
            chatId: "earlier",
            createdAt: 10,
            parentChatId: "later",
            isArchived: false,
            title: "earlier",
          }),
          row({
            chatId: "middle",
            createdAt: 20,
            parentChatId: null,
            isArchived: false,
            title: "middle",
          }),
        ],
        [],
        false,
      ),
    );
    expect(pairs.map(({ id }) => id)).toEqual(["earlier", "middle", "later"]);
    expect(
      pairs.flatMap(({ before }) => before.map(({ chat }) => chat.id)),
    ).toEqual(["earlier", "middle", "later"]);
  });
});

describe("waitChats", () => {
  it("uses the computer's whole row when the server has the same chat", () => {
    const chats = waitChats(
      [
        row({
          chatId: "same",
          createdAt: 1,
          parentChatId: "old",
          isArchived: false,
          title: "Server name",
        }),
      ],
      [
        computer({
          chatId: "same",
          createdAt: 2,
          parentChatId: "new",
          title: "Computer name",
          role: { kind: "bot" },
        }),
      ],
      true,
    );
    expect(chats).toEqual([
      expect.objectContaining({
        id: "same",
        name: "Computer name",
        wasUnder: "new",
        kind: "bot",
      }),
    ]);
  });

  it("lets the computer's archive state win in either input order", () => {
    const serverArchived = row({
      chatId: "chat",
      createdAt: 1,
      parentChatId: null,
      isArchived: true,
      title: "Chat",
    });
    const serverActive = { ...serverArchived, isArchived: false };
    const computerArchived = computer({
      chatId: "chat",
      createdAt: 1,
      parentChatId: null,
      archived: true,
      role: { kind: "bot" },
    });
    const computerActive = { ...computerArchived, archived: false };
    expect(
      waitPairs(waitChats([serverActive], [computerArchived], true)),
    ).toEqual([]);
    expect(
      waitPairs(
        waitChats([serverArchived], [computerActive], true),
      )[0]?.before.map(({ chat }) => chat.id),
    ).toEqual(["chat"]);
  });

  it("keeps a worker under its server-only bot without a certain role", () => {
    const server = [
      row({
        chatId: "worker",
        createdAt: 2,
        parentChatId: "bot",
        isArchived: false,
        title: "Worker",
      }),
    ];
    const worker = computer({
      chatId: "worker",
      createdAt: 2,
      parentChatId: null,
      role: null,
    });
    const bot = row({
      chatId: "bot",
      createdAt: 1,
      parentChatId: null,
      isArchived: false,
      title: "Bot",
    });
    const pairs = waitPairs(waitChats([bot, ...server], [worker], true));
    expect(
      pairs.flatMap(({ before }) =>
        before.map(({ chat, depth }) => [chat.id, depth]),
      ),
    ).toEqual([
      ["bot", 0],
      ["worker", 1],
    ]);
    expect(
      pairs.flatMap(({ now }) => now.map(({ top }) => [top.id, top.kind])),
    ).toEqual([
      ["bot", "not-known"],
      ["worker", "not-known"],
    ]);
  });

  it("puts a bot with a null parent at the top despite the server parent", () => {
    const parent = row({
      chatId: "parent",
      createdAt: 1,
      parentChatId: null,
      isArchived: false,
      title: "Parent",
    });
    const child = row({
      chatId: "child",
      createdAt: 2,
      parentChatId: "parent",
      isArchived: false,
      title: "Child",
    });
    const chats = waitChats(
      [parent, child],
      [
        computer({
          chatId: "child",
          createdAt: 3,
          parentChatId: null,
          role: { kind: "bot" },
        }),
      ],
      true,
    );
    expect(chats.find(({ id }) => id === "child")?.wasUnder).toBeNull();
    expect(
      waitPairs(chats).flatMap(({ before }) =>
        before.map(({ chat, depth }) => [chat.id, depth]),
      ),
    ).toEqual([
      ["parent", 0],
      ["child", 0],
    ]);
  });

  it("keeps names and parents but removes roles from an old attempt", () => {
    const chats = waitChats(
      [],
      [
        computer({
          chatId: "bot",
          createdAt: 1,
          parentChatId: null,
          role: { kind: "bot" },
        }),
        computer({
          chatId: "worker",
          createdAt: 2,
          parentChatId: "bot",
          role: { kind: "agent" },
        }),
      ],
      false,
    );
    expect(
      chats.map(({ id, wasUnder, kind, isUnder }) => [
        id,
        wasUnder,
        kind,
        isUnder,
      ]),
    ).toEqual([
      ["bot", null, "not-known", null],
      ["worker", "bot", "not-known", null],
    ]);
    expect(rolesAreKnown(chats)).toBe(false);
  });

  it("places nested threads in their bot group in After", () => {
    const chats = waitChats(
      [],
      [
        computer({
          chatId: "bot",
          createdAt: 1,
          parentChatId: null,
          role: { kind: "bot" },
        }),
        computer({
          chatId: "thread",
          createdAt: 2,
          parentChatId: "bot",
          role: { kind: "thread", botChatId: "bot" },
        }),
        computer({
          chatId: "nested-thread",
          createdAt: 3,
          parentChatId: "thread",
          role: { kind: "thread", botChatId: "bot" },
        }),
      ],
      true,
    );
    const pairs = waitPairs(chats);
    expect(
      pairs.flatMap(({ before }) =>
        before.map(({ chat, depth }) => [chat.id, depth]),
      ),
    ).toEqual([
      ["bot", 0],
      ["thread", 1],
      ["nested-thread", 2],
    ]);
    expect(
      pairs.flatMap(({ now }) =>
        now.flatMap(({ top, threads, workers }) => [
          [
            top.id,
            ...threads.map(({ chat }) => chat.id),
            ...workers.map(({ chat }) => chat.id),
          ],
        ]),
      ),
    ).toEqual([["bot", "thread", "nested-thread"]]);
  });

  it("keeps a thread with an unknown parent at the top of both groups", () => {
    const chats = waitChats(
      [
        row({
          chatId: "thread",
          createdAt: 1,
          parentChatId: "outside-computer",
          isArchived: false,
          title: "Thread",
        }),
      ],
      [
        computer({
          chatId: "thread",
          createdAt: 1,
          parentChatId: null,
          role: null,
          title: "Thread",
        }),
      ],
      true,
    );
    const pairs = waitPairs(chats);
    expect(
      pairs.flatMap(({ before }) =>
        before.map(({ chat, depth }) => [chat.id, depth]),
      ),
    ).toEqual([["thread", 0]]);
    expect(pairs.flatMap(({ now }) => now.map(({ top }) => [top.id]))).toEqual([
      ["thread"],
    ]);
  });

  it("joins parents present only in the other list and keeps equal names distinct", () => {
    const chats = waitChats(
      [
        row({
          chatId: "server-parent",
          createdAt: 1,
          parentChatId: null,
          isArchived: false,
          title: "Same",
        }),
        row({
          chatId: "server-child",
          createdAt: 4,
          parentChatId: "computer-parent",
          isArchived: false,
          title: "Same",
        }),
      ],
      [
        computer({
          chatId: "computer-parent",
          createdAt: 2,
          parentChatId: null,
          role: { kind: "bot" },
        }),
        computer({
          chatId: "computer-child",
          createdAt: 3,
          parentChatId: "computer-parent",
          role: { kind: "agent" },
        }),
      ],
      true,
    );
    const pairs = waitPairs(chats);
    expect(
      pairs.flatMap(({ before }) =>
        before.map(({ chat, depth }) => [chat.id, depth]),
      ),
    ).toEqual([
      ["server-parent", 0],
      ["computer-parent", 0],
      ["computer-child", 1],
      ["server-child", 1],
    ]);
    expect(
      pairs.flatMap(({ before }) => before.map(({ chat }) => chat.name)),
    ).toContain("Same");
  });

  it("keeps an archived unknown chat grey and drops a moved-only pair", () => {
    const chats = waitChats(
      [
        row({
          chatId: "archived",
          createdAt: 1,
          parentChatId: null,
          isArchived: true,
          title: "Archived",
        }),
      ],
      [
        computer({
          chatId: "bot",
          createdAt: 2,
          parentChatId: null,
          role: { kind: "bot" },
        }),
        computer({
          chatId: "thread",
          createdAt: 3,
          parentChatId: "bot",
          role: { kind: "thread", botChatId: "bot" },
        }),
      ],
      true,
    );
    expect(rolesAreKnown(chats)).toBe(true);
    expect(
      waitPairs(chats).flatMap(({ before }) =>
        before.map(({ chat }) => chat.id),
      ),
    ).toEqual(["bot", "thread"]);
    expect(
      waitPairs(chats).flatMap(({ movedUnder }) =>
        movedUnder === null ? [] : [movedUnder],
      ),
    ).toEqual([]);
  });

  it("keeps an archived unknown chat in After when its child is another bot's thread", () => {
    const chats = waitChats(
      [
        row({
          chatId: "archived-parent",
          createdAt: 1,
          parentChatId: null,
          isArchived: true,
          title: "Archived parent",
        }),
      ],
      [
        computer({
          chatId: "archived-parent",
          createdAt: 1,
          parentChatId: null,
          role: null,
          archived: true,
          title: "Archived parent",
        }),
        computer({
          chatId: "other-bot",
          createdAt: 2,
          parentChatId: null,
          role: { kind: "bot" },
          title: "Other bot",
        }),
        computer({
          chatId: "thread",
          createdAt: 3,
          parentChatId: "archived-parent",
          role: { kind: "thread", botChatId: "other-bot" },
          title: "Moved thread",
        }),
      ],
      true,
    );
    const pair = waitPairs(chats).find(({ id }) => id === "archived-parent");
    expect(pair?.before.map(({ chat }) => chat.id)).toEqual([
      "archived-parent",
      "thread",
    ]);
    expect(
      pair?.now.map(({ top }) => [top.id, top.kind, top.isArchived]),
    ).toEqual([["archived-parent", "not-known", true]]);
    expect(pair?.movedUnder).toBeNull();
  });

  it("counts an archived unknown chat as known beside certain active chats", () => {
    const chats = waitChats(
      [
        row({
          chatId: "archived",
          createdAt: 1,
          parentChatId: null,
          isArchived: true,
          title: "Archived chat",
        }),
      ],
      [
        computer({
          chatId: "bot",
          createdAt: 2,
          parentChatId: null,
          role: { kind: "bot" },
        }),
        computer({
          chatId: "worker",
          createdAt: 3,
          parentChatId: "bot",
          role: { kind: "agent" },
        }),
      ],
      true,
    );
    expect(
      chats.map(({ id, kind, isArchived }) => [id, kind, isArchived]),
    ).toEqual([
      ["archived", "not-known", true],
      ["bot", "bot", false],
      ["worker", "worker", false],
    ]);
    expect(rolesAreKnown(chats)).toBe(true);
  });

  it("orders merged chats by creation time", () => {
    expect(
      waitChats(
        [
          row({
            chatId: "server",
            createdAt: 3,
            parentChatId: null,
            isArchived: false,
            title: "Server",
          }),
        ],
        [
          computer({
            chatId: "computer-later",
            createdAt: 4,
            parentChatId: null,
            role: null,
          }),
          computer({
            chatId: "computer-first",
            createdAt: 1,
            parentChatId: null,
            role: null,
          }),
        ],
        false,
      ).map(({ id }) => id),
    ).toEqual(["computer-first", "server", "computer-later"]);
  });
});
