// The agent graph of a task Traycer cloud serves: the host directory resolves
// the pool by id and never lists it, so the relay list must lead with it, and
// the REAL hook then delivers a viewer event the cloud relays. The seam is the
// subscription opener: what it is asked to dial, and what it hands back.
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import { useCommGraphSnapshot } from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import { __setCommGraphCloudSubscriptionOpenerForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import { __resetCommGraphCloudRegistryForTests } from "@/lib/comm-graph/comm-graph-cloud-registry";
import { __resetCommGraphRegistryForTests } from "@/lib/comm-graph/comm-graph-registry";
import type { CommGraphCloudSubscriptionRequest } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";
import { useAuthStore } from "@/stores/auth/auth-store";

const PROFILE = { userId: "user-1", userName: "U", email: "u@example.com" };
const CONTEXT = { userId: "user-1", username: "U" };

// The host directory lists computers only, and this task has none.
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [] }),
}));
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => vi.fn(),
}));

const VIEWER_EVENT: HostCommunicationGraphCloudFeedEvent = {
  eventId: "viewer-event",
  originHostId: "origin-a",
  originSequence: 9,
  ingestVersion: 20,
  kind: "a2a_message",
  capturedAt: 2_000,
  senderAgentId: "agent-a",
  receiverAgentId: "agent-b",
  responseId: null,
  inReplyTo: null,
  expectReply: true,
  messageText: "from the viewer's own history",
  noticeReason: null,
  originKind: null,
  originChatId: null,
  originRefId: null,
  peerEpicId: null,
  historicalUpload: false,
};

beforeEach(() => {
  __setCommGraphDataCommitWindowMsForTests(0);
  useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
  useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  __resetCommGraphCloudRegistryForTests();
  __resetCommGraphRegistryForTests();
});

afterEach(() => {
  cleanup();
  useAuthStore.getState().setSignedOut();
  __setCommGraphCloudSubscriptionOpenerForTests(null);
  __resetCommGraphCloudRegistryForTests();
  __resetCommGraphRegistryForTests();
  __setCommGraphDataCommitWindowMsForTests(null);
});

describe("useCommGraphSnapshot on a task Traycer cloud serves", () => {
  it("dials the pool first and receives the viewer's events through it", async () => {
    const requests: CommGraphCloudSubscriptionRequest[] = [];
    __setCommGraphCloudSubscriptionOpenerForTests((request) => {
      requests.push(request);
      return { close: vi.fn() };
    });

    const { result } = renderHook(() =>
      useCommGraphSnapshot("epic-1", [], POOL_HOST_ID),
    );

    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].hostId).toBe(POOL_HOST_ID);
    act(() => {
      requests[0].handlers.onAvailability("available");
      requests[0].handlers.onSnapshot([VIEWER_EVENT], 20, null);
    });
    expect(result.current.events.map((event) => event.messageText)).toEqual([
      "from the viewer's own history",
    ]);
  });
});
