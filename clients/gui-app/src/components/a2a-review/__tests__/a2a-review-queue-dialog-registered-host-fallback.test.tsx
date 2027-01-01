import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  decideButton,
  flush,
  installHostWithVersion,
  isDisabled,
  nextDecisionsSettled,
  openQueue,
  queue,
  readerBody,
  readerId,
  windowAuth,
  resetQueue,
  HOST_ID,
  VIEWER,
  setUpQueueTest,
  tearDownQueueTest,
} from "./a2a-review-dialog-fixture";
import {
  REVIEW_ENVIRONMENT_ID,
  reviewSummary,
} from "@/lib/a2a-review/__tests__/a2a-review-fixtures";

const state = vi.hoisted(() => ({ lookupFailed: false }));

vi.mock("@/hooks/host/use-host-client-for-host-id", async () => {
  const fixture = await import("./a2a-review-dialog-state");
  return { useHostClientForHostId: () => fixture.hostClient.current };
});
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({
    data: state.lookupFailed
      ? undefined
      : { hosts: [{ hostId: HOST_ID, owner: { kind: "team" } }] },
    isError: state.lookupFailed,
    isLoading: false,
  }),
}));
vi.mock("@/hooks/environment/use-environment-list-query", async () => {
  const fixture = await import("./a2a-review-dialog-state");
  return {
    useEnvironmentListQuery: () => ({
      data: { environments: fixture.environments.current },
    }),
  };
});
vi.mock("@/hooks/ui/use-narrow-window", async (importActual) => {
  const actual =
    await importActual<typeof import("@/hooks/ui/use-narrow-window")>();
  const fixture = await import("./a2a-review-dialog-state");
  return { ...actual, useIsNarrowWindow: () => fixture.narrow.current };
});

function signedInQueue() {
  const common = { protocolVersion: 1, environmentId: REVIEW_ENVIRONMENT_ID };
  const row = reviewSummary("r1", {});
  return vi
    .spyOn(windowAuth(), "a2aReviewRequest")
    .mockImplementation((route) => {
      const data = {
        list: { pendingCount: 1, reviews: [row] },
        read: { reviews: [{ ...row, body: "Held message" }] },
        decide: { results: [{ reviewId: "r1", outcome: "approved" }] },
        "screening/status": { autoAvailable: true },
      }[route];
      return Promise.resolve({
        kind: "answered",
        status: 200,
        text: JSON.stringify({ ...common, ...data }),
      });
    });
}

async function approve(): Promise<void> {
  openQueue();
  await waitFor(() => expect(readerBody()).toContain("Held message"));
  expect(readerId()).toBe("r1");
  const button = decideButton("approve", null);
  expect(isDisabled(button)).toBe(false);
  const settled = nextDecisionsSettled(1);
  fireEvent.click(button);
  await settled;
  await flush();
}

beforeEach(async () => {
  state.lookupFailed = false;
  await setUpQueueTest();
  resetQueue([reviewSummary("r1", {})]);
  queue.bodies.r1 = "Held message";
  installHostWithVersion(queue, "2.0.1");
});

afterEach(() => {
  cleanup();
  tearDownQueueTest();
  vi.restoreAllMocks();
});

describe("review queue ownership fallback", () => {
  it("approves through the app when a 2.0.1 team host lacks decide", async () => {
    recordNegotiatedHostMethods(HOST_ID, ["a2aReview.list", "a2aReview.read"]);
    const request = signedInQueue();
    await approve();
    expect(request).toHaveBeenCalledWith(
      "decide",
      expect.objectContaining({
        protocolVersion: 1,
        environmentId: REVIEW_ENVIRONMENT_ID,
        reviewIds: ["r1"],
        decision: "approve",
      }),
      VIEWER,
    );
    expect(queue.listed).toEqual([]);
    expect(queue.read).toEqual([]);
    expect(queue.decided).toEqual([]);
  });

  it("switches to app sign-in in the same opening after a local team host identifies itself", async () => {
    state.lookupFailed = true;
    queue.list = () => ({ status: "refused", reason: "not_personal_host" });
    const request = signedInQueue();
    await approve();
    expect(request.mock.calls.map(([route]) => route).slice(0, 3)).toEqual([
      "list",
      "read",
      "decide",
    ]);
    expect(queue.listed).toHaveLength(1);
    expect(queue.read).toEqual([]);
    expect(queue.decided).toEqual([]);
  });

  it("keeps a personal host queue usable when registered host lookup failed", async () => {
    state.lookupFailed = true;
    const request = signedInQueue();
    await approve();
    expect(request).not.toHaveBeenCalled();
    expect(queue.decided).toHaveLength(1);
    expect(queue.decided[0]).toMatchObject({
      environmentId: REVIEW_ENVIRONMENT_ID,
      reviewIds: ["r1"],
      decision: "approve",
    });
  });
});
