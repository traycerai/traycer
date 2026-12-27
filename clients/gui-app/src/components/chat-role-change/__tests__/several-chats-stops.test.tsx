import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  openRoleChangeWindow,
  openWorkers,
  roleChangeChat,
} from "./role-change-rig";
import {
  changedIds,
  pickAndChoose,
  previewSeveral,
  rowIsPressed,
  stoppedResult,
} from "./several-chats-support";

describe("stops and questions during several chat changes", () => {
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
        parentChatId: "source",
        parentKind: "chat",
        createdAt: 2,
      });
      const second = roleChangeChat("second", {
        chatKind: "agent",
        parentChatId: "source",
        parentKind: "chat",
        createdAt: 3,
      });
      const third = roleChangeChat("third", {
        chatKind: "agent",
        parentChatId: "source",
        parentKind: "chat",
        createdAt: 4,
      });
      const source = roleChangeChat("source", {
        chatKind: "bot",
        createdAt: 1,
      });
      const rig = await openRoleChangeWindow([source, first, second, third]);
      await openWorkers(3);
      await pickAndChoose(["first", "second", "third"], "Bots of their own");
      await waitFor(() => expect(rig.host.asked).toHaveLength(1));
      rig.host.respondNext(
        previewSeveral(rig.epicId, ["first", "second", "third"], []),
      );
      await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
      rig.host.respondNext(
        stoppedResult(["first", "second", "third"], refused, reason),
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
    const source = roleChangeChat("source", { chatKind: "bot", createdAt: 1 });
    const target = roleChangeChat("target", {
      chatKind: "bot",
      createdAt: 2,
    });
    const first = roleChangeChat("first", {
      chatKind: "agent",
      parentChatId: "source",
      parentKind: "chat",
      createdAt: 3,
    });
    const second = roleChangeChat("second", {
      chatKind: "agent",
      parentChatId: "source",
      parentKind: "chat",
      createdAt: 4,
    });
    const rig = await openRoleChangeWindow([source, target, first, second]);
    await openWorkers(2);
    await pickAndChoose(["first", "second"], "target");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewSeveral(rig.epicId, ["first", "second"], []));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.respondNext(
      stoppedResult(["first", "second"], ["first", "second"], "bot-archived"),
    );
    await screen.findAllByText("Couldn't change: that bot cannot take it");
    expect(changedIds(rig)).toEqual([["first", "second"]]);
  });

  it("leaves the rows quiet when the computers say the chats cannot change together", async () => {
    const source = roleChangeChat("source", { chatKind: "bot", createdAt: 1 });
    const target = roleChangeChat("target", { chatKind: "bot", createdAt: 2 });
    const first = roleChangeChat("first", {
      chatKind: "agent",
      parentChatId: "source",
      parentKind: "chat",
      createdAt: 3,
    });
    const second = roleChangeChat("second", {
      chatKind: "agent",
      parentChatId: "source",
      parentKind: "chat",
      createdAt: 4,
    });
    const rig = await openRoleChangeWindow([source, target, first, second]);
    await openWorkers(2);
    await pickAndChoose(["first", "second"], "target");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewSeveral(rig.epicId, ["first", "second"], []));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.respondNext(
      stoppedResult(["first", "second"], ["first"], "picked-together"),
    );
    await screen.findAllByText("Couldn't change them together.");
    expect(changedIds(rig)).toEqual([["first", "second"]]);
    expect(screen.queryByText(/Couldn't change:/)).toBeNull();
  });
});
