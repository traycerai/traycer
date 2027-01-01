import { act } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { twoWindows } from "./unsent-window-test-support";
import { persistKey, recordMapStorageKey, STORE_KEYS } from "../keys";
import { UndeliveredSendsTestMain } from "./undelivered-sends-test-main";
import { nodeUndeliveredSendsFs } from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";

it("keeps the previous durable row when a refused retry replacement write fails", async () => {
  const { a, first, saved, id } = await twoWindows("desktop");
  const key = recordMapStorageKey(persistKey(STORE_KEYS.unsentMessages), id);
  const original = saved.read(key);
  if (original === null || original === "null")
    throw new Error("expected a durable original offer");

  await act(() => {
    first.press("retry");
    return Promise.resolve();
  });
  const retry = [...a.session.sent]
    .reverse()
    .find((frame) => frame.kind === "send");
  if (!retry) throw new Error("expected retry frame");

  const call = saved.store.call.bind(saved.store);
  let refusedReplacement = false;
  const spy = vi
    .spyOn(saved.store, "call")
    .mockImplementation((request, caller) => {
      if (
        request.kind === "write" &&
        request.writes.some(
          (write) =>
            write.kind === "put" && write.key === key && write.value !== "null",
        )
      ) {
        refusedReplacement = true;
        throw Error("desktop replacement write refused");
      }
      return call(request, caller);
    });
  try {
    await act(() => {
      a.session.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: retry.epicId,
        chatId: retry.chatId,
        clientActionId: retry.clientActionId,
        action: "send",
        status: "rejected",
        reason: "The computer refused the retry.",
        code: "not-owner",
        backgroundStopTaskIds: [],
        token: null,
      });
      return Promise.resolve();
    });
  } finally {
    spy.mockRestore();
  }

  expect(refusedReplacement).toBe(true);
  expect(saved.read(key)).toBe(original);
  const restarted = await UndeliveredSendsTestMain.start(
    saved.directory,
    nodeUndeliveredSendsFs,
  );
  try {
    expect(restarted.read(key)).toBe(original);
  } finally {
    await restarted.close();
  }
});
