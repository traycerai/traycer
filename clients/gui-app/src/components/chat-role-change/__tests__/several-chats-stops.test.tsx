import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  asBot,
  asWorkerOf,
  openRoleChangeWindow,
  openWorkers,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
} from "./role-change-rig";
import {
  changedIds,
  pickAndChoose,
  previewIds,
  previewSeveral,
  resultSeveral,
  rowIsPressed,
  stoppedResult,
  waitForSpokenCount,
} from "./several-chats-support";

const parent = roleChangeChat("parent", { chatKind: "bot", createdAt: 1 });

describe("stops and questions during several chat changes", () => {
  it("stops all three when one bot is connected and restores the selection", async () => {
    const first = roleChangeChat("first", { chatKind: "bot", createdAt: 2 });
    const second = roleChangeChat("second", { chatKind: "bot", createdAt: 3 });
    const third = roleChangeChat("third", { chatKind: "bot", createdAt: 4 });
    const rig = await openRoleChangeWindow([parent, first, second, third]);
    await pickAndChoose(["first", "second", "third"], "parent");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewSeveral(rig.epicId, ["first", "second", "third"], [], []),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.respondNext(
      stoppedResult(["first", "second", "third"], ["second"], "connected", [
        { provider: "slack", kind: "channel" },
      ]),
    );
    await screen.findByRole("heading", {
      name: "“second” is connected to Slack.",
    });
    expect(
      screen.getByRole("dialog", { name: "“second” is connected to Slack." })
        .textContent,
    ).toContain("Nothing was changed.");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await screen.findAllByText("3 selected");
    expect(changedIds(rig)).toEqual([["first", "second", "third"]]);
    for (const chatId of ["first", "second", "third"])
      expect(rowIsPressed(chatId)).toBe(true);
    expect(screen.queryByText(/Couldn't change/)).toBeNull();
  });

  it("shows a busy refusal beside a connection that stops the whole press", async () => {
    const first = roleChangeChat("first", { chatKind: "bot", createdAt: 2 });
    const second = roleChangeChat("second", { chatKind: "bot", createdAt: 3 });
    const third = roleChangeChat("third", { chatKind: "bot", createdAt: 4 });
    const rig = await openRoleChangeWindow([parent, first, second, third]);
    await pickAndChoose(["first", "second", "third"], "parent");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewSeveral(
        rig.epicId,
        ["first", "second", "third"],
        [{ chatId: "first", reason: "busy" }],
        [],
      ),
    );
    await waitFor(() => expect(rig.host.asked).toHaveLength(2));
    rig.host.respondNext(
      previewSeveral(rig.epicId, ["second", "third"], [], []),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.respondNext({
      stopped: {
        reason: "connected",
        connections: [{ provider: "slack", kind: "channel" }],
      },
      results: [
        {
          chatId: "second",
          status: "refused",
          reason: "connected",
          connections: [{ provider: "slack", kind: "channel" }],
        },
        { chatId: "third", status: "not-tried" },
      ],
      undo: null,
    });
    await screen.findByRole("heading", {
      name: "“second” is connected to Slack.",
    });
    expect(
      screen.getByRole("dialog", { name: "“second” is connected to Slack." })
        .textContent,
    ).toContain("Nothing was changed.");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await screen.findAllByText("3 selected");
    await screen.findAllByText("Couldn't change: it is busy");
    expect(previewIds(rig)).toEqual([
      ["first", "second", "third"],
      ["second", "third"],
    ]);
    expect(changedIds(rig)).toEqual([["second", "third"]]);
  });

  it("does not say nothing was changed for one connected chat", async () => {
    const source = roleChangeChat("source", { chatKind: "bot", createdAt: 2 });
    const rig = await openRoleChangeWindow([parent, source]);
    await pickAndChoose(["source"], "parent");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewSeveral(rig.epicId, ["source"], [], []));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.respondNext(
      stoppedResult(["source"], ["source"], "connected", [
        { provider: "slack", kind: "channel" },
      ]),
    );
    await screen.findByRole("heading", {
      name: "“source” is connected to Slack.",
    });
    expect(
      screen.getByRole("dialog", { name: "“source” is connected to Slack." })
        .textContent,
    ).not.toContain("Nothing was changed.");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(changedIds(rig)).toEqual([["source"]]);
  });

  it("stops at a connection that appears while Make worker is open", async () => {
    const target = roleChangeChat("target", {
      chatKind: "bot",
      createdAt: 1,
    });
    const source = roleChangeChat("source", {
      chatKind: "bot",
      createdAt: 2,
    });
    const thread = roleChangeChat("thread", {
      chatKind: "thread",
      parentChatId: "source",
      parentKind: "chat",
      threadOf: "source",
      createdAt: 3,
    });
    const rig = await openRoleChangeWindow([target, source, thread]);
    await pickAndChoose(["source"], "target");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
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
    fireEvent.click(screen.getByRole("button", { name: "Make worker" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.respondNext(
      stoppedResult(["source"], ["source"], "connected", [
        { provider: "slack", kind: "channel" },
      ]),
    );
    await screen.findByRole("heading", {
      name: "“source” is connected to Slack.",
    });
    expect(previewIds(rig)).toEqual([["source"]]);
    expect(changedIds(rig)).toEqual([["source"]]);
  });

  it.each([
    { order: ["first", "second", "third"] as const, reason: "connected" },
    { order: ["third", "second", "first"] as const, reason: "connected" },
    { order: ["first", "second", "third"] as const, reason: "trigger" },
  ])(
    "keeps changed chats when one connection arrives after the first write ($order / $reason)",
    async ({ order, reason }) => {
      const first = roleChangeChat("first", { chatKind: "bot", createdAt: 2 });
      const second = roleChangeChat("second", {
        chatKind: "bot",
        createdAt: 3,
      });
      const third = roleChangeChat("third", { chatKind: "bot", createdAt: 4 });
      const chats = [first, second, third];
      const rig = await openRoleChangeWindow([parent, ...chats]);
      await pickAndChoose(order, "parent");
      await waitFor(() => expect(rig.host.asked).toHaveLength(1));
      rig.host.respondNext(previewSeveral(rig.epicId, order, [], []));
      await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
      const connections = [
        {
          provider: "slack",
          kind: reason === "trigger" ? "trigger" : "channel",
        },
      ] as const;
      const changed = new Set<string>(order.slice(0, 2));
      rig.host.setListChats([
        parent,
        changed.has("first") ? asWorkerOf(first, "parent") : first,
        changed.has("second") ? asWorkerOf(second, "parent") : second,
        changed.has("third") ? asWorkerOf(third, "parent") : third,
      ]);
      rig.host.respondNext({
        stopped: null,
        results: [
          { chatId: order[0], status: "changed" },
          { chatId: order[1], status: "changed" },
          {
            chatId: order[2],
            status: "refused",
            reason: "connected",
            connections: [...connections],
          },
        ],
        undo: null,
      });
      await waitForSpokenCount("2 chats changed", 1);
      await screen.findAllByText(
        reason === "trigger"
          ? "Couldn't change: it has a trigger"
          : "Couldn't change: it is connected to Slack",
      );
      expect(
        screen.queryByText("Nothing was changed.", { exact: true }),
      ).toBeNull();
      expect(changedIds(rig)).toEqual([order]);
      expect(rowIsPressed(order[2])).toBe(true);
      expect(rowIsPressed(order[0])).toBe(false);
      expect(rowIsPressed(order[1])).toBe(false);
    },
  );

  it.each([
    {
      reason: "on-another-computer",
      refused: ["second"],
      words: "Couldn't change: it is on another computer now",
    },
    {
      reason: "update-running",
      refused: ["first", "second", "third"],
      words: "Couldn't change: it is not updated yet",
    },
  ])(
    "keeps the stopped rows for $reason",
    async ({ reason, refused, words }) => {
      const first = roleChangeChat("first", {
        chatKind: "agent",
        parentChatId: "parent",
        parentKind: "chat",
        createdAt: 2,
      });
      const second = roleChangeChat("second", {
        chatKind: "agent",
        parentChatId: "parent",
        parentKind: "chat",
        createdAt: 3,
      });
      const third = roleChangeChat("third", {
        chatKind: "agent",
        parentChatId: "parent",
        parentKind: "chat",
        createdAt: 4,
      });
      const rig = await openRoleChangeWindow([parent, first, second, third]);
      await openWorkers(3);
      await pickAndChoose(["first", "second", "third"], "Bots of their own");
      await waitFor(() => expect(rig.host.asked).toHaveLength(1));
      rig.host.respondNext(
        previewSeveral(rig.epicId, ["first", "second", "third"], [], []),
      );
      await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
      rig.host.respondNext(
        stoppedResult(["first", "second", "third"], refused, reason, []),
      );
      await screen.findAllByText(words);
      expect(changedIds(rig)).toEqual([["first", "second", "third"]]);
      for (const chatId of ["first", "second", "third"])
        expect(rowIsPressed(chatId)).toBe(true);
      if (reason === "on-another-computer") {
        screen.getByRole("button", { name: "Try again: first" });
        screen.getByRole("button", { name: "Try again: third" });
        expect(
          screen.queryByRole("button", { name: "Try again: second" }),
        ).toBeNull();
      } else if (reason === "update-running")
        for (const chatId of refused)
          screen.getByRole("button", { name: `Try again: ${chatId}` });
    },
  );

  it("keeps bot-archived refusals with the bot they cannot join", async () => {
    const first = roleChangeChat("first", { chatKind: "bot", createdAt: 2 });
    const second = roleChangeChat("second", { chatKind: "bot", createdAt: 3 });
    const third = roleChangeChat("third", { chatKind: "bot", createdAt: 4 });
    const rig = await openRoleChangeWindow([parent, first, second, third]);
    await pickAndChoose(["first", "second", "third"], "parent");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewSeveral(rig.epicId, ["first", "second", "third"], [], []),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.respondNext(
      stoppedResult(
        ["first", "second", "third"],
        ["first", "second", "third"],
        "bot-archived",
        [],
      ),
    );
    await screen.findAllByText("Couldn't change: that bot cannot take it");
    expect(changedIds(rig)).toEqual([["first", "second", "third"]]);
  });

  it("leaves the rows quiet when the computers say the chats cannot change together", async () => {
    const first = roleChangeChat("first", { chatKind: "bot", createdAt: 2 });
    const second = roleChangeChat("second", { chatKind: "bot", createdAt: 3 });
    const rig = await openRoleChangeWindow([parent, first, second]);
    await pickAndChoose(["first", "second"], "parent");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewSeveral(rig.epicId, ["first", "second"], [], []),
    );
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.respondNext(
      stoppedResult(["first", "second"], ["first"], "picked-together", []),
    );
    await screen.findAllByText("Couldn't change them together.");
    expect(changedIds(rig)).toEqual([["first", "second"]]);
    expect(screen.queryByText(/Couldn't change:/)).toBeNull();
  });

  it("asks before moving two bots and sends one change after two quick Make presses", async () => {
    const target = roleChangeChat("target", {
      chatKind: "bot",
      createdAt: 1,
    });
    const first = roleChangeChat("first", { chatKind: "bot", createdAt: 2 });
    const second = roleChangeChat("second", { chatKind: "bot", createdAt: 3 });
    const firstWorker = roleChangeChat("first-worker", {
      chatKind: "agent",
      parentChatId: "first",
      parentKind: "chat",
      createdAt: 4,
    });
    const secondWorker = roleChangeChat("second-worker", {
      chatKind: "agent",
      parentChatId: "second",
      parentKind: "chat",
      createdAt: 5,
    });
    const secondWorker2 = roleChangeChat("second-worker-2", {
      chatKind: "agent",
      parentChatId: "second",
      parentKind: "chat",
      createdAt: 6,
    });
    const firstThread = roleChangeChat("first-thread", {
      chatKind: "thread",
      parentChatId: "first",
      parentKind: "chat",
      threadOf: "first",
      createdAt: 7,
    });
    const secondThread = roleChangeChat("second-thread", {
      chatKind: "thread",
      parentChatId: "second",
      parentKind: "chat",
      threadOf: "second",
      createdAt: 8,
    });
    const rig = await openRoleChangeWindow([
      target,
      first,
      second,
      firstWorker,
      secondWorker,
      secondWorker2,
      firstThread,
      secondThread,
    ]);
    await pickAndChoose(["first", "second"], "target");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewSeveral(
        rig.epicId,
        ["first", "second"],
        [],
        [
          {
            chatId: "first",
            workers: 1,
            threadsToBots: 1,
            archivedThreadsToBots: 0,
            threadsMovedUp: 0,
          },
          {
            chatId: "second",
            workers: 2,
            threadsToBots: 1,
            archivedThreadsToBots: 0,
            threadsMovedUp: 0,
          },
        ],
      ),
    );
    await screen.findByRole("heading", { name: "Make 2 bots workers?" });
    expect(screen.getByRole("dialog").textContent).toContain(
      "Their 3 workers come with them. Their 2 threads become bots of their own.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await screen.findAllByText("2 selected");
    expect(changedIds(rig)).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Change to…" }));
    fireEvent.click(await screen.findByRole("option", { name: "target" }));
    await waitFor(() => expect(rig.host.asked).toHaveLength(2));
    rig.host.respondNext(
      previewSeveral(
        rig.epicId,
        ["first", "second"],
        [],
        [
          {
            chatId: "first",
            workers: 1,
            threadsToBots: 1,
            archivedThreadsToBots: 0,
            threadsMovedUp: 0,
          },
          {
            chatId: "second",
            workers: 2,
            threadsToBots: 1,
            archivedThreadsToBots: 0,
            threadsMovedUp: 0,
          },
        ],
      ),
    );
    await screen.findByRole("button", { name: "Make workers" });
    const makeWorkers = screen.getByRole("button", { name: "Make workers" });
    act(() => {
      fireEvent.click(makeWorkers);
      fireEvent.click(makeWorkers);
    });
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    expect(changedIds(rig)).toEqual([["first", "second"]]);
    rig.host.setListChats([
      target,
      asWorkerOf(first, "target"),
      asWorkerOf(second, "target"),
      asWorkerOf(firstWorker, "target"),
      asWorkerOf(secondWorker, "target"),
      asWorkerOf(secondWorker2, "target"),
      asBot(firstThread),
      asBot(secondThread),
    ]);
    rig.host.respondNext(resultSeveral(["first", "second"], []));
    await waitForSpokenCount("2 chats changed", 1);
  });

  it("asks again when thread counts swap between the two bots", async () => {
    const target = roleChangeChat("target", {
      chatKind: "bot",
      createdAt: 1,
    });
    const first = roleChangeChat("first", { chatKind: "bot", createdAt: 2 });
    const second = roleChangeChat("second", { chatKind: "bot", createdAt: 3 });
    const firstWorker = roleChangeChat("first-worker", {
      chatKind: "agent",
      parentChatId: "first",
      parentKind: "chat",
      createdAt: 4,
    });
    const newWorker = roleChangeChat("new-worker", {
      chatKind: "agent",
      parentChatId: "second",
      parentKind: "chat",
      createdAt: 5,
    });
    const rig = await openRoleChangeWindow([
      target,
      first,
      second,
      firstWorker,
      newWorker,
    ]);
    await pickAndChoose(["first", "second"], "target");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(
      previewSeveral(
        rig.epicId,
        ["first", "second"],
        [],
        [
          {
            chatId: "first",
            workers: 1,
            threadsToBots: 0,
            archivedThreadsToBots: 0,
            threadsMovedUp: 0,
          },
          {
            chatId: "second",
            workers: 0,
            threadsToBots: 0,
            archivedThreadsToBots: 0,
            threadsMovedUp: 0,
          },
        ],
      ),
    );
    await screen.findByRole("heading", { name: "Make 2 bots workers?" });
    fireEvent.click(screen.getByRole("button", { name: "Make workers" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([target, first, second, newWorker]);
    rig.host.respondNext({
      stopped: null,
      results: [
        {
          chatId: "first",
          status: "refused",
          reason: "changed-since-asked",
          connections: [],
        },
        {
          chatId: "second",
          status: "refused",
          reason: "changed-since-asked",
          connections: [],
        },
      ],
      undo: null,
    });
    await waitFor(() => expect(rig.host.asked).toHaveLength(2));
    rig.host.respondNext(
      previewSeveral(
        rig.epicId,
        ["first", "second"],
        [],
        [
          {
            chatId: "first",
            workers: 0,
            threadsToBots: 0,
            archivedThreadsToBots: 0,
            threadsMovedUp: 0,
          },
          {
            chatId: "second",
            workers: 1,
            threadsToBots: 0,
            archivedThreadsToBots: 0,
            threadsMovedUp: 0,
          },
        ],
      ),
    );
    await screen.findByRole("heading", { name: "Make 2 bots workers?" });
    expect(rig.host.changeRequests).toHaveLength(1);
    expect(previewIds(rig)).toEqual([
      ["first", "second"],
      ["first", "second"],
    ]);
    expect(screen.getByRole("dialog").textContent).toContain(
      "Their 1 worker comes with them.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Make workers" }));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(2));
    expect(changedIds(rig)).toEqual([
      ["first", "second"],
      ["first", "second"],
    ]);
    await rig.startChange({
      epicId: rig.epicId,
      hostId: ROLE_CHANGE_HOST_ID,
      chats: [{ id: "first", kind: "bot" }],
      place: { kind: "agent", botChatId: "target" },
    });
    expect(previewIds(rig)).toEqual([
      ["first", "second"],
      ["first", "second"],
    ]);
    expect(changedIds(rig)).toEqual([
      ["first", "second"],
      ["first", "second"],
    ]);
    rig.host.setListChats([
      target,
      asWorkerOf(first, "target"),
      asWorkerOf(second, "target"),
      asWorkerOf(firstWorker, "target"),
      asWorkerOf(newWorker, "target"),
    ]);
    rig.host.respondNext(resultSeveral(["first", "second"], []));
    await waitForSpokenCount("2 chats changed", 1);
    expect(previewIds(rig)).toEqual([
      ["first", "second"],
      ["first", "second"],
    ]);
    expect(
      screen.queryByRole("heading", { name: "Make 2 bots workers?" }),
    ).toBeNull();
  });
});
