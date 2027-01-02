import { describe, expect, it, vi } from "vitest";
import type {
  ChatTitleSearchHit,
  ChatTitleSearchRequest,
  ChatTitleSearchResponse,
} from "@traycer/protocol/host/epic/chat-title-search";
import { readChatTitlePage } from "@/lib/chats/read-chat-title-page";

const request = {
  epicId: "task",
  hasDocReplica: false,
  text: "plan",
  roles: null,
  archived: "only",
  limit: 2,
  after: null,
} satisfies Omit<ChatTitleSearchRequest, "scan">;

function hit(
  chatId: string,
  match: "prefix" | "contains",
  createdAt: number,
): ChatTitleSearchHit {
  return {
    chatId,
    match,
    createdAt,
    updatedAt: createdAt,
    ownerUserId: "viewer",
    originHostId: "computer",
    title: match === "prefix" ? "Planner" : "Retired planner",
    role: "bot",
    threadOf: null,
    parentChatId: null,
    archived: true,
  };
}

describe("readChatTitlePage", () => {
  it("settles across empty chunks, keeps the best occurrence, and leaves the lookahead for the next page", async () => {
    const weak = hit("one", "contains", 3);
    const best = hit("one", "prefix", 3);
    const second = hit("two", "prefix", 2);
    const lookahead = hit("three", "prefix", 1);
    const send = vi
      .fn<
        (request: ChatTitleSearchRequest) => Promise<ChatTitleSearchResponse>
      >()
      .mockResolvedValueOnce({ kind: "chunk", hits: [weak], nextScan: "a" })
      .mockResolvedValueOnce({ kind: "chunk", hits: [], nextScan: "b" })
      .mockResolvedValueOnce({
        kind: "chunk",
        hits: [best, second, lookahead],
        nextScan: null,
      });
    const page = await readChatTitlePage({
      request,
      send,
      signal: new AbortController().signal,
    });
    expect(send.mock.calls).toEqual([
      [{ ...request, scan: null }],
      [{ ...request, scan: "a" }],
      [{ ...request, scan: "b" }],
    ]);
    expect(page.hits).toEqual([best, second]);
    expect(page.after).toEqual({
      chatId: "two",
      match: "prefix",
      createdAt: 2,
    });
  });

  it("starts over once and does not accept provisional matches from either failed scan", async () => {
    const send = vi
      .fn<
        (request: ChatTitleSearchRequest) => Promise<ChatTitleSearchResponse>
      >()
      .mockResolvedValueOnce({
        kind: "chunk",
        hits: [hit("one", "prefix", 3)],
        nextScan: "a",
      })
      .mockResolvedValueOnce({ kind: "invalid-continuation" })
      .mockResolvedValueOnce({
        kind: "chunk",
        hits: [hit("two", "prefix", 2)],
        nextScan: "b",
      })
      .mockResolvedValueOnce({ kind: "incomplete" });
    await expect(
      readChatTitlePage({
        request,
        send,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("could not settle");
    expect(send.mock.calls.map(([input]) => input.scan)).toEqual([
      null,
      "a",
      null,
      "b",
    ]);
  });

  it("never starts another continuation after cancellation or a refusal", async () => {
    const abort = new AbortController();
    const cancel = vi.fn(() => {
      abort.abort();
      return Promise.resolve({
        kind: "chunk" as const,
        hits: [],
        nextScan: "a",
      });
    });
    await expect(
      readChatTitlePage({ request, signal: abort.signal, send: cancel }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(cancel).toHaveBeenCalledTimes(1);

    const forbidden = Object.assign(new Error("forbidden"), {
      code: "FORBIDDEN",
    });
    const refuse = vi
      .fn<
        (request: ChatTitleSearchRequest) => Promise<ChatTitleSearchResponse>
      >()
      .mockResolvedValueOnce({
        kind: "chunk",
        hits: [hit("one", "prefix", 3)],
        nextScan: "a",
      })
      .mockRejectedValueOnce(forbidden);
    await expect(
      readChatTitlePage({
        request,
        signal: new AbortController().signal,
        send: refuse,
      }),
    ).rejects.toBe(forbidden);
    expect(refuse).toHaveBeenCalledTimes(2);
  });
});
