import "./chat-tile-evicted-send-stubs";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import { reconnectWithOlderMessage } from "./chat-tile-unsent-check-range-support";
import {
  FIRST_TEXT,
  SECOND_TEXT,
  sendFramesOf,
  textInContent,
} from "./chat-tile-evicted-send-support";

const warning = "Couldn't check whether this was sent.";
async function ready() {
  const { stream, first, load } = await reconnectWithOlderMessage(false);
  const checks = () => stream.sent.filter((f) => f.kind === "checkSend");
  const [check] = checks();
  expect(checks()).toHaveLength(1);
  const reply = (status: "accepted" | "changed") =>
    act(() => {
      stream.callbacks.onSendStatus?.({ ...check, kind: "sendStatus", status });
      return Promise.resolve();
    });
  const click = (name: string) => {
    const row = screen
      .getByText(warning)
      .closest<HTMLElement>("[data-row-key]");
    if (!row) throw Error("Missing uncertain message");
    const button = within(row).getByRole("button", { name });
    expect(button).toHaveProperty("disabled", false);
    fireEvent.click(button);
  };
  const sends = () => sendFramesOf(stream).map((f) => textInContent(f.content));
  const released = async () => {
    await waitFor(() => expect(sends()).toEqual([FIRST_TEXT, SECOND_TEXT]));
    expect(screen.queryByText(warning)).toBeNull();
    expect(readUnsentMessage(first.messageId)).toBeNull();
    expect(checks()).toHaveLength(1);
  };
  return { click, reply, sends, released, first, load };
}
it.each(["accepted", "changed"] as const)(
  "applies %s after history prevents Send again",
  async (status) => {
    const { click, reply, sends, released, load } = await ready();
    load();
    await act(() => Promise.resolve(click("Send again")));
    await waitFor(() =>
      expect(screen.queryByTestId("unsent-retry-spinner")).toBeNull(),
    );
    expect(sends()).toEqual([FIRST_TEXT]);
    expect(screen.getByText(warning)).not.toBeNull();
    await reply(status);
    await released();
    expect(screen.getByTestId("composer-editor").textContent).toBe("");
  },
);

it.each(["retry only", "Edit refused", "Edit succeeds"])(
  "keeps the receipt behind the lock for Send again with %s",
  async (mode) => {
    const { click, reply, sends, released, load } = await ready();
    const locks = installFakeWebLocks();
    onTestFinished(() => locks.restore());
    const requests = vi.spyOn(navigator.locks, "request");
    const release = locks.holdGrants();
    if (mode === "Edit refused") load();
    if (mode !== "retry only") click("Edit");
    const before = requests.mock.calls.length;
    click("Send again");
    expect(requests.mock.calls.length).toBeGreaterThan(before);
    if (mode === "retry only") load();
    const pending = requests.mock.calls.length;
    await reply("accepted");
    expect(requests).toHaveBeenCalledTimes(pending);
    expect(sends()).toEqual([FIRST_TEXT]);
    await act(() => Promise.resolve(release()));
    await released();
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      mode === "Edit succeeds" ? `${FIRST_TEXT}Image#1` : "",
    );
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
