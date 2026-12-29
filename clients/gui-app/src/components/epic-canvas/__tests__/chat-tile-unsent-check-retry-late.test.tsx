import "./chat-tile-evicted-send-stubs";
import { act, screen, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished } from "vitest";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import { FIRST_TEXT } from "./chat-tile-evicted-send-support";
import { ready } from "./chat-tile-unsent-check-retry-support";

it.each(["accepted", "changed"] as const)(
  "applies %s after history prevents Send again",
  async (status) => {
    const { click, reply, sends, released, load } = await ready();
    const locks = installFakeWebLocks();
    onTestFinished(() => locks.restore());
    const release = locks.holdGrants();
    click("Send again");
    load();
    await reply(status);
    expect(sends()).toEqual([FIRST_TEXT]);
    await act(() => Promise.resolve(release()));
    await waitFor(() =>
      expect(screen.queryByTestId("unsent-retry-spinner")).toBeNull(),
    );
    await released();
    expect(screen.getByTestId("composer-editor").textContent).toBe("");
  },
);

it("discards the old answer when Send again sends A", async () => {
  const { click, reply, sends, first } = await ready();
  click("Send again");
  await waitFor(() => expect(sends()).toEqual([FIRST_TEXT, FIRST_TEXT]));
  const saved = readUnsentMessage(first.messageId);
  expect(saved).not.toBeNull();
  await reply("accepted");
  expect(readUnsentMessage(first.messageId)).toEqual(saved);
  expect(sends()).toEqual([FIRST_TEXT, FIRST_TEXT]);
});
