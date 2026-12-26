import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ChatTranscriptLayoutOutcome } from "@/components/chat/chat-messages";
import { useFirstChatPaint } from "../use-first-chat-paint";

it("waits for the New line to land against the wrapped dock and ignores the earlier position", async () => {
  const before = Promise.withResolvers<ChatTranscriptLayoutOutcome>();
  const after = Promise.withResolvers<ChatTranscriptLayoutOutcome>();
  const whenLaidOut = vi
    .fn()
    .mockReturnValueOnce(before.promise)
    .mockReturnValue(after.promise);
  const transcript = {
    current: { whenLaidOut, placeForOtherView: () => null },
  };
  const base = { setHeight: () => {}, setElement: () => {}, element: null };
  const { result, rerender } = renderHook(
    (height: number) =>
      useFirstChatPaint({
        loaded: true,
        opening: false,
        transcript,
        dock: { ...base, height },
      }),
    { initialProps: 80 },
  );
  expect(result.current.waiting).toBe(true);
  rerender(140);
  await act(async () => {
    before.resolve("laid-out");
    await before.promise;
  });
  expect(result.current.waiting).toBe(true);
  await act(async () => {
    after.resolve("laid-out");
    await after.promise;
  });
  expect(result.current.waiting).toBe(false);
  rerender(160);
  expect(result.current.waiting).toBe(false);
  expect(whenLaidOut).toHaveBeenCalledTimes(2);
});

it("retries an unsettled list and checks the actual final height before ResizeObserver", async () => {
  const before = Promise.withResolvers<ChatTranscriptLayoutOutcome>();
  const after = Promise.withResolvers<ChatTranscriptLayoutOutcome>();
  const whenLaidOut = vi
    .fn()
    .mockResolvedValueOnce("unsettled")
    .mockReturnValueOnce(before.promise)
    .mockReturnValue(after.promise);
  const transcript = {
    current: { whenLaidOut, placeForOtherView: () => null },
  };
  const element = document.createElement("div");
  let actual = 80;
  element.getBoundingClientRect = () => new DOMRect(0, 0, 320, actual);
  const setHeight = vi.fn();
  const { result, rerender } = renderHook(
    (height: number) =>
      useFirstChatPaint({
        loaded: true,
        opening: false,
        transcript,
        dock: { element, height, setHeight, setElement: () => {} },
      }),
    { initialProps: 80 },
  );
  await act(async () => {
    await Promise.resolve();
  });
  expect(result.current.waiting).toBe(true);
  expect(whenLaidOut).toHaveBeenCalledTimes(2);
  actual = 140;
  await act(async () => {
    before.resolve("laid-out");
    await before.promise;
  });
  expect(setHeight).toHaveBeenCalledOnce();
  expect(result.current.waiting).toBe(true);
  rerender(140);
  await act(async () => {
    after.resolve("laid-out");
    await after.promise;
  });
  expect(result.current.waiting).toBe(false);
});
