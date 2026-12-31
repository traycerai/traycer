import { installCutoff, openReturningChat } from "./chat-return-cutoff-support";
import { it, expect } from "vitest";
import { chatHarness, CHAT_ARTIFACT, EPIC_ID } from "./chat-tile-test-support";
import { act, screen, fireEvent } from "@testing-library/react";
installCutoff();
it("keeps the recovered reader while discovery is down past its old cutoff", async () => {
  const chat = await openReturningChat();
  await chat.content("Recovered reader", true);
  chat.check();
  const streams = chatHarness.streamCreations();
  const epoch = chat.handle.store.getState().connectionEpoch;
  await chat.expire();
  expect(chatHarness.streamCreations()).toBe(streams);
  expect(chatHarness.sent).toHaveLength(0);
  chat.check();
  act(() => {
    chat.authority.advance(3600000);
  });
  chat.snapshot("After the cutoff", true);
  expect(chat.handle.store.getState().connectionEpoch).toBe(epoch);
  expect(chatHarness.streamCreations()).toBe(streams);
  chat.check();
  expect(
    screen.getByRole("button", { name: "Send" }).hasAttribute("disabled"),
  ).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(
    chatHarness.sent.filter((frame) => frame.kind === "send"),
  ).toHaveLength(1);
});

it("a host denial after expiry still controls Send", async () => {
  const chat = await openReturningChat();
  await chat.content("Recovered", true);
  await chat.expire();
  chat.check();
  act(() =>
    chat.owner.onAccessPublicationChanged({
      kind: "accessPublicationChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "refused", code: "not-owner" },
      publication: { kind: "published" },
    }),
  );
  expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  expect(chatHarness.sent).toHaveLength(0);
});

it("a read-only publication cannot keep a continued reader writable", async () => {
  const chat = await openReturningChat();
  await chat.content("Recovered", true);
  await chat.expire();
  chat.check();
  chat.snapshot("Read only", false);
  chat.released();
  expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  expect(chatHarness.sent).toHaveLength(0);
});
