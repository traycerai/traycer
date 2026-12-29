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
import { reconnectWithOlderMessage } from "./chat-tile-unsent-check-range-support";
import {
  FIRST_TEXT,
  SECOND_TEXT,
  sendFramesOf,
  textInContent,
} from "./chat-tile-evicted-send-support";

const warning = "Couldn't check whether this was sent.";

it.each([
  ["Edit", "refused"],
  ["Remove", "refused"],
  ["Edit", "pending refusal"],
  ["Edit", "taken"],
] as const)(
  "%s (%s) sends B once and honors the result of the press",
  async (button, outcome) => {
    const { stream, first, load } = await reconnectWithOlderMessage(false);
    const checks = () => stream.sent.filter((f) => f.kind === "checkSend");
    expect(checks()).toHaveLength(1);
    const [check] = checks();
    const row = screen
      .getByText(warning)
      .closest<HTMLElement>("[data-row-key]");
    if (!row) throw Error("Missing uncertain message");
    const locks = installFakeWebLocks();
    onTestFinished(() => locks.restore());
    const requests = vi.spyOn(navigator.locks, "request");
    const release = locks.holdGrants();
    fireEvent.click(within(row).getByRole("button", { name: button }));
    expect(requests).toHaveBeenCalled();
    if (outcome !== "taken") load();
    const finish = () =>
      act(() => {
        release();
        return Promise.resolve();
      });
    if (outcome === "refused") await finish();
    if (outcome === "taken") expect(screen.getByText(warning)).not.toBeNull();
    if (outcome === "refused") {
      expect(
        sendFramesOf(stream).map((frame) => textInContent(frame.content)),
      ).toEqual([FIRST_TEXT, SECOND_TEXT]);
    } else {
      expect(sendFramesOf(stream)).toEqual([first]);
    }
    const before = requests.mock.calls.length;
    await act(() => {
      stream.callbacks.onSendStatus?.({
        ...check,
        kind: "sendStatus",
        status: "accepted",
      });
      return Promise.resolve();
    });
    if (outcome !== "refused") {
      expect(requests).toHaveBeenCalledTimes(before);
      expect(screen.getByText(warning)).not.toBeNull();
      expect(sendFramesOf(stream)).toEqual([first]);
      await finish();
    }
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(2));
    expect(screen.queryByText(warning)).toBeNull();
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      outcome === "taken" ? `${FIRST_TEXT}Image#1` : "",
    );
    expect(checks()).toHaveLength(1);
    expect(sendFramesOf(stream).map((f) => textInContent(f.content))).toEqual([
      FIRST_TEXT,
      SECOND_TEXT,
    ]);
  },
);
