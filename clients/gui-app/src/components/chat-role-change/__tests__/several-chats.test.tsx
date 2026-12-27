import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  asBot,
  asWorkerOf,
  findSentence,
  openWorkers,
  openRoleChangeWindow,
  roleChangeChat,
} from "./role-change-rig";
import {
  answerChange,
  changedIds,
  openWorkersUnder,
  pickAndChoose,
  previewIds,
  previewSeveral,
  resultSeveral,
  rowIsPressed,
  waitForSpokenCount,
} from "./several-chats-support";

describe("changing several chats", () => {
  it("sends all three together and leaves a refused row with its reason", async () => {
    const source = roleChangeChat("source", { chatKind: "bot", createdAt: 1 });
    const firstWorker = roleChangeChat("first", {
      chatKind: "agent",
      parentChatId: "source",
      parentKind: "chat",
      createdAt: 2,
    });
    const secondWorker = roleChangeChat("second", {
      chatKind: "agent",
      parentChatId: "source",
      parentKind: "chat",
      createdAt: 3,
    });
    const thirdWorker = roleChangeChat("third", {
      chatKind: "agent",
      parentChatId: "source",
      parentKind: "chat",
      createdAt: 4,
    });
    const workers = [firstWorker, secondWorker, thirdWorker];
    const rig = await openRoleChangeWindow([source, ...workers]);
    openWorkersUnder("source");
    await pickAndChoose(["first", "second", "third"], "Bots of their own");

    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    expect(previewIds(rig)).toEqual([["first", "second", "third"]]);
    rig.host.respondNext(
      previewSeveral(rig.epicId, ["first", "second", "third"], [], []),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(changedIds(rig)).toEqual([["first", "second", "third"]]);

    rig.host.setListChats([
      source,
      asBot(firstWorker),
      asBot(secondWorker),
      thirdWorker,
    ]);
    rig.host.respondNext(
      resultSeveral(
        ["first", "second", "third"],
        [{ chatId: "third", reason: "busy" }],
      ),
    );

    await screen.findByText("Couldn't change: it is busy");
    expect(
      screen.getAllByRole("status").map((status) => status.textContent),
    ).toContain("2 chats changed");
    screen.getByRole("button", { name: "Try again: third" });
    const row = screen.getAllByRole("button", { name: "third" }).at(-1);
    expect(row?.getAttribute("aria-pressed")).toBe("true");
    expect(rig.chatRecord("first")?.chatKind).toBe("bot");
    expect(rig.chatRecord("second")?.chatKind).toBe("bot");
    expect(rig.chatRecord("third")?.chatKind).toBe("agent");

    rig.host.respondNext(previewSeveral(rig.epicId, ["third"], [], []));
    screen.getByRole("button", { name: "Try again: third" }).click();
    await waitFor(() => expect(rig.host.asked).toHaveLength(2));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    expect(previewIds(rig)).toEqual([["first", "second", "third"], ["third"]]);
    expect(changedIds(rig)).toEqual([["first", "second", "third"], ["third"]]);
    rig.host.setListChats([source, ...workers.map((worker) => asBot(worker))]);
    rig.host.respondNext(resultSeveral(["third"], []));
    await findSentence("third is a bot now");
  });

  it("asks again without a chat refused by the preview", async () => {
    const source = roleChangeChat("source", { chatKind: "bot", createdAt: 1 });
    const workers = [
      roleChangeChat("first", {
        chatKind: "agent",
        parentChatId: "source",
        parentKind: "chat",
        createdAt: 2,
      }),
      roleChangeChat("second", {
        chatKind: "agent",
        parentChatId: "source",
        parentKind: "chat",
        createdAt: 3,
      }),
      roleChangeChat("third", {
        chatKind: "agent",
        parentChatId: "source",
        parentKind: "chat",
        createdAt: 4,
      }),
    ];
    const rig = await openRoleChangeWindow([source, ...workers]);
    openWorkersUnder("source");
    await pickAndChoose(["first", "second", "third"], "Bots of their own");

    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewSeveral(
        rig.epicId,
        ["first", "second", "third"],
        [{ chatId: "third", reason: "busy" }],
        [],
      ),
    );
    await waitFor(() => expect(rig.host.asked).toHaveLength(2));
    expect(previewIds(rig)).toEqual([
      ["first", "second", "third"],
      ["first", "second"],
    ]);
    rig.host.respondNext(
      previewSeveral(rig.epicId, ["first", "second"], [], []),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(changedIds(rig)).toEqual([["first", "second"]]);
    rig.host.setListChats([
      source,
      asBot(workers[0]),
      asBot(workers[1]),
      workers[2],
    ]);
    rig.host.respondNext(resultSeveral(["first", "second"], []));

    await screen.findByText("Couldn't change: it is busy");
  });

  it("keeps a busy bot out while another bot waits for Make worker", async () => {
    const target = roleChangeChat("X", { chatKind: "bot", createdAt: 1 });
    const source = roleChangeChat("source", {
      chatKind: "bot",
      createdAt: 2,
    });
    const sourceThread = roleChangeChat("source-thread", {
      chatKind: "thread",
      parentChatId: "source",
      parentKind: "chat",
      threadOf: "source",
      createdAt: 3,
    });
    const refused = roleChangeChat("refused", {
      chatKind: "bot",
      createdAt: 4,
    });
    const refusedThread = roleChangeChat("refused-thread", {
      chatKind: "thread",
      parentChatId: "refused",
      parentKind: "chat",
      threadOf: "refused",
      createdAt: 5,
    });
    const rig = await openRoleChangeWindow([
      target,
      source,
      sourceThread,
      refused,
      refusedThread,
    ]);
    await pickAndChoose(["source", "refused"], "X");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewSeveral(
        rig.epicId,
        ["source", "refused"],
        [{ chatId: "refused", reason: "busy" }],
        [
          {
            chatId: "source",
            workers: 0,
            threadsToBots: 1,
            archivedThreadsToBots: 0,
            threadsMovedUp: 0,
          },
        ],
      ),
    );
    await waitFor(() => expect(rig.host.asked).toHaveLength(2));
    expect(previewIds(rig)).toEqual([["source", "refused"], ["source"]]);
    rig.host.respondNext(
      previewSeveral(
        rig.epicId,
        ["source"],
        [],
        [
          {
            chatId: "source",
            workers: 0,
            threadsToBots: 1,
            archivedThreadsToBots: 0,
            threadsMovedUp: 0,
          },
        ],
      ),
    );
    await screen.findByRole("heading", { name: "Make “source” a worker?" });
    rig.host.setListChats([
      target,
      source,
      sourceThread,
      refused,
      refusedThread,
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Make worker" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(changedIds(rig)).toEqual([["source"]]);
    rig.host.setListChats([
      target,
      asWorkerOf(source, "X"),
      asBot(sourceThread),
      refused,
      refusedThread,
    ]);
    rig.host.respondNext(resultSeveral(["source"], []));
    await findSentence("source works for X now");
    await screen.findByText("Couldn't change: it is busy");
    screen.getByRole("button", { name: "Try again: refused" });
    expect(previewIds(rig)).toEqual([["source", "refused"], ["source"]]);
    expect(changedIds(rig)).toEqual([["source"]]);
  });

  it("moves three workers to their own bots in one press", async () => {
    const workers = ["one", "two", "three"].map((id, index) =>
      roleChangeChat(id, {
        createdAt: index + 2,
        chatKind: "agent",
        parentChatId: "source",
        parentKind: "chat",
      }),
    );
    const source = roleChangeChat("source", { chatKind: "bot", createdAt: 1 });
    const rig = await openRoleChangeWindow([source, ...workers]);
    await openWorkers(3);
    await pickAndChoose(["one", "two", "three"], "Bots of their own");

    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewSeveral(rig.epicId, ["one", "two", "three"], [], []),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(changedIds(rig)).toEqual([["one", "two", "three"]]);
    await answerChange(
      rig,
      [source, ...workers.map(asBot)],
      resultSeveral(["one", "two", "three"], []),
    );

    await waitForSpokenCount("3 chats changed", 1);
  });

  it.each([
    { names: ["first", "second"] as const, refuses: false },
    { names: ["second", "first"] as const, refuses: false },
    { names: ["first", "second"] as const, refuses: true },
    { names: ["second", "first"] as const, refuses: true },
  ])(
    "keeps the nested worker in place for $names / refusal $refuses",
    async ({ names, refuses }) => {
      const x = roleChangeChat("X", { chatKind: "bot", createdAt: 1 });
      const source = roleChangeChat("source", {
        chatKind: "bot",
        createdAt: 2,
      });
      const firstWorker = roleChangeChat("first", {
        createdAt: 3,
        chatKind: "agent",
        parentChatId: "source",
        parentKind: "chat",
      });
      const secondWorker = roleChangeChat("second", {
        createdAt: 4,
        chatKind: "agent",
        parentChatId: "first",
        parentKind: "chat",
      });
      const rig = await openRoleChangeWindow([
        x,
        source,
        firstWorker,
        secondWorker,
      ]);
      await openWorkers(2);
      await pickAndChoose(names, "X");
      await waitFor(() => expect(rig.host.asked).toHaveLength(1));
      expect(previewIds(rig)).toEqual([["first"]]);
      rig.host.respondNext(
        previewSeveral(
          rig.epicId,
          ["first"],
          [],
          [
            {
              chatId: "first",
              workers: 1,
              threadsToBots: 0,
              archivedThreadsToBots: 0,
              threadsMovedUp: 0,
            },
          ],
        ),
      );
      await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
      expect(changedIds(rig)).toEqual([["first"]]);

      if (!refuses) {
        await answerChange(
          rig,
          [
            x,
            source,
            asWorkerOf(firstWorker, "X"),
            asWorkerOf(secondWorker, "first"),
          ],
          resultSeveral(["first"], []),
        );
        await waitForSpokenCount("2 chats changed", 1);
        expect(rig.chatRecord("second")?.parentId).toBe("first");
      } else {
        rig.host.respondNext(
          resultSeveral(["first"], [{ chatId: "first", reason: "busy" }]),
        );
        await screen.findByText("Couldn't change: it is busy");
        for (const name of names) expect(rowIsPressed(name)).toBe(true);
        expect(
          screen.getAllByRole("status").map((status) => status.textContent),
        ).not.toContain("2 chats changed");
      }
    },
  );

  it("sends a worker and its child when both become bots", async () => {
    const source = roleChangeChat("source", { chatKind: "bot", createdAt: 1 });
    const firstWorker = roleChangeChat("first", {
      createdAt: 2,
      chatKind: "agent",
      parentChatId: "source",
      parentKind: "chat",
    });
    const secondWorker = roleChangeChat("second", {
      createdAt: 3,
      chatKind: "agent",
      parentChatId: "first",
      parentKind: "chat",
    });
    const rig = await openRoleChangeWindow([source, firstWorker, secondWorker]);
    await openWorkers(2);
    await pickAndChoose(["first", "second"], "Bots of their own");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    expect(previewIds(rig)).toEqual([["first", "second"]]);
    rig.host.respondNext(
      previewSeveral(rig.epicId, ["first", "second"], [], []),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(changedIds(rig)).toEqual([["first", "second"]]);
    await answerChange(
      rig,
      [source, asBot(firstWorker), asBot(secondWorker)],
      resultSeveral(["first", "second"], []),
    );
    await waitForSpokenCount("2 chats changed", 1);
  });

  it.each([
    { names: ["source", "worker"] as const },
    { names: ["worker", "source"] as const },
  ])(
    "sends the bot and thread worker in pick order $names",
    async ({ names }) => {
      const target = roleChangeChat("X", { chatKind: "bot", createdAt: 1 });
      const source = roleChangeChat("source", {
        chatKind: "bot",
        createdAt: 2,
      });
      const thread = roleChangeChat("thread", {
        createdAt: 3,
        chatKind: "thread",
        parentChatId: "source",
        parentKind: "chat",
        threadOf: "source",
      });
      const worker = roleChangeChat("worker", {
        createdAt: 4,
        chatKind: "agent",
        parentChatId: "thread",
        parentKind: "chat",
      });
      const rig = await openRoleChangeWindow([target, source, thread, worker]);
      await openWorkers(1);
      await pickAndChoose(names, "X");

      await waitFor(() => expect(rig.host.asked).toHaveLength(1));
      expect(previewIds(rig)).toEqual([names]);
      rig.host.respondNext(
        previewSeveral(
          rig.epicId,
          names,
          [],
          [
            {
              chatId: "source",
              workers: 0,
              threadsToBots: 1,
              archivedThreadsToBots: 0,
              threadsMovedUp: 0,
            },
          ],
        ),
      );
      await screen.findByRole("heading", { name: "Make “source” a worker?" });
      expect(
        screen.getByRole("dialog", { name: "Make “source” a worker?" })
          .textContent,
      ).toContain("Its 1 thread becomes a bot of its own.");
      fireEvent.click(screen.getByRole("button", { name: "Make worker" }));
      await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
      expect(changedIds(rig)).toEqual([names]);
      await answerChange(
        rig,
        [
          target,
          asWorkerOf(source, "X"),
          asBot(thread),
          asWorkerOf(worker, "X"),
        ],
        resultSeveral(names, []),
      );
      await waitForSpokenCount("2 chats changed", 1);
    },
  );

  it("does not send a chat that already has the chosen role", async () => {
    const bot = roleChangeChat("bot", { chatKind: "bot", createdAt: 1 });
    const worker = roleChangeChat("worker", {
      createdAt: 2,
      chatKind: "agent",
      parentChatId: "bot",
      parentKind: "chat",
    });
    const rig = await openRoleChangeWindow([bot, worker]);
    await openWorkers(1);
    await pickAndChoose(["bot", "worker"], "Bots of their own");

    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    expect(previewIds(rig)).toEqual([["worker"]]);
    rig.host.respondNext(previewSeveral(rig.epicId, ["worker"], [], []));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(changedIds(rig)).toEqual([["worker"]]);
    await answerChange(
      rig,
      [bot, asBot(worker)],
      resultSeveral(["worker"], []),
    );
    await findSentence("worker is a bot now");
    expect(rowIsPressed("worker")).toBe(true);
    expect(rowIsPressed("bot")).toBe(false);
  });

  it("does not send workers already under X, and lights the one that moved", async () => {
    const target = roleChangeChat("X", { chatKind: "bot", createdAt: 1 });
    const worker = roleChangeChat("worker", {
      createdAt: 2,
      chatKind: "agent",
      parentChatId: "X",
      parentKind: "chat",
    });
    const nested = roleChangeChat("nested", {
      createdAt: 3,
      chatKind: "agent",
      parentChatId: "worker",
      parentKind: "chat",
    });
    const otherBot = roleChangeChat("other-bot", {
      createdAt: 4,
      chatKind: "bot",
    });
    const other = roleChangeChat("other", {
      createdAt: 5,
      chatKind: "agent",
      parentChatId: "other-bot",
      parentKind: "chat",
    });
    const rig = await openRoleChangeWindow([
      target,
      worker,
      nested,
      otherBot,
      other,
    ]);
    openWorkersUnder("X");
    openWorkersUnder("other-bot");
    await pickAndChoose(["worker", "nested", "other"], "X");

    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    expect(previewIds(rig)).toEqual([["other"]]);
    rig.host.respondNext(previewSeveral(rig.epicId, ["other"], [], []));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(changedIds(rig)).toEqual([["other"]]);
    await answerChange(
      rig,
      [target, worker, nested, otherBot, asWorkerOf(other, "X")],
      resultSeveral(["other"], []),
    );
    await findSentence("other works for X now");
    expect(rowIsPressed("other")).toBe(true);
    expect(rowIsPressed("worker")).toBe(false);
    expect(rowIsPressed("nested")).toBe(false);
  });
});
