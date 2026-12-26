import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { describe, expect, it, vi } from "vitest";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { readStretchPage } from "@/lib/comm-graph/held-stretch-page";
import type { StretchRead } from "@/lib/comm-graph/held-stretch";

type PageResponse = ResponseOfMethod<
  HostRpcRegistry,
  "host.communicationGraph.readPage"
>;

type PageEvent = PageResponse["events"][number];

// The wire takes only ids of this shape.
const A = "00000000-0000-7000-8000-00000000000a";
const B = "00000000-0000-7000-8000-00000000000b";
const C = "00000000-0000-7000-8000-00000000000c";
const Z = "00000000-0000-7000-8000-0000000000ff";

function sent(
  eventId: string,
  peerEnd: "sender" | "receiver" | null,
): PageEvent {
  return {
    eventId,
    ingestVersion: 7,
    historicalUpload: false,
    originHostId: "host-a",
    originSequence: 3,
    kind: "a2a_message",
    capturedAt: 40,
    senderAgentId: "sender",
    receiverAgentId: "receiver",
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText: "hi",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: peerEnd === null ? null : "epic-peer",
    peerEnd,
  };
}

const ANSWER: PageResponse = {
  taskId: "Task-As-The-Cloud-Spells-It",
  events: [sent(A, null), sent(B, "receiver")],
  next: { capturedAt: 40, eventId: A },
  resumeCursor: { ingestVersion: 12, eventId: Z },
  chats: [{ result: "unknown", taskId: null, chatId: "sender", named: true }],
};

interface Answering {
  /** Every request goes through it, whichever host it names. */
  readonly spine: HostClient<HostRpcRegistry>;
  readonly client: HostClient<HostRpcRegistry>;
}

function answering(answer: PageResponse): Answering {
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "page",
      handlers: { "host.communicationGraph.readPage": () => answer },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  return { spine, client: spine.createRequester(mockLocalHostEntry) };
}

const READ: StretchRead = {
  purpose: "older",
  direction: "before",
  cursor: { capturedAt: 50, eventId: C },
  includeCursor: true,
  maxRows: 500,
};

describe("readStretchPage", () => {
  it("asks for that page, within the page's own time limit, until aborted", async () => {
    const { client, spine } = answering(ANSWER);
    const request = vi.spyOn(spine, "requestForWithOptions");
    const { signal } = new AbortController();

    await readStretchPage(client, "task-1", READ, signal);

    expect(request.mock.calls.map(([, ...sent]) => sent)).toEqual([
      [
        "host.communicationGraph.readPage",
        {
          epicId: "task-1",
          direction: "before",
          cursor: { capturedAt: 50, eventId: C },
          includeCursor: true,
          maxRows: 500,
          maxBytes: 524_288,
        },
        {
          idempotencyKey: null,
          responseTimeoutMs: 240_000,
          requiredHostMethodVersion: null,
          signal,
        },
      ],
    ]);
    expect(request.mock.calls[0][3].signal).toBe(signal);
  });

  it("gives each row the page's own peer end, and the version it was read at", async () => {
    const answer = await readStretchPage(
      answering(ANSWER).client,
      "task-1",
      READ,
      new AbortController().signal,
    );

    expect(answer.resumeCursor).toEqual({ ingestVersion: 12, eventId: Z });
    expect(answer.page).toMatchObject({
      taskId: "Task-As-The-Cloud-Spells-It",
      next: { capturedAt: 40, eventId: A },
      readAt: 12,
      chats: ANSWER.chats,
    });
    expect(answer.page.rows.map((row) => row.peerEnd)).toStrictEqual([
      null,
      "receiver",
    ]);
    expect(answer.page.rows[1]).toEqual({
      id: 3,
      eventId: B,
      hostId: "host-a",
      ingestVersion: 7,
      historicalUpload: false,
      kind: "a2a_message",
      timestamp: 40,
      senderAgentId: "sender",
      receiverAgentId: "receiver",
      responseId: null,
      inReplyTo: null,
      expectReply: false,
      messageText: "hi",
      noticeReason: null,
      originKind: null,
      originChatId: null,
      originRefId: null,
      peerEpicId: "epic-peer",
      peerEnd: "receiver",
    });
  });
});
