import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { ChatUnreadLookup } from "../chat-unread-lookup";
import { unreadMarks, type UnreadSource } from "../unread-reply";
import { makeAssistantMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import type { ChatUnreadRepliesResponse } from "@traycer/protocol/host/agent/gui/subscribe-windowed";

const host = vi.hoisted(() => ({
  supported: true as boolean | null,
  response: undefined as ChatUnreadRepliesResponse | undefined,
  request: vi.fn<(query: { method: string }) => void>(),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => host.supported,
}));
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: (input: { method: string }) => {
    host.request(input);
    return input.method === "chat.unreadReplies"
      ? { data: host.response, isPending: host.response === undefined }
      : { data: { found: true, epoch: 2, ordinal: 90 } };
  },
}));

const showing = { after: 100, upTo: 200 };
const source: UnreadSource = {
  client: null,
  chatId: "chat",
  epicId: "task",
  epoch: 2,
  stream: 1,
  focused: null,
  skeleton: [],
};
const reply = {
  firstRowId: "assistant:reply",
  firstBlockId: "second",
  count: 450,
};
const report = vi.fn();
const lookup = (input: UnreadSource) => (
  <ChatUnreadLookup source={input} showing={showing} report={report} />
);

describe("the first unread reply", () => {
  beforeEach(() => {
    host.supported = true;
    host.response = reply;
    vi.clearAllMocks();
  });
  afterEach(cleanup);

  it("locates the first send by block when its index entry is missing and rejects an old epoch", () => {
    const view = render(lookup(source));
    expect(host.request).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "chat.unreadReplies",
        params: { epicId: "task", chatId: "chat", after: 100, upTo: 200 },
      }),
    );
    expect(
      host.request.mock.calls.find(
        ([query]) => query.method === "chat.locateRow",
      )?.[0],
    ).toMatchObject({
      params: { target: { kind: "block", blockId: "second" } },
    });
    expect(report).toHaveBeenLastCalledWith({ ...reply, ordinal: 90 });
    view.rerender(lookup({ ...source, epoch: 3 }));
    expect(report).toHaveBeenLastCalledWith("pending");
  });

  it("discards a late answer after the pool subscription is replaced", () => {
    const poolStream = {
      tileInstanceId: "tile",
      subscriptionId: "original",
      readCurrent: () => "other",
    };
    render(lookup({ ...source, poolStream }));
    expect(report).toHaveBeenLastCalledWith("pending");
    expect(
      host.request.mock.calls.find(
        ([query]) => query.method === "chat.unreadReplies",
      )?.[0],
    ).toMatchObject({ options: { enabled: false } });
  });

  it("keeps unsupported, pending, unknown and exact zero separate", () => {
    host.supported = null;
    const view = render(lookup(source));
    expect(report).toHaveBeenLastCalledWith("pending");
    host.supported = false;
    view.rerender(lookup(source));
    expect(report).toHaveBeenLastCalledWith(null);
    host.supported = true;
    host.response = undefined;
    view.rerender(lookup(source));
    expect(report).toHaveBeenLastCalledWith("pending");
    host.response = { count: null, firstRowId: null, firstBlockId: null };
    view.rerender(lookup(source));
    expect(report).toHaveBeenLastCalledWith("unknown");
    host.response = { count: 0, firstRowId: null, firstBlockId: null };
    view.rerender(lookup(source));
    expect(report).toHaveBeenLastCalledWith({
      ...host.response,
      ordinal: null,
    });
  });

  it("counts a wholly unloaded interval and selects the actual part after hydration", () => {
    const answer = { ...reply, ordinal: 90 };
    expect(unreadMarks(answer, [], undefined)).toEqual({
      unreadFrom: reply.firstRowId,
      unreadCount: 450,
      unreadMore: false,
    });
    const row = makeAssistantMessage(reply.firstRowId, "first");
    const rows = transcriptListRows({
      window: null,
      splitLongTurns: true,
      oldHistory: null,
      rendered: [
        {
          ...row,
          segments: [
            {
              kind: "text",
              id: "first",
              markdown: "Earlier",
              isStreaming: false,
            },
            { kind: "text", id: "second", markdown: "New", isStreaming: false },
          ],
        },
      ],
    });
    expect(rows).toHaveLength(2);
    expect(unreadMarks(answer, rows, undefined).unreadFrom).toBe(rows[1].key);
  });
});
