import "./chat-tile-evicted-send-stubs";
import { act } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { FIRST_TEXT } from "./chat-tile-evicted-send-support";
import { ready } from "./chat-tile-unsent-check-retry-support";

it.each(["retry only", "Edit refused", "Edit succeeds"])(
  "keeps the receipt behind the lock for Send again with %s",
  async (mode) => {
    const { click, reply, sends, released, load } = await ready();
    const locks = installFakeWebLocks();
    onTestFinished(() => locks.restore());
    const requests = vi.spyOn(navigator.locks, "request");
    const release = locks.holdGrants();
    if (mode !== "retry only") click("Edit");
    const before = requests.mock.calls.length;
    click("Send again");
    expect(requests.mock.calls.length).toBeGreaterThan(before);
    if (mode !== "Edit succeeds") load();
    const pending = requests.mock.calls.length;
    await reply("accepted");
    expect(requests).toHaveBeenCalledTimes(pending);
    expect(sends()).toEqual([FIRST_TEXT]);
    await act(() => Promise.resolve(release()));
    await released();
  },
);
