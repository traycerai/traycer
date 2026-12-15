import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatStreamClient } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  IDS,
  noopCallbacks,
  snapshotEnvelope,
  stubClientAtVersion,
} from "@traycer-clients/shared/host-transport/__tests__/chat-stream-client-test-support";
import { createStreamProxyHost } from "@traycer-clients/shared/replica-runtime/worker/stream-proxy-host";
import { createRecordingStreamClient } from "@traycer-clients/shared/replica-runtime/worker/test-support/recording-stream-client";
import {
  enqueueOpenDial,
  timeOpenStream,
} from "@traycer-clients/shared/host-transport/open-timing";
import { appLogger } from "@/lib/logger";
import { selectOpen, visibleChatOpen } from "../open-timing";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
});

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("logs only the first offsets for the selected task and painted chat", () => {
  const log = vi.spyOn(appLogger, "info");
  const recording = createRecordingStreamClient();
  const proxy = createStreamProxyHost(recording.client, vi.fn(), vi.fn());
  const { wsStreamClient, session } = stubClientAtVersion({
    major: 1,
    minor: 44,
  });
  selectOpen(IDS.epicId, null);
  vi.advanceTimersByTime(8);
  const task = timeOpenStream(IDS.epicId, null, () => {
    vi.advanceTimersByTime(2);
    return enqueueOpenDial();
  });
  vi.advanceTimersByTime(30);
  task.session?.();
  proxy.handle({
    kind: "stream/open",
    open: {
      method: "epic.state.subscribe",
      params: { epicId: IDS.epicId, resume: null },
      streamId: 1,
      withParamsProvider: true,
    },
  });
  const state = recording.opened()[0];
  vi.advanceTimersByTime(70);
  state.emitFrame({ kind: "snapshot", hasBinaryPayload: false }, null);
  vi.advanceTimersByTime(10);
  state.emitFrame({ kind: "resumed", hasBinaryPayload: false }, null);
  timeOpenStream(IDS.epicId, "hidden", () => null).mark?.("snapshot");
  const chat = new ChatStreamClient({
    ...IDS,
    wsStreamClient,
    callbacks: noopCallbacks({}),
  });
  vi.advanceTimersByTime(300);
  session.deliver(snapshotEnvelope([], []));
  vi.advanceTimersByTime(35);
  session.deliver(snapshotEnvelope([], []));
  const finish = visibleChatOpen(IDS.epicId, IDS.chatId);
  finish?.("painted");
  finish?.("painted");
  chat.close();
  proxy.dispose();
  vi.runAllTimers();
  const { openId } = log.mock.calls[0][1];
  expect(openId).toBeTypeOf("string");
  expect(log.mock.calls).toEqual([
    [
      "[open-timing]",
      {
        openId,
        ...IDS,
        kind: "task",
        outcome: "painted",
        taskReused: false,
        chatReused: false,
        selectMs: 0,
        issueMs: 8,
        enqueueMs: 10,
        grantMs: 40,
        taskStateMs: 110,
        chatSnapshotMs: 420,
        rowsPaintedMs: 455,
      },
    ],
  ]);
});

it("supersedes once and ignores stale callbacks for the very same chat", () => {
  const log = vi.spyOn(appLogger, "info");
  selectOpen("task", "chat");
  const previous = timeOpenStream("task", "chat", enqueueOpenDial);
  const paint = visibleChatOpen("task", "chat");
  selectOpen("task", "chat");
  previous.session?.();
  previous.mark?.("snapshot");
  previous.mark?.("failed");
  paint?.("painted");
  visibleChatOpen("task", "chat")?.("empty");
  expect(log.mock.calls.map(([, fields]) => fields)).toEqual([
    expect.objectContaining({ outcome: "superseded" }),
    expect.objectContaining({
      outcome: "empty",
      grantMs: null,
      chatSnapshotMs: null,
    }),
  ]);
  expect(log.mock.calls[0][1].openId).not.toEqual(log.mock.calls[1][1].openId);
});

it("does no work with no open or for an unrelated stream", () => {
  const log = vi.spyOn(appLogger, "info");
  timeOpenStream("task", "chat", enqueueOpenDial).mark?.("failed");
  visibleChatOpen("task", "chat")?.("painted");
  expect(vi.getTimerCount()).toBe(0);
  selectOpen("task", "chat");
  timeOpenStream("other", "chat", enqueueOpenDial).mark?.("failed");
  visibleChatOpen("task", "other")?.("painted");
  expect(log).not.toHaveBeenCalled();
});

it("closes each abandoned open at its first terminal event", () => {
  const log = vi.spyOn(appLogger, "info");
  selectOpen("task", "chat");
  timeOpenStream("task", "chat", () => null).mark?.("failed");
  selectOpen("task", null);
  window.dispatchEvent(new Event("pagehide"));
  selectOpen("task", null);
  vi.advanceTimersByTime(120_000);
  expect(log.mock.calls.map(([, fields]) => fields.outcome)).toEqual([
    "failed",
    "pagehide",
    "timeout",
  ]);
});
