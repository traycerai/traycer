import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useA2aReviewClient } from "@/hooks/a2a-review/use-a2a-review-client";

interface Harness {
  client: ReviewRequester | null;
  requesterHost: object | null;
  registeredHosts: object | null;
  auth: TestAuth | null;
  sessionKey: string;
}

const state = vi.hoisted((): Harness => ({
  client: null,
  requesterHost: null,
  registeredHosts: null,
  auth: null,
  sessionKey: "session-a",
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => state.client,
}));
vi.mock("@/hooks/host/use-requester-host-id", () => ({
  useRequesterHost: () => state.requesterHost,
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => state.registeredHosts,
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ auth: state.auth }),
}));
vi.mock("@/lib/auth/sign-in-lifetime", () => ({
  verifiedSessionKey: () => state.sessionKey,
}));

interface AuthRequest {
  readonly route: string;
  readonly body: object;
  readonly userId: string;
}

interface TestAuth {
  readonly chosenSignIn: () => { readonly userId: string };
  readonly a2aReviewRequest: (
    route: string,
    body: object,
    userId: string,
  ) => Promise<
    | {
        readonly kind: "answered";
        readonly status: number;
        readonly text: string | null;
      }
    | { readonly kind: "unauthorized" }
    | { readonly kind: "no_response" }
  >;
}

interface ReviewRequester {
  requestWithOptions(
    method: string,
    params: object,
    options: {
      readonly signal?: AbortSignal;
      readonly dispatchSignal?: AbortSignal;
    },
  ): Promise<unknown>;
}

const HOST_ID = "host-team";
const ENVIRONMENT_ID = "env_AAAAAAAAAAAAAAAAAAAAAAAAAA";
const VIEWER_ID = "viewer-a";
const hostRpcRequest = vi.fn(() => {
  return Promise.reject(new Error("team queue request went through host RPC"));
});

function hostClient() {
  return {
    getActiveHostId: () => HOST_ID,
    requestWithOptions: hostRpcRequest,
  };
}

function teamHost(kind: "local" | "ssh"): object {
  return {
    hostId: HOST_ID,
    label: "Team computer",
    kind,
    owner:
      kind === "local" ? null : { kind: "team", id: "team-1", name: "Acme" },
  };
}

function setHarness(options: {
  readonly kind: "local" | "ssh";
  readonly teamRegistered: boolean;
  readonly request: TestAuth["a2aReviewRequest"];
  readonly sessionKey?: string;
  readonly userId?: string;
}): { readonly auth: TestAuth; readonly requests: AuthRequest[] } {
  const requests: AuthRequest[] = [];
  const auth: TestAuth = {
    chosenSignIn: () => ({ userId: options.userId ?? VIEWER_ID }),
    a2aReviewRequest: async (route, body, userId) => {
      requests.push({ route, body, userId });
      return options.request(route, body, userId);
    },
  };
  state.client = hostClient();
  state.requesterHost = teamHost(options.kind);
  state.registeredHosts = {
    data: {
      hosts: options.teamRegistered
        ? [
            {
              hostId: HOST_ID,
              owner: { kind: "team", id: "team-1", name: "Acme" },
            },
          ]
        : [],
    },
  };
  state.auth = auth;
  state.sessionKey = options.sessionKey ?? "session-a";
  hostRpcRequest.mockClear();
  return { auth, requests };
}

function remoteClient(viewerId: string) {
  return renderHook(() => useA2aReviewClient(HOST_ID, viewerId));
}

function requester(client: unknown): ReviewRequester {
  return client as ReviewRequester;
}

afterEach(() => {
  state.client = null;
  state.requesterHost = null;
  state.registeredHosts = null;
  state.auth = null;
  state.sessionKey = "session-a";
  hostRpcRequest.mockClear();
  vi.restoreAllMocks();
});

describe("the team computer review client", () => {
  it.each([
    {
      name: "a local team computer",
      kind: "local" as const,
      teamRegistered: true,
    },
    {
      name: "a remote team computer",
      kind: "ssh" as const,
      teamRegistered: false,
    },
  ])(
    "sends list, read, decide and screening status for $name through sign-in",
    async ({ kind, teamRegistered }) => {
      const answerBodies = [
        {
          protocolVersion: 1,
          environmentId: ENVIRONMENT_ID,
          pendingCount: 0,
          reviews: [],
        },
        { protocolVersion: 1, environmentId: ENVIRONMENT_ID, reviews: [] },
        { protocolVersion: 1, environmentId: ENVIRONMENT_ID, results: [] },
        { protocolVersion: 1, environmentId: ENVIRONMENT_ID, results: [] },
        { protocolVersion: 1, autoAvailable: true },
      ];
      const answer = vi.fn<TestAuth["a2aReviewRequest"]>(() =>
        Promise.resolve({
          kind: "answered",
          status: 200,
          text: JSON.stringify(answerBodies.shift() ?? {}),
        }),
      );
      const { requests } = setHarness({
        kind,
        teamRegistered,
        request: answer,
      });
      const { result } = remoteClient(VIEWER_ID);
      expect(result.current.viaSignIn).toBe(true);
      const client = requester(result.current.client);

      await client.requestWithOptions(
        "a2aReview.list",
        {
          environmentId: ENVIRONMENT_ID,
          afterReviewId: null,
          limit: 50,
        },
        {},
      );
      await client.requestWithOptions(
        "a2aReview.read",
        {
          environmentId: ENVIRONMENT_ID,
          reviewIds: ["review-1"],
        },
        {},
      );
      await client.requestWithOptions(
        "a2aReview.decide",
        {
          environmentId: ENVIRONMENT_ID,
          reviewIds: ["review-1"],
          decision: "approve",
          comment: null,
        },
        {},
      );
      await client.requestWithOptions(
        "a2aReview.decide",
        {
          environmentId: ENVIRONMENT_ID,
          reviewIds: ["review-1"],
          decision: "reject",
          comment: null,
        },
        {},
      );
      await client.requestWithOptions(
        "a2aReview.screening.status",
        {
          environmentId: ENVIRONMENT_ID,
        },
        {},
      );

      expect(requests.map(({ route, userId }) => [route, userId])).toEqual([
        ["list", VIEWER_ID],
        ["read", VIEWER_ID],
        ["decide", VIEWER_ID],
        ["decide", VIEWER_ID],
        ["screening/status", VIEWER_ID],
      ]);
      expect(
        requests.every(
          ({ body }) =>
            (body as { protocolVersion?: number }).protocolVersion === 1,
        ),
      ).toBe(true);
      expect(
        requests
          .filter(({ route }) => route === "decide")
          .map(({ body }) => (body as { decision: string }).decision),
      ).toEqual(["approve", "reject"]);
      expect(hostRpcRequest).not.toHaveBeenCalled();
    },
  );

  it("turns a signed-in 403 into a refusal that the queue can latch", async () => {
    setHarness({
      kind: "ssh",
      teamRegistered: false,
      request: () =>
        Promise.resolve({ kind: "answered", status: 403, text: null }),
    });
    const { result } = remoteClient(VIEWER_ID);

    await expect(
      requester(result.current.client).requestWithOptions(
        "a2aReview.list",
        { environmentId: ENVIRONMENT_ID, afterReviewId: null, limit: 50 },
        {},
      ),
    ).resolves.toEqual({ status: "refused", reason: "not_admin" });
  });

  it("drops an answer that arrives after the viewer's verified session changes", async () => {
    let release:
      | ((answer: {
          readonly kind: "answered";
          readonly status: number;
          readonly text: string;
        }) => void)
      | undefined;
    setHarness({
      kind: "ssh",
      teamRegistered: false,
      request: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    const { result, rerender } = renderHook(
      ({ viewerId }: { readonly viewerId: string }) =>
        useA2aReviewClient(HOST_ID, viewerId),
      { initialProps: { viewerId: VIEWER_ID } },
    );
    const pending = requester(result.current.client).requestWithOptions(
      "a2aReview.list",
      { environmentId: ENVIRONMENT_ID, afterReviewId: null, limit: 50 },
      {},
    );
    if (release === undefined)
      throw new Error("the signed-in request was not held");
    state.sessionKey = "session-b";
    rerender({ viewerId: "viewer-b" });
    release({
      kind: "answered",
      status: 200,
      text: JSON.stringify({
        protocolVersion: 1,
        environmentId: ENVIRONMENT_ID,
        pendingCount: 0,
        reviews: [],
      }),
    });

    await expect(pending).rejects.toThrow("Review session changed");
  });
});
