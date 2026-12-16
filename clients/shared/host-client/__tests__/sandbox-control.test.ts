import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  removeNativeAbortHelpers,
  signalOfLastFetch,
  stubHangingFetch,
} from "../../auth/__tests__/no-native-abort-helpers";
import {
  SANDBOX_FROZEN_MESSAGE,
  cancelSandboxWakeViaHttp,
  createSandboxViaHttp,
  createStagingLinuxCandidateViaHttp,
  destroySandboxViaHttp,
  ensureSandboxAwake,
  sandboxWakeReady,
  fetchSandboxCatalogueViaHttp,
  fetchSandboxCostViaHttp,
  fetchSandboxCostsViaHttp,
  fetchSandboxViaHttp,
  fetchTraycerModelsViaHttp,
  getSandboxAutomationViaHttp,
  isSandboxAsleep,
  isSandboxFrozenInEffect,
  keepSandboxViaHttp,
  listSandboxesViaHttp,
  openSandboxAutomationViaHttp,
  patchSandboxViaHttp,
  runSandboxVerbViaHttp,
  updateSandboxVersionPolicyViaHttp,
  SANDBOX_VERB_FETCH_TIMEOUT_MS,
  SANDBOX_WAKE_TIMEOUT_DETAIL,
  WINDOWS_SANDBOX_CREATE_READY_TIMEOUT_MS,
  type EnsureSandboxAwakeDeps,
  type SandboxDialFacts,
  type SandboxVerbFetchResult,
  type SandboxWakeBudget,
  type SandboxWakeLimit,
} from "../sandbox-control";
import { sandboxSummarySchema } from "@traycer/protocol/host/sandbox-control";
import { createOpaqueRedirectResponse } from "../../test-fixtures/opaque-redirect";

const BASE = "https://server.example.test";
const BEARER = "user-jwt";
/** A request timeout the tests that do not examine it pass. */
const VERB_TIMEOUT_MS = 60_000;
const WAKE_OPERATION_ID = "550e8400-e29b-41d4-a716-446655440000";
/** The list route's own ceiling (private to the module under test). */
const LIST_TIMEOUT_MS = 10_000;
/** A real-shaped sandbox id: the server mints lowercase ULIDs. */
const ULID = "01jbz8k3m4n5p6q7r8s9t0vwxy";
/** Ids that are not one plain path segment, so no URL is built from them. */
const UNSAFE_IDS = ["", ".", "..", "a/b", "a%2Fb", "odd id"] as const;
const INVALID_ID_RESULT = {
  kind: "network-error",
  detail: "the sandbox id is not one the control plane mints",
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A control plane from before `frozenAt`, `guestConfigured` and the reason. */
const OLDER_SUMMARY_BODY = {
  id: "sbx_1",
  hostId: "host-1",
  kind: "agent",
  provider: "firecracker",
  region: "us-east",
  os: "linux",
  cpus: 2,
  memoryMb: 4096,
  diskMb: 20480,
  displayName: "build-box",
  state: "awake",
  frozen: false,
  failureCode: null,
  idleMinutes: null,
  burst: false,
  createdByHostId: null,
  createdByAgentId: null,
  createdAt: 1_791_000_000_000,
  lastTransitionAt: 1_791_000_010_000,
  lastActivityAt: null,
  destroyedAt: null,
  priceMcPerHour: { awakeMc: 120, suspendedMc: 4, stoppedMc: 2 },
};

const SUMMARY = {
  ...OLDER_SUMMARY_BODY,
  frozenAt: null,
  guestConfigured: null,
  guestConfigFailureReason: null,
  phase: null,
  routes: null,
};

function stubFetch(
  respond: (url: string, init: RequestInit) => Promise<Response>,
): Mock<typeof fetch> {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) =>
    respond(String(input), init ?? {}),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("runSandboxVerbViaHttp", () => {
  const wake = {
    ...SUMMARY,
    id: ULID,
    state: "starting",
    wakeOperationId: WAKE_OPERATION_ID,
  };

  it("opts Resume into capacity waiting and preserves the gesture", async () => {
    const fetchMock = stubFetch(async () => jsonResponse(202, {}));
    await runSandboxVerbViaHttp(
      BASE,
      BEARER,
      null,
      ULID,
      "resume",
      "open-terminal",
      VERB_TIMEOUT_MS,
      true,
    );
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      '{"gesture":"open-terminal","waitForCapacity":true}',
    );
  });

  it("opts Start in without a gesture and reads the matching wake", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(202, { sandbox: wake }),
    );
    const result = await runSandboxVerbViaHttp(
      BASE,
      BEARER,
      null,
      ULID,
      "start",
      null,
      VERB_TIMEOUT_MS,
      true,
    );
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe('{"waitForCapacity":true}');
    expect(result).toEqual({
      kind: "ok",
      settled: false,
      state: "starting",
      wakeOperationId: WAKE_OPERATION_ID,
    });
  });

  it("ignores the opt-in for suspend", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, { sandbox: SUMMARY }),
    );
    await runSandboxVerbViaHttp(
      BASE,
      BEARER,
      null,
      SUMMARY.id,
      "suspend",
      null,
      VERB_TIMEOUT_MS,
      true,
    );
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe("{}");
  });

  it("discards the state and wake id of a different sandbox", async () => {
    stubFetch(async () => jsonResponse(202, { sandbox: wake }));
    await expect(
      runSandboxVerbViaHttp(
        BASE,
        BEARER,
        null,
        "sbx_other",
        "start",
        null,
        VERB_TIMEOUT_MS,
        true,
      ),
    ).resolves.toEqual({ kind: "ok", settled: false, state: null });
  });

  it.each([
    { name: "no row", body: {}, asked: ULID },
    {
      name: "another sandbox's row",
      body: { sandbox: { ...wake, state: "stopped" } },
      asked: "sbx_other",
    },
    {
      name: "a row still moving",
      body: { sandbox: wake },
      asked: ULID,
    },
  ])(
    "does not call an opted-in Start settled on a 200 that carries $name",
    async ({ body, asked }) => {
      stubFetch(async () => jsonResponse(200, body));

      const result = await runSandboxVerbViaHttp(
        BASE,
        BEARER,
        null,
        asked,
        "start",
        null,
        VERB_TIMEOUT_MS,
        true,
      );

      expect(result).toMatchObject({ kind: "ok", settled: false });
    },
  );

  describe("a Start or Resume that did not opt in", () => {
    it.each([
      { verb: "start", state: "stopped" },
      { verb: "resume", state: "suspended" },
      { verb: "start", state: "awake" },
    ] as const)(
      "keeps a valid 200 for $verb that reads $state settled",
      async ({ verb, state }) => {
        stubFetch(async () =>
          jsonResponse(200, { sandbox: { ...SUMMARY, id: ULID, state } }),
        );

        const result = await runSandboxVerbViaHttp(
          BASE,
          BEARER,
          null,
          ULID,
          verb,
          null,
          VERB_TIMEOUT_MS,
          false,
        );

        expect(result).toMatchObject({ kind: "ok", settled: true, state });
      },
    );

    it.each([
      { name: "no row", body: {}, asked: ULID },
      { name: "a malformed row", body: { sandbox: { id: ULID } }, asked: ULID },
      {
        name: "another sandbox's row",
        body: { sandbox: { ...SUMMARY, id: ULID, state: "stopped" } },
        asked: "sbx_other",
      },
      {
        name: "a row still moving",
        body: { sandbox: { ...SUMMARY, id: ULID, state: "resuming" } },
        asked: ULID,
      },
    ])(
      "never calls a 200 that carries $name settled, for Start or Resume",
      async ({ body, asked }) => {
        for (const verb of ["start", "resume"] as const) {
          stubFetch(async () => jsonResponse(200, body));

          const result = await runSandboxVerbViaHttp(
            BASE,
            BEARER,
            null,
            asked,
            verb,
            null,
            VERB_TIMEOUT_MS,
            false,
          );

          expect(result).toMatchObject({ kind: "ok", settled: false });
        }
      },
    );
  });

  it("POSTs the verb to the sandbox's own path with the user bearer, and an empty JSON object without a gesture", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, { sandbox: SUMMARY }),
    );

    await runSandboxVerbViaHttp(
      BASE,
      BEARER,
      null,
      ULID,
      "resume",
      null,
      VERB_TIMEOUT_MS,
      false,
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`${BASE}/api/sandboxes/${ULID}/resume`);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({
      Authorization: `Bearer ${BEARER}`,
      "Content-Type": "application/json",
    });
    expect(init?.body).toBe("{}");
  });

  it("sends a gesture as the JSON body", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, { sandbox: SUMMARY }),
    );

    await runSandboxVerbViaHttp(
      BASE,
      BEARER,
      null,
      ULID,
      "resume",
      "open-terminal",
      VERB_TIMEOUT_MS,
      false,
    );

    const [, withGesture] = fetchMock.mock.calls[0];
    expect(withGesture?.body).toBe('{"gesture":"open-terminal"}');
    expect(withGesture?.headers).toMatchObject({
      "Content-Type": "application/json",
    });
  });

  it("refuses an id that is not one plain path segment before any request", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, { sandbox: SUMMARY }),
    );
    for (const id of UNSAFE_IDS) {
      expect(
        await runSandboxVerbViaHttp(
          BASE,
          BEARER,
          null,
          id,
          "resume",
          null,
          VERB_TIMEOUT_MS,
          false,
        ),
      ).toEqual(INVALID_ID_RESULT);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads 200 as settled", async () => {
    stubFetch(async () => jsonResponse(200, { sandbox: SUMMARY }));
    expect(
      await runSandboxVerbViaHttp(
        BASE,
        BEARER,
        null,
        "sbx_1",
        "suspend",
        null,
        VERB_TIMEOUT_MS,
        false,
      ),
    ).toEqual({ kind: "ok", settled: true, state: SUMMARY.state });
  });

  it("a verb's 200 carries the row's state", async () => {
    stubFetch(async () =>
      jsonResponse(200, { sandbox: { ...SUMMARY, state: "stopped" } }),
    );
    expect(
      await runSandboxVerbViaHttp(
        BASE,
        BEARER,
        null,
        "sbx_1",
        "suspend",
        null,
        VERB_TIMEOUT_MS,
        false,
      ),
    ).toEqual({ kind: "ok", settled: true, state: "stopped" });
  });

  it("a verb's 2xx with a body that does not parse still succeeds, with no state", async () => {
    stubFetch(async () => jsonResponse(200, {}));
    expect(
      await runSandboxVerbViaHttp(
        BASE,
        BEARER,
        null,
        "sbx_1",
        "suspend",
        null,
        VERB_TIMEOUT_MS,
        false,
      ),
    ).toEqual({ kind: "ok", settled: true, state: null });
  });

  it("reads 202 as ok but not settled", async () => {
    stubFetch(async () => jsonResponse(202, { sandbox: SUMMARY }));
    expect(
      await runSandboxVerbViaHttp(
        BASE,
        BEARER,
        null,
        "sbx_1",
        "suspend",
        null,
        VERB_TIMEOUT_MS,
        false,
      ),
    ).toEqual({ kind: "ok", settled: false, state: SUMMARY.state });
  });

  it("reads 402 sandbox_frozen as a typed refusal carrying the code and status", async () => {
    stubFetch(async () => jsonResponse(402, { code: "sandbox_frozen" }));
    expect(
      await runSandboxVerbViaHttp(
        BASE,
        BEARER,
        null,
        "sbx_1",
        "resume",
        null,
        VERB_TIMEOUT_MS,
        false,
      ),
    ).toEqual({
      kind: "refused",
      status: 402,
      code: "sandbox_frozen",
      reason: null,
      shortfallMc: null,
      creditSource: null,
      newRateMcPerHour: null,
      currentAwakeBurnMcPerHour: null,
      message: null,
    });
  });

  it("reads 409 sandbox_busy as a typed refusal", async () => {
    stubFetch(async () => jsonResponse(409, { code: "sandbox_busy" }));
    const result = await runSandboxVerbViaHttp(
      BASE,
      BEARER,
      null,
      "sbx_1",
      "suspend",
      null,
      VERB_TIMEOUT_MS,
      false,
    );
    expect(result).toMatchObject({
      kind: "refused",
      status: 409,
      code: "sandbox_busy",
    });
  });

  it("carries the credit gate's verdict, shortfall and burn", async () => {
    stubFetch(async () =>
      jsonResponse(402, {
        code: "insufficient_credit",
        reason: "denied",
        shortfallMc: 70,
        creditSource: "team-allowance",
        newRateMcPerHour: 120,
        currentAwakeBurnMcPerHour: 60,
      }),
    );
    expect(
      await runSandboxVerbViaHttp(
        BASE,
        BEARER,
        null,
        "sbx_1",
        "start",
        null,
        VERB_TIMEOUT_MS,
        false,
      ),
    ).toEqual({
      kind: "refused",
      status: 402,
      code: "insufficient_credit",
      reason: "denied",
      shortfallMc: 70,
      creditSource: "team-allowance",
      newRateMcPerHour: 120,
      currentAwakeBurnMcPerHour: 60,
      message: null,
    });
  });

  it("reads 401 as unauthorized", async () => {
    stubFetch(async () => jsonResponse(401, { code: "sandbox_busy" }));
    expect(
      await runSandboxVerbViaHttp(
        BASE,
        BEARER,
        null,
        "sbx_1",
        "stop",
        null,
        VERB_TIMEOUT_MS,
        false,
      ),
    ).toEqual({ kind: "unauthorized", status: 401 });
  });

  it.each([
    [
      "pod_add_admin_only",
      "Only a team admin can add an Automations sandbox for this team.",
    ],
    [
      "create_principal_mismatch",
      "This sandbox can't be created for the selected owner.",
    ],
  ])("preserves typed 403 refusal %s", async (code, message) => {
    stubFetch(async () => jsonResponse(403, { code, message }));
    expect(
      await runSandboxVerbViaHttp(
        BASE,
        BEARER,
        null,
        "sbx_1",
        "stop",
        null,
        VERB_TIMEOUT_MS,
        false,
      ),
    ).toEqual({
      kind: "refused",
      status: 403,
      code,
      reason: null,
      shortfallMc: null,
      creditSource: null,
      newRateMcPerHour: null,
      currentAwakeBurnMcPerHour: null,
      message,
    });
  });

  it("keeps an unrecognized typed 403 as unauthorized", async () => {
    stubFetch(async () => jsonResponse(403, { code: "future_refusal" }));
    expect(
      await runSandboxVerbViaHttp(
        BASE,
        BEARER,
        null,
        "sbx_1",
        "stop",
        null,
        VERB_TIMEOUT_MS,
        false,
      ),
    ).toEqual({ kind: "unauthorized" });
  });

  it("collapses an untyped 5xx and an HTML body into a network error without echoing the body", async () => {
    stubFetch(
      async () =>
        new Response("<html>secret upstream page</html>", { status: 502 }),
    );
    const result = await runSandboxVerbViaHttp(
      BASE,
      BEARER,
      null,
      "sbx_1",
      "stop",
      null,
      VERB_TIMEOUT_MS,
      false,
    );
    expect(result).toEqual({
      kind: "network-error",
      detail: "the control plane answered HTTP 502 without a typed refusal",
    });
  });

  it("collapses a transport failure into a network error that names only the error class", async () => {
    stubFetch(async () => {
      throw new TypeError("connect ECONNREFUSED 10.0.0.1");
    });
    const result = await runSandboxVerbViaHttp(
      BASE,
      BEARER,
      null,
      "sbx_1",
      "stop",
      null,
      VERB_TIMEOUT_MS,
      false,
    );
    expect(result).toEqual({
      kind: "network-error",
      detail: "the request never completed (TypeError)",
    });
  });
});

describe("cancelSandboxWakeViaHttp", () => {
  it("posts the operation id to the sandbox cancel-wake route", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, { outcome: "cancelled" }),
    );

    await expect(
      cancelSandboxWakeViaHttp(
        BASE,
        BEARER,
        "proxy-token",
        ULID,
        WAKE_OPERATION_ID,
        null,
      ),
    ).resolves.toEqual({ kind: "ok" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`${BASE}/api/sandboxes/${ULID}/cancel-wake`);
    expect(init).toMatchObject({
      method: "POST",
      body: JSON.stringify({ operationId: WAKE_OPERATION_ID }),
      headers: {
        Authorization: `Bearer ${BEARER}`,
        "Proxy-Authorization": "Bearer proxy-token",
        "Content-Type": "application/json",
      },
    });
  });

  it.each([
    ["transition conflict", 409, "sandbox_transition_conflict"],
    ["missing sandbox", 404, "sandbox_not_found"],
  ] as const)("preserves %s", async (_name, status, code) => {
    stubFetch(async () => jsonResponse(status, { code }));
    await expect(
      cancelSandboxWakeViaHttp(
        BASE,
        BEARER,
        null,
        ULID,
        WAKE_OPERATION_ID,
        null,
      ),
    ).resolves.toMatchObject({ kind: "refused", status, code });
  });

  it.each([
    [200, { outcome: "started" }],
    [202, { outcome: "cancelled" }],
  ] as const)(
    "requires a confirmed cancellation (%i)",
    async (status, body) => {
      stubFetch(async () => jsonResponse(status, body));
      await expect(
        cancelSandboxWakeViaHttp(
          BASE,
          BEARER,
          null,
          ULID,
          WAKE_OPERATION_ID,
          null,
        ),
      ).resolves.toMatchObject({ kind: "network-error" });
    },
  );

  it("rejects malformed sandbox and operation ids before making a request", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, { outcome: "cancelled" }),
    );
    for (const sandboxId of UNSAFE_IDS) {
      await expect(
        cancelSandboxWakeViaHttp(
          BASE,
          BEARER,
          null,
          sandboxId,
          WAKE_OPERATION_ID,
          null,
        ),
      ).resolves.toMatchObject({ kind: "network-error" });
    }
    for (const invalidOperationId of ["", "not-a-uuid", "../unsafe"]) {
      await expect(
        cancelSandboxWakeViaHttp(
          BASE,
          BEARER,
          null,
          ULID,
          invalidOperationId,
          null,
        ),
      ).resolves.toMatchObject({ kind: "network-error" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("updateSandboxVersionPolicyViaHttp", () => {
  it("PATCHes the sandbox route, omits undefined fields, and reads the stored policy", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, {
        sandboxId: ULID,
        hostId: "host-1",
        updatePolicy: "manual",
        desiredVersion: "1.4.0",
      }),
    );

    const result = await updateSandboxVersionPolicyViaHttp(
      BASE,
      BEARER,
      null,
      ULID,
      { updatePolicy: "manual", desiredVersion: undefined, force: undefined },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `${BASE}/api/sandboxes/${ULID}/update-policy`,
    );
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      method: "PATCH",
      body: '{"updatePolicy":"manual"}',
    });
    expect(result).toEqual({
      kind: "ok",
      result: {
        hostId: "host-1",
        updatePolicy: "manual",
        desiredVersion: "1.4.0",
      },
    });
  });

  it("classifies the typed missing-sandbox refusal and malformed success", async () => {
    stubFetch(async () => jsonResponse(404, { code: "sandbox_not_found" }));
    expect(
      await updateSandboxVersionPolicyViaHttp(BASE, BEARER, null, ULID, {
        updatePolicy: "manual",
        desiredVersion: undefined,
        force: undefined,
      }),
    ).toMatchObject({
      kind: "refused",
      status: 404,
      code: "sandbox_not_found",
    });

    stubFetch(async () => jsonResponse(200, {}));
    expect(
      await updateSandboxVersionPolicyViaHttp(BASE, BEARER, null, ULID, {
        updatePolicy: "manual",
        desiredVersion: undefined,
        force: undefined,
      }),
    ).toEqual({
      kind: "network-error",
      detail: "the control plane's update-policy answer did not parse",
    });
  });

  it("refuses an invalid sandbox id without making a request", async () => {
    const fetchMock = stubFetch(async () => jsonResponse(200, {}));
    const result = await updateSandboxVersionPolicyViaHttp(
      BASE,
      BEARER,
      null,
      "a/b",
      { updatePolicy: "manual", desiredVersion: undefined, force: undefined },
    );

    expect(result).toEqual(INVALID_ID_RESULT);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("runSandboxVerbViaHttp request deadline", () => {
  const TIMEOUT_DETAIL = {
    kind: "network-error",
    detail: "the request never completed (TimeoutError)",
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("exports the ceiling at the 370 s the card's verbs wait", () => {
    expect(SANDBOX_VERB_FETCH_TIMEOUT_MS).toBe(370_000);
  });

  it("aborts the request at the timeout it was passed, and reads the abort as a network error", async () => {
    const fetchMock = stubHangingFetch();

    const pending = runSandboxVerbViaHttp(
      BASE,
      BEARER,
      null,
      "sbx_1",
      "resume",
      null,
      120_000,
      false,
    );
    const signal = signalOfLastFetch(fetchMock);

    await vi.advanceTimersByTimeAsync(119_999);
    expect(signal.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(signal.aborted).toBe(true);
    expect(await pending).toEqual(TIMEOUT_DETAIL);
  });

  it("keeps a timeout that is exactly the ceiling, and caps one above it", async () => {
    for (const requested of [
      SANDBOX_VERB_FETCH_TIMEOUT_MS,
      SANDBOX_VERB_FETCH_TIMEOUT_MS + 1,
      1_000_000,
    ]) {
      const fetchMock = stubHangingFetch();
      const pending = runSandboxVerbViaHttp(
        BASE,
        BEARER,
        null,
        "sbx_1",
        "resume",
        null,
        requested,
        false,
      );
      const signal = signalOfLastFetch(fetchMock);

      await vi.advanceTimersByTimeAsync(SANDBOX_VERB_FETCH_TIMEOUT_MS - 1);
      expect(signal.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      expect(signal.aborted).toBe(true);
      expect(await pending).toEqual(TIMEOUT_DETAIL);
    }
  });

  it("treats a negative timeout as already spent rather than throwing", async () => {
    const fetchMock = stubHangingFetch();

    const pending = runSandboxVerbViaHttp(
      BASE,
      BEARER,
      null,
      "sbx_1",
      "resume",
      null,
      -5_000,
      false,
    );
    const signal = signalOfLastFetch(fetchMock);

    await vi.advanceTimersByTimeAsync(0);
    expect(signal.aborted).toBe(true);
    expect(await pending).toEqual(TIMEOUT_DETAIL);
  });

  it("still lets a prompt answer through under a negative timeout", async () => {
    stubFetch(async () => jsonResponse(200, { sandbox: SUMMARY }));

    await expect(
      runSandboxVerbViaHttp(
        BASE,
        BEARER,
        null,
        "sbx_1",
        "resume",
        null,
        -5_000,
        false,
      ),
    ).resolves.toEqual({ kind: "ok", settled: true, state: SUMMARY.state });
  });

  it("leaves no timer behind once the request has answered", async () => {
    stubFetch(async () => jsonResponse(200, { sandbox: SUMMARY }));

    await runSandboxVerbViaHttp(
      BASE,
      BEARER,
      null,
      "sbx_1",
      "resume",
      null,
      120_000,
      false,
    );

    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("on a WebView without AbortSignal.timeout or AbortSignal.any (iOS 15.5)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    removeNativeAbortHelpers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("still makes the request", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, { sandboxes: [] }),
    );

    await listSandboxesViaHttp(BASE, BEARER, null);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("aborts a request that never answers once the site's timeout passes, and resolves to a network error", async () => {
    const fetchMock = stubHangingFetch();

    const pending = listSandboxesViaHttp(BASE, BEARER, null);
    const signal = signalOfLastFetch(fetchMock);
    expect(signal.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(LIST_TIMEOUT_MS);

    expect(signal.aborted).toBe(true);
    expect(await pending).toEqual({
      kind: "network-error",
      detail: "the request never completed (TimeoutError)",
    });
  });

  it("runs a lifecycle verb through the same call: the request is made and its deadline fires", async () => {
    const fetchMock = stubHangingFetch();

    const pending = runSandboxVerbViaHttp(
      BASE,
      BEARER,
      null,
      "sbx_1",
      "resume",
      null,
      30_000,
      false,
    );
    const signal = signalOfLastFetch(fetchMock);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(30_000);

    expect(signal.aborted).toBe(true);
    expect(await pending).toEqual({
      kind: "network-error",
      detail: "the request never completed (TimeoutError)",
    });
  });
});

describe("sandbox control calls on a fetch that ignores its signal", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A 200 whose body read never settles, with the read observable. */
  function stalledBodyResponse(): {
    readonly response: Response;
    readonly text: Mock<() => Promise<string>>;
  } {
    const response = new Response(null, { status: 200 });
    const text = vi
      .spyOn(response, "text")
      .mockImplementation(() => new Promise<string>(() => undefined));
    return { response, text };
  }

  it("settles at the deadline as a network error, and a late answer is never read", async () => {
    // Like CapacitorHttp's patched fetch: the signal is dropped, so only the
    // test can settle the request.
    let answer: (response: Response) => void = () => undefined;
    const fetchMock = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    let settled = false;

    const pending = listSandboxesViaHttp(BASE, BEARER, null);
    void pending.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(LIST_TIMEOUT_MS - 1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect(await pending).toEqual({
      kind: "network-error",
      detail: "the request never completed (TimeoutError)",
    });

    const late = stalledBodyResponse();
    answer(late.response);
    await vi.advanceTimersByTimeAsync(0);
    expect(late.text).not.toHaveBeenCalled();
  });

  // A body that never arrives is the request not completing, whatever the
  // status said: every call answers the network error a stalled fetch does.
  it.each([
    {
      name: "listSandboxesViaHttp",
      call: () => listSandboxesViaHttp(BASE, BEARER, null),
    },
    {
      name: "runSandboxVerbViaHttp",
      call: () =>
        runSandboxVerbViaHttp(
          BASE,
          BEARER,
          null,
          "sbx_1",
          "resume",
          null,
          LIST_TIMEOUT_MS,
          false,
        ),
    },
    {
      name: "cancelSandboxWakeViaHttp",
      call: () =>
        cancelSandboxWakeViaHttp(
          BASE,
          BEARER,
          null,
          ULID,
          WAKE_OPERATION_ID,
          null,
        ),
    },
    {
      name: "keepSandboxViaHttp",
      call: () => keepSandboxViaHttp(BASE, BEARER, null, "sbx_1"),
    },
  ])(
    "$name: a 200 whose body never arrives settles at the deadline as a network error",
    async ({ call }) => {
      const stalled = stalledBodyResponse();
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async () => stalled.response),
      );
      let settled = false;

      const pending = call();
      void pending.then(() => {
        settled = true;
      });

      await vi.advanceTimersByTimeAsync(LIST_TIMEOUT_MS - 1);
      expect(stalled.text).toHaveBeenCalledTimes(1);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      expect(await pending).toEqual({
        kind: "network-error",
        detail: "the request never completed (TimeoutError)",
      });
    },
  );
});

describe("destroySandboxViaHttp", () => {
  it("sends the idle-only precondition and preserves the typed CAS conflict", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(409, {
        code: "sandbox_transition_conflict",
        sandboxId: "sbx_1",
        state: "awake",
      }),
    );
    expect(
      await destroySandboxViaHttp(BASE, BEARER, null, "sbx_1", true),
    ).toMatchObject({
      kind: "refused",
      status: 409,
      code: "sandbox_transition_conflict",
    });
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      `${BASE}/api/sandboxes/sbx_1?onlyIfIdle=true`,
    );
  });

  it("DELETEs the sandbox with an empty JSON object and reads 200 as settled, 202 as still destroying", async () => {
    const fetchMock = stubFetch(async () => jsonResponse(200, {}));
    expect(
      await destroySandboxViaHttp(BASE, BEARER, null, "sbx_1", false),
    ).toEqual({
      kind: "ok",
      settled: true,
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`${BASE}/api/sandboxes/sbx_1`);
    expect(init?.method).toBe("DELETE");
    expect(init?.headers).toMatchObject({
      "Content-Type": "application/json",
    });
    expect(init?.body).toBe("{}");

    stubFetch(async () => jsonResponse(202, {}));
    expect(
      await destroySandboxViaHttp(BASE, BEARER, null, "sbx_1", false),
    ).toEqual({
      kind: "ok",
      settled: false,
    });
  });

  it("refuses an id that is not one plain path segment before any request", async () => {
    // An empty id would otherwise DELETE the collection.
    const fetchMock = stubFetch(async () => jsonResponse(200, {}));
    for (const id of UNSAFE_IDS) {
      expect(
        await destroySandboxViaHttp(BASE, BEARER, null, id, false),
      ).toEqual(INVALID_ID_RESULT);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("hands a 404 sandbox_not_found to the caller as a typed refusal", async () => {
    stubFetch(async () => jsonResponse(404, { code: "sandbox_not_found" }));
    expect(
      await destroySandboxViaHttp(BASE, BEARER, null, "sbx_1", false),
    ).toMatchObject({
      kind: "refused",
      status: 404,
      code: "sandbox_not_found",
    });
  });
});

describe("patchSandboxViaHttp", () => {
  it("PATCHes the sandbox with the request as its body", async () => {
    const fetchMock = stubFetch(async () => jsonResponse(200, {}));
    const request = {
      displayName: null,
      idleMinutes: 45,
      destroyAfterRestingMinutes: 0,
    };
    expect(
      await patchSandboxViaHttp(BASE, BEARER, null, "sbx_1", request),
    ).toEqual({
      kind: "ok",
      settled: true,
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`${BASE}/api/sandboxes/sbx_1`);
    expect(init?.method).toBe("PATCH");
    expect(JSON.parse(String(init?.body))).toEqual(request);
  });

  it("refuses an id that is not one plain path segment before any request", async () => {
    const fetchMock = stubFetch(async () => jsonResponse(200, {}));
    for (const id of UNSAFE_IDS) {
      expect(
        await patchSandboxViaHttp(BASE, BEARER, null, id, {
          displayName: "x",
          idleMinutes: null,
          destroyAfterRestingMinutes: null,
        }),
      ).toEqual(INVALID_ID_RESULT);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("keepSandboxViaHttp", () => {
  it("POSTs an empty JSON object to the sandbox's keep route", async () => {
    const fetchMock = stubFetch(async () => jsonResponse(200, {}));
    expect(await keepSandboxViaHttp(BASE, BEARER, null, "sbx_1")).toEqual({
      kind: "ok",
      settled: true,
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`${BASE}/api/sandboxes/sbx_1/keep`);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({
      "Content-Type": "application/json",
    });
    expect(init?.body).toBe("{}");
  });

  it("hands a 404 sandbox_not_found, a keep that lost to the idle timer, to the caller", async () => {
    stubFetch(async () => jsonResponse(404, { code: "sandbox_not_found" }));
    expect(await keepSandboxViaHttp(BASE, BEARER, null, "sbx_1")).toMatchObject(
      {
        kind: "refused",
        status: 404,
        code: "sandbox_not_found",
      },
    );
  });

  it("refuses an id that is not one plain path segment before any request", async () => {
    const fetchMock = stubFetch(async () => jsonResponse(200, {}));
    for (const id of UNSAFE_IDS) {
      expect(await keepSandboxViaHttp(BASE, BEARER, null, id)).toEqual(
        INVALID_ID_RESULT,
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("fetchSandboxViaHttp", () => {
  const operation = {
    at: 1_791_000_020_000,
    fromState: "awake",
    state: "destroyed",
    cause: "burst-idle",
    outcomeCause: "burst-idle",
    outcomeDetail: null,
    actor: null,
    gesture: null,
  };
  const destroyed = {
    ...SUMMARY,
    state: "destroyed",
    idleMinutes: 45,
    operation,
  };

  it("rejects a response naming another sandbox", async () => {
    stubFetch(async () => jsonResponse(200, { sandbox: destroyed }));
    await expect(
      fetchSandboxViaHttp(BASE, BEARER, null, ULID),
    ).resolves.toMatchObject({ kind: "network-error" });
  });

  it("keeps cancellation on list rows with and without operation details", async () => {
    const cancelled = {
      ...SUMMARY,
      state: "stopped",
      wakeOperationId: WAKE_OPERATION_ID,
      failureCode: "capacity-wait-cancelled",
    };
    const terminal = {
      ...operation,
      cause: "start",
      fromState: "starting",
      state: "stopped",
      outcomeCause: "failure",
      outcomeDetail: cancelled.failureCode,
    };
    stubFetch(async () =>
      jsonResponse(200, {
        sandboxes: [cancelled, { ...cancelled, id: ULID, operation: terminal }],
      }),
    );
    await expect(
      listSandboxesViaHttp(BASE, BEARER, null),
    ).resolves.toMatchObject({
      kind: "ok",
      response: {
        sandboxes: [
          { failureCode: cancelled.failureCode, operation: null },
          { failureCode: cancelled.failureCode, operation: terminal },
        ],
      },
    });
  });

  it("reads a 200 destroyed row, operation included, from GET /api/sandboxes/:id", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, { sandbox: destroyed }),
    );
    const result = await fetchSandboxViaHttp(BASE, BEARER, null, "sbx_1");
    expect(result).toMatchObject({
      kind: "ok",
      sandbox: { state: "destroyed", idleMinutes: 45, operation },
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`${BASE}/api/sandboxes/sbx_1`);
    expect(init?.method).toBe("GET");
  });

  it("hands a 404 sandbox_not_found to the caller as a typed refusal", async () => {
    stubFetch(async () => jsonResponse(404, { code: "sandbox_not_found" }));
    expect(
      await fetchSandboxViaHttp(BASE, BEARER, null, "sbx_1"),
    ).toMatchObject({
      kind: "refused",
      status: 404,
      code: "sandbox_not_found",
    });
  });

  it("refuses an id that is not one plain path segment before any request", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, { sandbox: SUMMARY }),
    );
    for (const id of UNSAFE_IDS) {
      expect(await fetchSandboxViaHttp(BASE, BEARER, null, id)).toEqual(
        INVALID_ID_RESULT,
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("fetchSandboxCostsViaHttp", () => {
  const COSTS = {
    sandboxes: [
      {
        sandboxId: "sbx_1",
        currentRateMillicreditsPerHour: 120,
        state: "awake",
        frozen: false,
        charged: {
          computeMillicredits: 10,
          storageMillicredits: 2,
          sinceCreatedAt: 1_791_000_000_000,
        },
        pendingMillicredits: 0,
        segments: [],
      },
    ],
    awakeBurnMillicreditsPerHour: 120,
  };

  it("parses the user's cost view", async () => {
    const fetchMock = stubFetch(async () => jsonResponse(200, COSTS));
    const result = await fetchSandboxCostsViaHttp(BASE, BEARER, null);
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      `${BASE}/api/sandboxes/cost`,
    );
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.costs.awakeBurnMillicreditsPerHour).toBe(120);
    }
  });

  it("keeps a row's kept-files amount, and reads an absent or unreadable one as null without losing the list", async () => {
    const row = COSTS.sandboxes[0];
    stubFetch(async () =>
      jsonResponse(200, {
        ...COSTS,
        sandboxes: [
          { ...row, sandboxId: "sbx_kept", keptFilesMillicredits: 1_221 },
          { ...row, sandboxId: "sbx_older" },
          { ...row, sandboxId: "sbx_text", keptFilesMillicredits: "1221" },
          { ...row, sandboxId: "sbx_negative", keptFilesMillicredits: -1 },
        ],
      }),
    );
    const result = await fetchSandboxCostsViaHttp(BASE, BEARER, null);
    if (result.kind !== "ok") throw new Error("expected ok");
    expect(
      result.costs.sandboxes.map((cost) => [
        cost.sandboxId,
        cost.keptFilesMillicredits,
      ]),
    ).toEqual([
      ["sbx_kept", 1_221],
      ["sbx_older", null],
      ["sbx_text", null],
      ["sbx_negative", null],
    ]);
  });

  it("keeps the kept-files amount on one sandbox's own cost", async () => {
    stubFetch(async () =>
      jsonResponse(200, {
        ...COSTS.sandboxes[0],
        keptFilesMillicredits: 1_221,
      }),
    );
    const result = await fetchSandboxCostViaHttp(BASE, BEARER, null, "sbx_1");
    if (result.kind !== "ok") throw new Error("expected ok");
    expect(result.cost.keptFilesMillicredits).toBe(1_221);
  });

  it("answers a parse failure as a network error, never a zero burn", async () => {
    stubFetch(async () =>
      jsonResponse(200, {
        sandboxes: [],
        awakeBurnMillicreditsPerHour: "lots",
      }),
    );
    expect(await fetchSandboxCostsViaHttp(BASE, BEARER, null)).toEqual({
      kind: "network-error",
      detail: "the sandbox cost did not match the contract",
    });
  });
});

describe("fetchTraycerModelsViaHttp", () => {
  it("groups a row under its maker and keeps the provider for the rest", async () => {
    stubFetch(async () =>
      jsonResponse(200, [
        { id: "kimi-k3", provider: "openrouter", vendor: "Moonshot AI" },
        { id: "glm-5.2", provider: "openrouter", vendor: null },
      ]),
    );
    const result = await fetchTraycerModelsViaHttp(BASE, BEARER, null);
    if (result.kind !== "ok") throw new Error("expected ok");
    expect(result.models.map((model) => model.metadata)).toEqual([
      {
        openCodeProviderId: "moonshot-ai",
        openCodeProviderLabel: "Moonshot AI",
      },
      { openCodeProviderId: "openrouter", openCodeProviderLabel: "OpenRouter" },
    ]);
  });
});

describe("the other sandbox routes parse or fail the same way", () => {
  it("list: a body that is not the contract is a network error", async () => {
    stubFetch(async () => jsonResponse(200, { sandboxes: [{ id: "" }] }));
    expect(await listSandboxesViaHttp(BASE, BEARER, null)).toEqual({
      kind: "network-error",
      detail: "the sandbox list did not match the contract",
    });
  });

  it("list: parses rows and defaults the three newer fields", async () => {
    stubFetch(async () =>
      jsonResponse(200, { sandboxes: [OLDER_SUMMARY_BODY] }),
    );
    const result = await listSandboxesViaHttp(BASE, BEARER, null);
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.response.sandboxes[0]?.frozenAt).toBeNull();
    }
  });

  it.each([
    {
      environmentId: null,
      diskMb: null,
      expectedEnvironment: "",
      expectedDisk: "",
    },
    {
      environmentId: "env-team",
      diskMb: 40960,
      expectedEnvironment: "env-team",
      expectedDisk: "40960",
    },
  ])(
    "catalogue: sends the exact contextual GET dimensions",
    async ({ environmentId, diskMb, expectedEnvironment, expectedDisk }) => {
      let sent: URL | null = null;
      stubFetch(async (url) => {
        sent = new URL(url);
        return jsonResponse(200, { providers: [] });
      });
      await fetchSandboxCatalogueViaHttp(BASE, BEARER, null, {
        environmentId,
        os: "linux",
        cpus: 2,
        memoryMb: 4096,
        diskMb,
        region: "us-east",
      });
      expect(
        sent === null ? null : Object.fromEntries(new URL(sent).searchParams),
      ).toEqual({
        environmentId: expectedEnvironment,
        os: "linux",
        cpus: "2",
        memoryMb: "4096",
        diskMb: expectedDisk,
        region: "us-east",
      });
    },
  );

  it("catalogue: a body that is not the contract is a network error", async () => {
    stubFetch(async () => jsonResponse(200, { providers: "none" }));
    expect(
      await fetchSandboxCatalogueViaHttp(BASE, BEARER, null, null),
    ).toEqual({
      kind: "network-error",
      detail: "the sandbox catalogue did not match the contract",
    });
  });

  describe("staging Linux candidate create", () => {
    const server = "https://server.dev.traycer.ai";
    const proof = ["e30", "A".repeat(86), "B".repeat(4412)].join(".");
    const request = {
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      diskMb: 51200,
      region: "us-west1",
      displayName: "check",
      burst: true,
      environmentId: "personal",
      clientRequestId: "request",
      createdByTaskId: "task",
      idleMinutes: null,
      destroyAfterRestingMinutes: null,
      createdByAgentId: null,
      createdByHostId: null,
    } as const;
    const response = {
      sandboxId: SUMMARY.id,
      hostId: SUMMARY.hostId,
      sandbox: SUMMARY,
    };

    it("sends a private approval only on the staging POST and refuses a replay", async () => {
      let status = 202;
      const send = stubFetch(async () => jsonResponse(status, response));
      const submit = () =>
        createStagingLinuxCandidateViaHttp(
          server,
          BEARER,
          "proxy",
          request,
          proof,
        );
      expect((await submit()).kind).toBe("ok");
      expect(send.mock.calls[0][0]).toBe(server + "/api/sandboxes");
      expect(send.mock.calls[0][1]).toMatchObject({
        method: "POST",
        redirect: "manual",
        body: JSON.stringify(request),
        headers: {
          "Proxy-Authorization": "Bearer proxy",
          Authorization: "Bearer " + BEARER,
          "x-traycer-sandbox-candidate-proof": proof,
        },
      });
      status = 200;
      expect((await submit()).kind).toBe("replayed");
      expect(
        (await createSandboxViaHttp(server, BEARER, "proxy", request)).kind,
      ).toBe("ok");
      expect(send.mock.calls[2][1]?.headers).not.toHaveProperty(
        "x-traycer-sandbox-candidate-proof",
      );
      expect(send).toHaveBeenCalledTimes(3);
    });

    it("never sends an unbound request or falls back to default creation", async () => {
      const send = stubFetch(async () => jsonResponse(202, response));
      for (const [base, proxy, body, approval] of [
        [BASE, "proxy", request, proof],
        [server, "", request, proof],
        [server, "proxy", { ...request, burst: false }, proof],
        [server, "proxy", { ...request, createdByTaskId: null }, proof],
        [server, "proxy", request, ""],
        [server, "proxy", request, proof + "\n"],
      ] as const) {
        expect(
          (
            await createStagingLinuxCandidateViaHttp(
              base,
              BEARER,
              proxy,
              body,
              approval,
            )
          ).kind,
        ).toBe("network-error");
      }
      expect(send).not.toHaveBeenCalled();
    });
  });

  it("create: sends the body as JSON and reads a typed shape refusal", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(400, {
        code: "shape_not_offered",
        reason: "cpus-out-of-range",
      }),
    );
    const result = await createSandboxViaHttp(BASE, BEARER, null, {
      os: "linux",
      cpus: 64,
      memoryMb: 4096,
      diskMb: null,
      region: null,
      displayName: "big",
      idleMinutes: null,
      burst: false,
      createdByHostId: null,
      createdByAgentId: null,
      environmentId: null,
      destroyAfterRestingMinutes: null,
      createdByTaskId: null,
      clientRequestId: null,
    });
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({
      "Content-Type": "application/json",
    });
    expect(result).toMatchObject({
      kind: "refused",
      status: 400,
      code: "shape_not_offered",
      reason: "cpus-out-of-range",
    });
  });

  it("create: retains the failure code and row identity on a failed provider create", async () => {
    stubFetch(async () =>
      jsonResponse(502, {
        code: "provider_failed",
        failureCode: "firecracker-no-capacity",
        sandboxId: "01jbz8k3m4n5p6q7r8s9t0vwxy",
        hostId: "host-created",
      }),
    );

    const result = await createSandboxViaHttp(BASE, BEARER, null, {
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      diskMb: null,
      region: "us-east",
      displayName: "build-box",
      idleMinutes: 30,
      burst: false,
      createdByHostId: null,
      createdByAgentId: null,
      environmentId: null,
      destroyAfterRestingMinutes: 4_320,
      createdByTaskId: null,
      clientRequestId: "request-1",
    });

    expect(result).toMatchObject({
      kind: "refused",
      status: 502,
      code: "provider_failed",
      failureCode: "firecracker-no-capacity",
      createdSandbox: {
        sandboxId: "01jbz8k3m4n5p6q7r8s9t0vwxy",
        hostId: "host-created",
      },
    });
  });
});

describe("getSandboxAutomationViaHttp", () => {
  it("GETs the automation route with the user bearer and parses the body", async () => {
    const automationRow = { ...SUMMARY, kind: "automation" };
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, { available: true, sandbox: automationRow }),
    );
    const result = await getSandboxAutomationViaHttp(BASE, BEARER, null, null);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`${BASE}/api/sandboxes/automation`);
    expect(init?.method).toBe("GET");
    expect(init?.headers).toMatchObject({ Authorization: `Bearer ${BEARER}` });
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.automation.available).toBe(true);
      expect(result.automation.sandbox?.kind).toBe("automation");
    }
  });

  it("sends no environmentId for the caller's own host", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, { available: true, sandbox: null }),
    );
    await getSandboxAutomationViaHttp(BASE, BEARER, null, null);
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe("/api/sandboxes/automation");
    expect(url.searchParams.has("environmentId")).toBe(false);
    expect(url.search).toBe("");
  });

  it("sends the team's environmentId as a query parameter", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, { available: true, sandbox: null }),
    );
    await getSandboxAutomationViaHttp(BASE, BEARER, null, "env_team 1");
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe("/api/sandboxes/automation");
    expect(url.searchParams.get("environmentId")).toBe("env_team 1");
    expect(fetchMock.mock.calls[0][1]?.method).toBe("GET");
  });

  it("reads a body with no pods as an empty pod list", async () => {
    stubFetch(async () =>
      jsonResponse(200, { available: true, sandbox: null }),
    );
    const result = await getSandboxAutomationViaHttp(BASE, BEARER, null, null);
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.automation.pods).toEqual([]);
  });

  it("parses a team's pod list", async () => {
    const pod = { ...SUMMARY, kind: "automation" };
    stubFetch(async () =>
      jsonResponse(200, {
        available: true,
        sandbox: null,
        pods: [{ sandbox: pod, ordinal: 2, liveShells: 3, headroom: 5 }],
      }),
    );
    const result = await getSandboxAutomationViaHttp(
      BASE,
      BEARER,
      null,
      "env_1",
    );
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.automation.pods).toHaveLength(1);
      expect(result.automation.pods[0].ordinal).toBe(2);
      expect(result.automation.pods[0].liveShells).toBe(3);
      expect(result.automation.pods[0].headroom).toBe(5);
      expect(result.automation.pods[0].sandbox.kind).toBe("automation");
    }
  });

  it("reads available with no row", async () => {
    stubFetch(async () =>
      jsonResponse(200, { available: true, sandbox: null }),
    );
    expect(await getSandboxAutomationViaHttp(BASE, BEARER, null, null)).toEqual(
      {
        kind: "ok",
        automation: { available: true, sandbox: null, pods: [] },
      },
    );
  });

  it("reads a typed sandbox_not_found 404 as not available, never a failure", async () => {
    stubFetch(async () => jsonResponse(404, { code: "sandbox_not_found" }));
    expect(await getSandboxAutomationViaHttp(BASE, BEARER, null, null)).toEqual(
      {
        kind: "ok",
        automation: { available: false, sandbox: null, pods: [] },
      },
    );
  });

  it("reads a bare 404 as not available", async () => {
    stubFetch(async () => new Response("Not Found", { status: 404 }));
    expect(await getSandboxAutomationViaHttp(BASE, BEARER, null, null)).toEqual(
      {
        kind: "ok",
        automation: { available: false, sandbox: null, pods: [] },
      },
    );
  });

  it("maps 401 and 403 to unauthorized", async () => {
    for (const status of [401, 403]) {
      stubFetch(async () => jsonResponse(status, {}));
      expect(
        await getSandboxAutomationViaHttp(BASE, BEARER, null, null),
      ).toEqual(
        status === 401
          ? { kind: "unauthorized", status: 401 }
          : { kind: "unauthorized" },
      );
    }
  });

  it("reads a malformed body as a network error", async () => {
    stubFetch(async () => jsonResponse(200, { available: "yes" }));
    expect(await getSandboxAutomationViaHttp(BASE, BEARER, null, null)).toEqual(
      {
        kind: "network-error",
        detail: "the Automations read did not match the contract",
      },
    );
  });
});

describe("openSandboxAutomationViaHttp", () => {
  const row = { ...SUMMARY, kind: "automation" };

  it("POSTs an empty JSON object when no pod is named; 200 is settled", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, { sandbox: row }),
    );
    const result = await openSandboxAutomationViaHttp(BASE, BEARER, null, null);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`${BASE}/api/sandboxes/automation`);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({
      "Content-Type": "application/json",
    });
    expect(init?.body).toBe("{}");
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.settled).toBe(true);
  });

  it("POSTs the team's environment and the pod's ordinal as the JSON body", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, { sandbox: row }),
    );
    const result = await openSandboxAutomationViaHttp(BASE, BEARER, null, {
      environmentId: "env_team",
      ordinal: 2,
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`${BASE}/api/sandboxes/automation`);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({
      Authorization: `Bearer ${BEARER}`,
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      environmentId: "env_team",
      ordinal: 2,
    });
    expect(result.kind).toBe("ok");
  });

  it("sends a null ordinal as null, so the server picks the pod", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, { sandbox: row }),
    );
    await openSandboxAutomationViaHttp(BASE, BEARER, null, {
      environmentId: "env_team",
      ordinal: null,
    });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      environmentId: "env_team",
      ordinal: null,
    });
  });

  it("carries a 409 team_pods_full refusal's message verbatim", async () => {
    stubFetch(async () =>
      jsonResponse(409, {
        code: "team_pods_full",
        message: "Every pod of Alpha is full. Ask an admin to add one.",
      }),
    );
    expect(
      await openSandboxAutomationViaHttp(BASE, BEARER, null, {
        environmentId: "env_team",
        ordinal: null,
      }),
    ).toEqual({
      kind: "refused",
      status: 409,
      code: "team_pods_full",
      reason: null,
      shortfallMc: null,
      creditSource: null,
      newRateMcPerHour: null,
      currentAwakeBurnMcPerHour: null,
      message: "Every pod of Alpha is full. Ask an admin to add one.",
    });
  });

  it("carries a null message for a refusal that sends none", async () => {
    stubFetch(async () => jsonResponse(409, { code: "team_pods_full" }));
    expect(
      await openSandboxAutomationViaHttp(BASE, BEARER, null, {
        environmentId: "env_team",
        ordinal: null,
      }),
    ).toMatchObject({ kind: "refused", code: "team_pods_full", message: null });
  });

  it("reads 202 as not yet settled", async () => {
    stubFetch(async () => jsonResponse(202, { sandbox: row }));
    const result = await openSandboxAutomationViaHttp(BASE, BEARER, null, null);
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.settled).toBe(false);
  });

  it("reads 409, 502 and 503 typed bodies as refused", async () => {
    for (const status of [409, 502, 503]) {
      stubFetch(async () =>
        jsonResponse(status, { code: "verb_not_available" }),
      );
      expect(
        await openSandboxAutomationViaHttp(BASE, BEARER, null, null),
      ).toMatchObject({
        kind: "refused",
        status,
      });
    }
  });
});

describe("isSandboxFrozenInEffect", () => {
  it("lets a terminal state win over the stored frozen flag", () => {
    for (const state of ["destroying", "destroyed", "failed"] as const) {
      expect(isSandboxFrozenInEffect(state, true)).toBe(false);
    }
  });

  it("keeps a stored frozen flag in effect for every other state, and for an unknown one", () => {
    for (const state of [
      "creating",
      "awake",
      "suspending",
      "suspended",
      "resuming",
      "stopping",
      "stopped",
      "starting",
      "released",
      null,
    ] as const) {
      expect(isSandboxFrozenInEffect(state, true)).toBe(true);
    }
  });

  it("is never in effect for a row that is not frozen", () => {
    for (const state of [
      "awake",
      "suspended",
      "stopped",
      "destroyed",
      null,
    ] as const) {
      expect(isSandboxFrozenInEffect(state, false)).toBe(false);
    }
  });
});

describe("isSandboxAsleep", () => {
  it("is true for a sandbox suspended, stopped or released, or on its way there", () => {
    for (const state of [
      "suspending",
      "suspended",
      "stopping",
      "stopped",
      "released",
    ] as const) {
      expect(isSandboxAsleep(state)).toBe(true);
    }
  });

  it("is false for a sandbox that is up, coming up, gone or unknown", () => {
    for (const state of [
      "creating",
      "awake",
      "resuming",
      "starting",
      "destroying",
      "destroyed",
      "failed",
      null,
    ] as const) {
      expect(isSandboxAsleep(state)).toBe(false);
    }
  });
});

describe("ensureSandboxAwake", () => {
  /**
   * A budget the test spends by hand. `start` records the budget's length and
   * `cancel` how often the wake released it.
   */
  function controlledBudget(): {
    readonly budget: SandboxWakeBudget;
    readonly cancel: Mock<() => void>;
    readonly start: Mock<(ms: number) => SandboxWakeBudget>;
    spend(): void;
  } {
    let spend: () => void = () => undefined;
    const elapsed = new Promise<void>((resolve) => {
      spend = resolve;
    });
    const cancel = vi.fn<() => void>();
    const budget: SandboxWakeBudget = { elapsed, cancel };
    const start = vi.fn<(ms: number) => SandboxWakeBudget>(() => budget);
    return { budget, cancel, start, spend: () => spend() };
  }

  function deps(input: {
    readonly initial: SandboxDialFacts;
    readonly wake: EnsureSandboxAwakeDeps["wake"];
    readonly reads: readonly (SandboxDialFacts | null | undefined)[];
  }): EnsureSandboxAwakeDeps & { readonly clock: { t: number } } {
    const clock = { t: 0 };
    let read = 0;
    return {
      clock,
      initiator: "user",
      initial: input.initial,
      wake: input.wake,
      readFacts: async () => {
        const facts = input.reads[Math.min(read, input.reads.length - 1)];
        read += 1;
        return facts;
      },
      sleep: async (ms: number) => {
        clock.t += ms;
      },
      pollIntervalMs: 1_000,
      // A budget that never runs out on its own: the clock-driven deadline
      // is what ends a wake unless a test hands in a spendable one.
      limit: budgetLimit(clock, () => ({
        elapsed: new Promise<void>(() => undefined),
        cancel: () => undefined,
      })),
    };
  }

  function budgetLimit(
    clock: { readonly t: number },
    startBudget: (ms: number) => SandboxWakeBudget,
  ): SandboxWakeLimit {
    return {
      kind: "budget",
      timeoutMs: 5_000,
      now: () => clock.t,
      startBudget,
    };
  }

  /** The same wake, on a budget the test controls. */
  function withBudget(
    base: EnsureSandboxAwakeDeps & { readonly clock: { t: number } },
    startBudget: (ms: number) => SandboxWakeBudget,
  ): EnsureSandboxAwakeDeps {
    return { ...base, limit: budgetLimit(base.clock, startBudget) };
  }

  /** The same wake with the CLI signal. */
  function untilStopped(
    base: EnsureSandboxAwakeDeps,
    signal: AbortSignal,
  ): EnsureSandboxAwakeDeps {
    return { ...base, limit: { kind: "until-stopped", signal } };
  }

  const suspended: SandboxDialFacts = {
    id: "sbx_1",
    state: "suspended",
    frozen: false,
    failureCode: null,
    lastTransitionAt: 1_791_000_010_000,
    operation: null,
  };
  const awake: SandboxDialFacts = { ...suspended, state: "awake" };
  const ok: SandboxVerbFetchResult = { kind: "ok", settled: true };
  const replacement = "8f14e45f-ea2b-4f4c-9c9b-6a6d8e7f1011";
  const supported: SandboxDialFacts = {
    ...suspended,
    capacityWaitSupported: true,
  };
  const launching: SandboxDialFacts = {
    ...supported,
    state: "resuming",
    wakeOperationId: WAKE_OPERATION_ID,
  };
  const queued: SandboxDialFacts = {
    ...launching,
    capacityWait: {
      operationId: WAKE_OPERATION_ID,
      since: suspended.lastTransitionAt,
    },
  };
  // The server's resulting Awake names the wake that produced it.
  const awakeBound: SandboxDialFacts = {
    ...awake,
    wakeOperationId: WAKE_OPERATION_ID,
  };

  it("answers awake at once for an awake row without calling the wake verb", async () => {
    const wake = vi.fn(async () => ok);
    const outcome = await ensureSandboxAwake(
      deps({ initial: awake, wake, reads: [awake] }),
    );
    expect(outcome).toEqual({ kind: "awake" });
    expect(wake).not.toHaveBeenCalled();
  });

  it("maps a frozen row to the frozen outcome before any verb is sent", async () => {
    const wake = vi.fn(async () => ok);
    const outcome = await ensureSandboxAwake(
      deps({
        initial: { ...suspended, frozen: true },
        wake,
        reads: [awake],
      }),
    );
    expect(outcome).toEqual({
      kind: "refused",
      code: "SANDBOX_FROZEN",
      message: SANDBOX_FROZEN_MESSAGE,
    });
    expect(wake).not.toHaveBeenCalled();
  });

  it("maps a sandbox_frozen refusal from the verb to the same frozen outcome", async () => {
    const outcome = await ensureSandboxAwake(
      deps({
        initial: suspended,
        wake: async () => ({
          kind: "refused",
          status: 402,
          code: "sandbox_frozen",
          reason: null,
          shortfallMc: null,
          newRateMcPerHour: null,
          currentAwakeBurnMcPerHour: null,
          message: null,
        }),
        reads: [awake],
      }),
    );
    expect(outcome).toEqual({
      kind: "refused",
      code: "SANDBOX_FROZEN",
      message: SANDBOX_FROZEN_MESSAGE,
    });
  });

  it("resumes a suspended row, starts a stopped one, then polls until awake", async () => {
    const wake = vi.fn(async () => ok);
    const resumed = await ensureSandboxAwake(
      deps({
        initial: suspended,
        wake,
        reads: [{ ...suspended, state: "resuming" }, awake],
      }),
    );
    expect(resumed).toEqual({ kind: "awake" });
    expect(wake).toHaveBeenLastCalledWith("sbx_1", "resume", 5_000, false);

    const started = await ensureSandboxAwake(
      deps({
        initial: { ...suspended, state: "stopped" },
        wake,
        reads: [awake],
      }),
    );
    expect(started).toEqual({ kind: "awake" });
    expect(wake).toHaveBeenLastCalledWith("sbx_1", "start", 5_000, false);
  });

  it("starts a released row (the Automations pod) and polls until awake", async () => {
    const wake = vi.fn(async () => ok);
    const outcome = await ensureSandboxAwake(
      deps({
        initial: { ...suspended, state: "released" },
        wake,
        reads: [{ ...suspended, state: "starting" }, awake],
      }),
    );
    expect(outcome).toEqual({ kind: "awake" });
    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenLastCalledWith("sbx_1", "start", 5_000, false);
  });

  it("passes the wake what is left of its budget: the timeout minus the time already spent", async () => {
    const wake = vi.fn(async () => ok);
    const base = deps({ initial: suspended, wake, reads: [awake] });
    // Every read of the clock costs 700 ms of fake time, so the deadline is
    // taken at t = 0 and the verb is sent at t = 700.
    const ticking: EnsureSandboxAwakeDeps = {
      ...base,
      limit: {
        kind: "budget",
        timeoutMs: 5_000,
        now: () => {
          const t = base.clock.t;
          base.clock.t += 700;
          return t;
        },
        startBudget: () => ({
          elapsed: new Promise<void>(() => undefined),
          cancel: () => undefined,
        }),
      },
    };

    const outcome = await ensureSandboxAwake(ticking);

    expect(outcome).toEqual({ kind: "awake" });
    // timeoutMs 5_000 - 700.
    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledWith("sbx_1", "resume", 4_300, false);
  });

  it("passes the whole budget to a wake sent the moment it starts", async () => {
    const wake = vi.fn(async () => ok);

    await ensureSandboxAwake(
      deps({ initial: suspended, wake, reads: [awake] }),
    );

    expect(wake).toHaveBeenCalledWith("sbx_1", "resume", 5_000, false);
  });

  it("sends no verb to a row already coming up", async () => {
    const wake = vi.fn(async () => ok);
    const outcome = await ensureSandboxAwake(
      deps({
        initial: { ...suspended, state: "resuming" },
        wake,
        reads: [awake],
      }),
    );
    expect(outcome).toEqual({ kind: "awake" });
    expect(wake).not.toHaveBeenCalled();
  });

  it("reports the credit gate's shortfall and burn", async () => {
    const outcome = await ensureSandboxAwake(
      deps({
        initial: suspended,
        wake: async () => ({
          kind: "refused",
          status: 402,
          code: "insufficient_credit",
          reason: "denied",
          shortfallMc: 70,
          creditSource: "team-allowance",
          newRateMcPerHour: 120,
          currentAwakeBurnMcPerHour: 60,
          message: null,
        }),
        reads: [awake],
      }),
    );
    expect(outcome).toEqual({
      kind: "credit-gate",
      shortfallMc: 70,
      creditSource: "team-allowance",
      burnMcPerHour: 60,
    });
  });

  it("maps verb_not_available, unauthorized and an unknown code to their own outcomes", async () => {
    const refusal = (code: string): SandboxVerbFetchResult => ({
      kind: "refused",
      status: 501,
      code,
      reason: null,
      shortfallMc: null,
      creditSource: null,
      newRateMcPerHour: null,
      currentAwakeBurnMcPerHour: null,
      message: null,
    });
    expect(
      await ensureSandboxAwake(
        deps({
          initial: suspended,
          wake: async () => refusal("verb_not_available"),
          reads: [awake],
        }),
      ),
    ).toEqual({ kind: "wake-not-available" });
    expect(
      await ensureSandboxAwake(
        deps({
          initial: suspended,
          wake: async () => ({ kind: "unauthorized" }),
          reads: [awake],
        }),
      ),
    ).toEqual({
      kind: "failed",
      detail: "the control plane refused the bearer",
    });
    expect(
      await ensureSandboxAwake(
        deps({
          initial: suspended,
          wake: async () => refusal("something_new"),
          reads: [awake],
        }),
      ),
    ).toEqual({
      kind: "failed",
      detail: "the control plane refused the wake (something_new)",
    });
  });

  it("answers not-wakeable for a destroyed or failed row and for a vanished one", async () => {
    for (const state of ["destroying", "destroyed", "failed"] as const) {
      expect(
        await ensureSandboxAwake(
          deps({
            initial: { ...suspended, state },
            wake: async () => ok,
            reads: [awake],
          }),
        ),
      ).toEqual({ kind: "not-wakeable", state });
    }
    expect(
      await ensureSandboxAwake(
        deps({ initial: suspended, wake: async () => ok, reads: [null] }),
      ),
    ).toEqual({ kind: "not-wakeable", state: null });
  });

  it("answers not-wakeable, not frozen, for a destroyed row whose stored frozen flag is still set", async () => {
    const wake = vi.fn(async () => ok);
    const outcome = await ensureSandboxAwake(
      deps({
        initial: { ...suspended, state: "destroyed", frozen: true },
        wake,
        reads: [awake],
      }),
    );
    expect(outcome).toEqual({ kind: "not-wakeable", state: "destroyed" });
    expect(wake).not.toHaveBeenCalled();
  });

  it("gives up after the timeout when the row never reports awake", async () => {
    const outcome = await ensureSandboxAwake(
      deps({
        initial: suspended,
        wake: async () => ok,
        reads: [{ ...suspended, state: "resuming" }],
      }),
    );
    expect(outcome).toEqual({
      kind: "failed",
      detail: "the sandbox did not report awake in time",
    });
  });

  it.each([
    { name: "with a failure code", failureCode: "boot_failed" },
    { name: "without a code", failureCode: null },
  ])(
    "reports a proved return to rest $name without waking again",
    async ({ failureCode }) => {
      const wake = vi.fn(async () => ok);
      const outcome = await ensureSandboxAwake(
        deps({
          initial: suspended,
          wake,
          reads: [
            {
              ...suspended,
              state: "stopped",
              failureCode,
              lastTransitionAt: suspended.lastTransitionAt + 1,
            },
          ],
        }),
      );
      expect(outcome).toEqual({
        kind: "failed",
        detail: "the sandbox stopped before it was awake",
        ...(failureCode === null ? {} : { failureCode }),
      });
      expect(wake).toHaveBeenCalledTimes(1);
    },
  );

  describe("an unmarked legacy server", () => {
    const conflict = {
      kind: "refused",
      status: 409,
      code: "sandbox_transition_conflict",
      reason: null,
      shortfallMc: null,
      creditSource: null,
      newRateMcPerHour: null,
      currentAwakeBurnMcPerHour: null,
      message: null,
    } as const;
    it("refuses a budget wake on a transition conflict without adopting another wake", async () => {
      const wake = vi.fn(async () => conflict);
      const base = deps({ initial: suspended, wake, reads: [awake] });
      const readFacts = vi.fn(base.readFacts);
      expect(await ensureSandboxAwake({ ...base, readFacts })).toEqual({
        kind: "failed",
        detail:
          "the control plane refused the wake (sandbox_transition_conflict)",
      });
      expect(wake).toHaveBeenCalledExactlyOnceWith(
        "sbx_1",
        "resume",
        5000,
        false,
      );
      expect(readFacts).not.toHaveBeenCalled();
    });
    it("observes an unchanged resting row after a CLI conflict without another verb", async () => {
      const wake = vi.fn(async () => conflict);
      const base = deps({
        initial: suspended,
        wake,
        reads: [
          suspended,
          { ...awake, lastTransitionAt: suspended.lastTransitionAt + 1 },
        ],
      });
      const readFacts = vi.fn(base.readFacts);
      expect(
        await ensureSandboxAwake({
          ...untilStopped(base, new AbortController().signal),
          readFacts,
        }),
      ).toEqual({ kind: "awake" });
      expect(wake).toHaveBeenCalledTimes(1);
      expect(readFacts).toHaveBeenCalledTimes(2);
    });
    it.each([
      { allowance: 600_000, bound: 600_000 },
      { allowance: 100_000, bound: SANDBOX_VERB_FETCH_TIMEOUT_MS },
      { allowance: undefined, bound: SANDBOX_VERB_FETCH_TIMEOUT_MS },
    ])(
      "bounds an until-stopped wake at $bound ms for allowance $allowance without a queue",
      async ({ allowance, bound }) => {
        vi.useFakeTimers();
        try {
          const wake = vi.fn(async () => ok);
          const base = deps({
            initial: {
              ...suspended,
              ...(allowance === undefined ? {} : { wakeBudgetMs: allowance }),
            },
            wake,
            reads: [
              {
                ...suspended,
                state: "resuming",
                lastTransitionAt: suspended.lastTransitionAt + 1,
              },
            ],
          });
          let settled = false;
          const pending = ensureSandboxAwake({
            ...untilStopped(base, new AbortController().signal),
            sleep: (ms) =>
              new Promise<void>((resolve) => setTimeout(resolve, ms)),
          }).then((answer) => {
            settled = true;
            return answer;
          });
          await vi.advanceTimersByTimeAsync(bound - 1);
          expect(settled).toBe(false);
          await vi.advanceTimersByTimeAsync(1);
          expect(await pending).toEqual({
            kind: "failed",
            detail: "the sandbox did not report awake in time",
          });
          expect(wake).toHaveBeenCalledTimes(1);
        } finally {
          vi.useRealTimers();
        }
      },
    );
  });

  describe("with the CLI signal", () => {
    const creating: SandboxDialFacts = { ...suspended, state: "creating" };

    it("keeps waiting for a create past the longest budget, then answers awake", async () => {
      const wake = vi.fn(async () => ok);
      const polls = 1_200;
      const base = deps({
        initial: creating,
        wake,
        reads: [...Array.from({ length: polls }, () => creating), awake],
      });

      const outcome = await ensureSandboxAwake(
        untilStopped(base, new AbortController().signal),
      );

      expect(outcome).toEqual({ kind: "awake" });
      expect(base.clock.t).toBeGreaterThan(
        WINDOWS_SANDBOX_CREATE_READY_TIMEOUT_MS,
      );
      expect(wake).not.toHaveBeenCalled();
    });

    const failedWake = {
      at: suspended.lastTransitionAt,
      fromState: "suspended",
      state: "stopped",
      cause: "wake",
      outcomeCause: "failure",
      outcomeDetail: "resume:provider-timeout",
      actor: null,
      gesture: "send",
    } as const;

    it.each([
      {
        operation: failedWake,
        failureCode: null,
        expected: "resume:provider-timeout",
      },
      {
        operation: { ...failedWake, outcomeDetail: null },
        failureCode: null,
        expected: null,
      },
      { operation: null, failureCode: "boot_failed", expected: "boot_failed" },
    ])(
      "ends on a new rollback with detail $expected",
      async ({ operation, failureCode, expected }) => {
        const wake = vi.fn(async () => ok);
        const outcome = await ensureSandboxAwake(
          untilStopped(
            deps({
              initial: suspended,
              wake,
              reads: [
                {
                  ...suspended,
                  state: "stopped",
                  lastTransitionAt: suspended.lastTransitionAt + 1,
                  operation,
                  failureCode,
                },
                { ...awake, lastTransitionAt: suspended.lastTransitionAt + 2 },
              ],
            }),
            new AbortController().signal,
          ),
        );
        expect(outcome).toEqual({
          kind: "failed",
          detail: "the sandbox stopped before it was awake",
          ...(expected === null ? {} : { failureCode: expected }),
        });
        expect(wake).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      { label: "a 202", reply: { kind: "ok", settled: false } },
      {
        label: "a lost reply",
        reply: { kind: "network-error", detail: "timeout" },
      },
    ] as const)(
      "ignores unchanged and older resting rows after $label",
      async ({ reply }) => {
        const wake = vi.fn(async () => reply);
        const initial: SandboxDialFacts = {
          ...suspended,
          state: "stopped",
          failureCode: "start:old-failure",
          operation: failedWake,
        };
        const outcome = await ensureSandboxAwake(
          untilStopped(
            deps({
              initial,
              wake,
              reads: [
                initial,
                initial,
                { ...initial, lastTransitionAt: initial.lastTransitionAt - 1 },
                { ...awake, lastTransitionAt: initial.lastTransitionAt + 1 },
              ],
            }),
            new AbortController().signal,
          ),
        );
        expect(outcome).toEqual({ kind: "awake" });
        expect(wake).toHaveBeenCalledTimes(1);
      },
    );

    it("does not send another verb when a wake returns to rest", async () => {
      const wake = vi.fn(async () => ok);
      const rest: SandboxDialFacts = {
        ...suspended,
        state: "stopped",
        lastTransitionAt: suspended.lastTransitionAt + 2,
      };
      const outcome = await ensureSandboxAwake(
        untilStopped(
          deps({
            initial: suspended,
            wake,
            reads: [
              suspended,
              {
                ...suspended,
                state: "resuming",
                lastTransitionAt: suspended.lastTransitionAt + 1,
              },
              rest,
              rest,
              null,
            ],
          }),
          new AbortController().signal,
        ),
      );
      expect(outcome).toEqual({
        kind: "failed",
        detail: "the sandbox stopped before it was awake",
      });
      expect(wake).toHaveBeenCalledTimes(1);
    });

    it.each(["wake", "sleep", "read"] as const)(
      "answers stopped when the signal aborts while the %s is pending",
      async (stage) => {
        const never = (): Promise<never> => new Promise<never>(() => undefined);
        const controller = new AbortController();
        const entered = Promise.withResolvers<void>();
        const hang = (): Promise<never> => {
          entered.resolve();
          return never();
        };
        const base = deps({
          initial: suspended,
          wake: stage === "wake" ? hang : async () => ok,
          reads: [awake],
        });
        const pending = ensureSandboxAwake({
          ...untilStopped(base, controller.signal),
          sleep: stage === "sleep" ? hang : base.sleep,
          readFacts: stage === "read" ? hang : base.readFacts,
        });

        await entered.promise;
        controller.abort();

        expect(await pending).toEqual({ kind: "stopped" });
      },
    );
  });

  it("turns frozen the moment a re-read says so, even mid-wake", async () => {
    const outcome = await ensureSandboxAwake(
      deps({
        initial: suspended,
        wake: async () => ok,
        reads: [{ ...suspended, frozen: true }],
      }),
    );
    expect(outcome.kind).toBe("refused");
  });

  describe("capacity waiting", () => {
    type PostReply = SandboxVerbFetchResult &
      Pick<SandboxDialFacts, "wakeOperationId">;
    type ClockedDeps = EnsureSandboxAwakeDeps & {
      readonly clock: { t: number };
    };

    /**
     * Deliver the POST on the next turn, after the observer has received
     * its Awake row. A premature handoff would skip the identity check.
     */
    function heldPost(id: string | undefined) {
      const reply = Promise.withResolvers<PostReply>();
      const wake = vi.fn<EnsureSandboxAwakeDeps["wake"]>(() => reply.promise);
      const answerOnAwake = (base: ClockedDeps): ClockedDeps => ({
        ...base,
        readFacts: async (signal) => {
          const facts = await base.readFacts(signal);
          if (facts?.state === "awake")
            setTimeout(
              () =>
                reply.resolve({
                  kind: "ok",
                  settled: false,
                  wakeOperationId: id,
                }),
              0,
            );
          return facts;
        },
      });
      return { wake, answerOnAwake };
    }

    it.each([
      { initiator: "automatic", initial: supported, expected: false },
      { initiator: "agent", initial: supported, expected: false },
      { initiator: "user", initial: suspended, expected: false },
      { initiator: "user", initial: supported, expected: true },
    ] as const)(
      "opts in only on an advertised row for a user action ($initiator, $initial.capacityWaitSupported)",
      async ({ initiator, initial, expected }) => {
        const wake = vi.fn(async () => ok);
        await ensureSandboxAwake({
          ...deps({ initial, wake, reads: [awake] }),
          initiator,
        });
        expect(wake).toHaveBeenCalledWith("sbx_1", "resume", 5_000, expected);
      },
    );

    it("joins a matching queue without a verb and reports it once", async () => {
      const wake = vi.fn(async () => ok);
      const onCapacityWait = vi.fn();
      const outcome = await ensureSandboxAwake({
        ...deps({ initial: queued, wake, reads: [queued, awakeBound] }),
        onCapacityWait,
      });

      expect(outcome).toEqual({
        kind: "awake",
        wakeOperationId: WAKE_OPERATION_ID,
      });
      expect(wake).not.toHaveBeenCalled();
      expect(onCapacityWait.mock.calls).toEqual([["sbx_1", WAKE_OPERATION_ID]]);
    });

    it.each([
      { name: "without", initial: { ...queued, wakeOperationId: undefined } },
      {
        name: "with a different",
        initial: { ...queued, wakeOperationId: replacement },
      },
    ])(
      "rejects an active queue $name wake operation id before polling, with no verb",
      async ({ initial }) => {
        const wake = vi.fn(async () => ok);
        const readFacts = vi.fn(async () => awakeBound);

        const outcome = await ensureSandboxAwake({
          ...deps({ initial, wake, reads: [awakeBound] }),
          readFacts,
        });

        expect(outcome.kind).toBe("failed");
        expect(wake).not.toHaveBeenCalled();
        expect(readFacts).not.toHaveBeenCalled();
      },
    );

    it.each([
      { name: "missing", answer: awake },
      { name: "changed", answer: { ...awake, wakeOperationId: replacement } },
    ])(
      "rejects an Awake whose operation id is $name once the wake is bound",
      async ({ answer }) => {
        const outcome = await ensureSandboxAwake({
          ...deps({
            initial: queued,
            wake: async () => ok,
            reads: [
              queued,
              { ...answer, lastTransitionAt: queued.lastTransitionAt + 1 },
            ],
          }),
        });

        expect(outcome.kind).toBe("failed");
      },
    );

    describe("a POST that answers after the list has already read", () => {
      const awakeA = awakeBound;
      const awakeB: SandboxDialFacts = {
        ...awake,
        wakeOperationId: replacement,
        lastTransitionAt: queued.lastTransitionAt + 2,
      };

      /**
       * A held POST for A that answers on the next macrotask, and reads that
       * show `before` until it has, then `after`: only a read made after the
       * reply can tell whose Awake it is.
       */
      function lateReply(
        before: SandboxDialFacts,
        after: SandboxDialFacts,
        reply: typeof proofA,
      ) {
        const held = Promise.withResolvers<typeof reply>();
        const answered = { value: false, scheduled: false };
        const wake = vi.fn<EnsureSandboxAwakeDeps["wake"]>(() => held.promise);
        // The first read schedules the answer, so the reply always lands
        // after a read that predates it and before the next one.
        const readFacts = vi.fn(async () => {
          if (!answered.scheduled) {
            answered.scheduled = true;
            setTimeout(() => {
              answered.value = true;
              held.resolve(reply);
            }, 0);
          }
          return answered.value ? after : before;
        });
        const base = deps({ initial: supported, wake, reads: [before] });
        return {
          wake,
          deps: {
            ...base,
            readFacts,
            sleep: async (ms: number) => {
              base.clock.t += ms;
              await new Promise((resolve) => setTimeout(resolve, 0));
            },
          },
        };
      }
      const proofA = {
        kind: "ok" as const,
        settled: false,
        wakeOperationId: WAKE_OPERATION_ID,
      };

      it("hands off A only on a fresh read of A's Awake after the reply", async () => {
        const run = lateReply(awakeA, awakeA, proofA);

        expect(await ensureSandboxAwake(run.deps)).toEqual({
          kind: "awake",
          wakeOperationId: WAKE_OPERATION_ID,
        });
        expect(run.wake).toHaveBeenCalledTimes(1);
      });

      it("does not hand off when the read after A's reply shows B's Awake, and sends no second verb", async () => {
        const run = lateReply(awakeA, awakeB, proofA);

        expect((await ensureSandboxAwake(run.deps)).kind).toBe("failed");
        expect(run.wake).toHaveBeenCalledTimes(1);
      });

      const cancelledByB: NonNullable<SandboxDialFacts["operation"]> = {
        at: queued.lastTransitionAt + 1,
        fromState: "suspended",
        state: "suspended",
        cause: "wake",
        outcomeCause: "failure",
        outcomeDetail: "capacity-wait-cancelled",
        actor: null,
        gesture: "send",
      };

      it.each([
        { name: "enriched", operation: cancelledByB },
        { name: "not enriched", operation: null },
      ])(
        "does not take a cancellation of B ($name) arriving while A's POST is pending as A's",
        async ({ operation }) => {
          const cancelledB: SandboxDialFacts = {
            ...supported,
            failureCode: "capacity-wait-cancelled",
            wakeOperationId: replacement,
            lastTransitionAt: queued.lastTransitionAt + 1,
            operation,
          };
          const run = lateReply(cancelledB, cancelledB, proofA);

          const outcome = await ensureSandboxAwake(run.deps);

          expect(outcome.kind).toBe("failed");
          expect(run.wake).toHaveBeenCalledTimes(1);
        },
      );

      it("fails a supported active row that carries no operation id and no queue", async () => {
        const unnamed: SandboxDialFacts = {
          ...supported,
          state: "resuming",
          lastTransitionAt: queued.lastTransitionAt + 1,
        };
        const run = lateReply(unnamed, unnamed, proofA);

        expect((await ensureSandboxAwake(run.deps)).kind).toBe("failed");
      });
    });

    it("observes the queue past the launch budget but refuses a POST that answers after its own deadline", async () => {
      const held = heldPost(WAKE_OPERATION_ID);
      const wake = held.wake;
      const base = held.answerOnAwake(
        deps({
          initial: supported,
          wake,
          reads: [
            ...Array.from({ length: 8 }, () => queued),
            launching,
            awakeBound,
          ],
        }),
      );
      const onCapacityWait = vi.fn();
      const outcome = await ensureSandboxAwake({
        ...base,
        onCapacityWait,
      });

      expect(outcome).toEqual({
        kind: "failed",
        detail: "the sandbox wake could not be confirmed",
      });
      expect(base.clock.t).toBeGreaterThan(5_000);
      expect(onCapacityWait.mock.calls).toEqual([["sbx_1", WAKE_OPERATION_ID]]);
      expect(wake).toHaveBeenCalledTimes(1);
    });

    it.each([
      { name: "after claim", reads: [launching, queued] },
      { name: "after failed reads", reads: [undefined] },
      {
        name: "when support disappears",
        reads: [{ ...queued, capacityWaitSupported: undefined }],
      },
    ])("bounds observation $name", async ({ reads }) => {
      const base = deps({
        initial: queued,
        wake: async () => ok,
        reads: [
          ...reads,
          ...Array.from({ length: 7 }, () => reads.at(-1)),
          awake,
        ],
      });
      expect(await ensureSandboxAwake(base)).toEqual({
        kind: "failed",
        detail: SANDBOX_WAKE_TIMEOUT_DETAIL,
      });
    });

    it("ignores stale, inconsistent and unrelated rows before the exact queue", async () => {
      const onCapacityWait = vi.fn();
      const base = deps({
        initial: launching,
        wake: async () => ok,
        reads: [
          { ...queued, lastTransitionAt: queued.lastTransitionAt - 1 },
          {
            ...queued,
            capacityWait: { operationId: replacement, since: 100 },
          },
          { ...queued, id: "sbx_other" },
          queued,
          awakeBound,
        ],
      });
      const outcome = await ensureSandboxAwake({
        ...base,
        onCapacityWait: (id, op) => onCapacityWait(id, op, base.clock.t),
      });

      expect(outcome).toEqual({
        kind: "awake",
        wakeOperationId: WAKE_OPERATION_ID,
      });
      expect(onCapacityWait.mock.calls).toEqual([
        ["sbx_1", WAKE_OPERATION_ID, 4_000],
      ]);
    });

    it.each([
      {
        name: "a lost POST",
        initial: supported,
        reply: { kind: "network-error", detail: "timeout" },
      },
      {
        name: "a transition conflict",
        initial: supported,
        reply: {
          kind: "refused",
          status: 409,
          code: "sandbox_transition_conflict",
          reason: null,
          shortfallMc: null,
          creditSource: null,
          newRateMcPerHour: null,
          currentAwakeBurnMcPerHour: null,
          message: null,
        },
      },
      {
        name: "a stale 202 repeating the prior id",
        initial: { ...supported, wakeOperationId: WAKE_OPERATION_ID },
        reply: { ...ok, settled: false, wakeOperationId: WAKE_OPERATION_ID },
      },
    ] as const)(
      "joins the queue but never hands off on the list alone after $name",
      async ({ initial, reply }) => {
        const onCapacityWait = vi.fn();
        const wake = vi.fn(async () => reply);
        const outcome = await ensureSandboxAwake({
          ...deps({ initial, wake, reads: [queued, awakeBound] }),
          onCapacityWait,
        });

        expect(outcome.kind).toBe("failed");
        expect(wake).toHaveBeenCalledTimes(1);
        // The queue is reported once, with exactly its own sandbox and id.
        expect(onCapacityWait.mock.calls).toEqual([
          ["sbx_1", WAKE_OPERATION_ID],
        ]);
      },
    );

    const wakeB = {
      lastTransitionAt: queued.lastTransitionAt + 1,
      wakeOperationId: replacement,
    };
    it.each([
      { name: "Awake B", reads: [{ ...awake, ...wakeB }] },
      {
        name: "queued B, then Awake B",
        reads: [
          {
            ...queued,
            ...wakeB,
            capacityWait: { operationId: replacement, since: 1 },
          },
          { ...awake, ...wakeB, lastTransitionAt: wakeB.lastTransitionAt + 1 },
        ],
      },
    ])(
      "does not hand off $name that appears before the held POST for A answers, and sends no second verb",
      async ({ reads }) => {
        const held = heldPost(WAKE_OPERATION_ID);
        const base = held.answerOnAwake(
          deps({ initial: supported, wake: held.wake, reads }),
        );

        const outcome = await ensureSandboxAwake({
          ...base,
        });

        expect(outcome.kind).toBe("failed");
        expect(held.wake).toHaveBeenCalledTimes(1);
      },
    );

    describe("a queue that is re-parked, and a stale reply", () => {
      const BUDGET_MS = 1_754_000; // 29m14s, a supported row's wakeBudgetMs
      const HEALTHY_MS = 2_309_000; // 38m29s of healthy queue
      // Initial allowances from the server's Start and 16 GiB published-memory Resume budgets.
      const ALLOWANCE_MS = 2_738_948;
      const RESUME_ALLOWANCE_MS = 2_390_000;
      const POLL_MS = 2_000;
      // A claim advances the clock, and a genuine re-park keeps the claim's.
      const claimed: SandboxDialFacts = {
        ...launching,
        lastTransitionAt: queued.lastTransitionAt + 1,
      };
      const parked: SandboxDialFacts = {
        ...queued,
        lastTransitionAt: claimed.lastTransitionAt,
      };

      function repeat<T>(count: number, row: T): T[] {
        return Array.from({ length: count }, () => row);
      }

      /** A budget wake with the row's own allowance, polled every two seconds. */
      function allowance(
        base: { readonly clock: { readonly t: number } },
        timeoutMs: number,
      ): Pick<EnsureSandboxAwakeDeps, "limit" | "pollIntervalMs"> {
        return {
          pollIntervalMs: POLL_MS,
          limit: {
            kind: "budget",
            timeoutMs,
            now: () => base.clock.t,
            startBudget: () => ({
              elapsed: new Promise<void>(() => undefined),
              cancel: () => undefined,
            }),
          },
        };
      }

      it.each([
        { verb: "resume", from: "suspended", state: "resuming" },
        { verb: "start", from: "stopped", state: "starting" },
      ] as const)(
        "keeps an opted-in $verb through its advertised allowance before the first queue, and on while queued",
        async ({ verb, from, state }) => {
          const timeoutMs =
            verb === "resume" ? RESUME_ALLOWANCE_MS : ALLOWANCE_MS;
          // Only observation renews. The original POST must prove A before
          // its separate transport deadline, even on a long queue.
          const wake = vi.fn<EnsureSandboxAwakeDeps["wake"]>(async () => ({
            kind: "ok",
            settled: false,
            wakeOperationId: WAKE_OPERATION_ID,
          }));
          const polls = Math.ceil(HEALTHY_MS / POLL_MS);
          const base = deps({
            initial: { ...supported, state: from, wakeBudgetMs: timeoutMs },
            wake,
            reads: [
              ...repeat(polls, { ...launching, state }),
              ...repeat(polls, { ...queued, state }),
              awakeBound,
            ],
          });
          const onCapacityWait = vi.fn();
          const outcome = await ensureSandboxAwake({
            ...base,
            ...allowance(base, timeoutMs),
            onCapacityWait,
          });
          expect(outcome).toEqual({
            kind: "awake",
            wakeOperationId: WAKE_OPERATION_ID,
          });
          expect(base.clock.t).toBeGreaterThan(2 * HEALTHY_MS);
          expect(wake).toHaveBeenCalledExactlyOnceWith(
            "sbx_1",
            verb,
            expect.any(Number),
            true,
          );
          expect(onCapacityWait).toHaveBeenCalledTimes(1);
        },
      );

      describe("a queued POST cut off by its own request limit, on one fake clock", () => {
        const CUTOFF_MS = SANDBOX_VERB_FETCH_TIMEOUT_MS;

        /**
         * One fake clock drives the POST's answer, its own cutoff, the poll
         * sleeps and the list: the queue shows until `awakeAt`, A's Awake after.
         */
        async function onOneClock(postAt: number, awakeAt: number) {
          vi.useFakeTimers();
          try {
            const startedAt = Date.now();
            const wake = vi.fn<EnsureSandboxAwakeDeps["wake"]>(
              () =>
                new Promise<
                  SandboxVerbFetchResult & { wakeOperationId: string }
                >((resolve) => {
                  setTimeout(() => {
                    resolve({
                      kind: "ok",
                      settled: false,
                      wakeOperationId: WAKE_OPERATION_ID,
                    });
                  }, postAt);
                }),
            );
            const base = deps({ initial: supported, wake, reads: [queued] });
            const outcome = await ensureSandboxAwake({
              ...untilStopped(base, new AbortController().signal),
              readFacts: async () =>
                Date.now() - startedAt >= awakeAt ? awakeBound : queued,
              sleep: async (ms) => {
                await vi.advanceTimersByTimeAsync(ms);
              },
              pollIntervalMs: POLL_MS,
            });
            return { outcome, wake };
          } finally {
            vi.useRealTimers();
          }
        }

        it("hands off A when its POST proves A before the cutoff, though A's Awake reads after it", async () => {
          const { outcome, wake } = await onOneClock(
            CUTOFF_MS - 10_000,
            CUTOFF_MS + 20_000,
          );

          expect(outcome).toEqual({
            kind: "awake",
            wakeOperationId: WAKE_OPERATION_ID,
          });
          expect(wake).toHaveBeenCalledTimes(1);
        });

        it("does not hand off A when its POST answers only after the cutoff, even once A's Awake reads", async () => {
          const { outcome, wake } = await onOneClock(
            CUTOFF_MS + 10_000,
            CUTOFF_MS + 20_000,
          );

          expect(outcome.kind).not.toBe("awake");
          expect(wake).toHaveBeenCalledTimes(1);
        });
      });

      describe("an unmarked Awake and the guest's setup verdict, through the observer", () => {
        const unmarkedAwake = (
          guestConfigured: boolean | null | undefined,
        ): SandboxDialFacts => ({
          ...awake,
          lastTransitionAt: suspended.lastTransitionAt + 1,
          guestConfigured,
        });

        it.each([null, undefined, true])(
          "reads an unmarked Awake whose guest verdict is %s as ready",
          async (verdict) => {
            const wake = vi.fn(async () => ok);
            const onCapacityWait = vi.fn();
            const outcome = await ensureSandboxAwake({
              ...deps({
                initial: suspended,
                wake,
                reads: [unmarkedAwake(verdict)],
              }),
              onCapacityWait,
            });

            expect(outcome).toEqual({ kind: "awake" });
            expect(wake).toHaveBeenCalledTimes(1);
            expect(onCapacityWait).not.toHaveBeenCalled();
          },
        );

        it("does not read an unmarked Awake whose guest setup explicitly failed as ready, with no second verb and nothing downstream", async () => {
          const wake = vi.fn(async () => ok);
          const onCapacityWait = vi.fn();
          const outcome = await ensureSandboxAwake({
            ...deps({
              initial: suspended,
              wake,
              reads: [unmarkedAwake(false)],
            }),
            onCapacityWait,
          });

          expect(outcome.kind).not.toBe("awake");
          expect(wake).toHaveBeenCalledTimes(1);
          expect(onCapacityWait).not.toHaveBeenCalled();
        });
      });

      describe("the single initial allowance", () => {
        const initial: SandboxDialFacts = {
          ...supported,
          wakeBudgetMs: ALLOWANCE_MS,
        };
        const pollsIn = (ms: number): number => Math.ceil(ms / POLL_MS);

        async function run(
          reads: (SandboxDialFacts | null)[],
          wake: EnsureSandboxAwakeDeps["wake"],
          tweak: (base: ClockedDeps) => Partial<EnsureSandboxAwakeDeps>,
        ) {
          const base = deps({ initial, wake, reads });
          const outcome = await ensureSandboxAwake({
            ...base,
            ...allowance(base, ALLOWANCE_MS),
            ...tweak(base),
          });
          return { outcome, base };
        }
        const timedOut = {
          kind: "failed",
          detail: SANDBOX_WAKE_TIMEOUT_DETAIL,
        };

        it("fails an unchanged active row with no queue once the allowance is spent, with one verb", async () => {
          const wake = vi.fn(async () => ok);
          // The Awake after the allowance would hand off a regression that
          // keeps renewing; it ends the test instead of spinning.
          const { outcome } = await run(
            [...repeat(pollsIn(ALLOWANCE_MS) + 5, launching), awakeBound],
            wake,
            () => ({}),
          );

          expect(outcome).toEqual(timedOut);
          expect(wake).toHaveBeenCalledTimes(1);
        });

        /** Rows no observer of sbx_1 reads, to pass time without a signal. */
        const quiet: SandboxDialFacts = { ...queued, id: "sbx_other" };
        // Poll p is read at 2p seconds; the queue is first seen on poll 1.
        const nearExpiry = pollsIn(ALLOWANCE_MS) - 2;

        const partial: SandboxDialFacts = {
          ...claimed,
          capacityWaitSupported: undefined,
        };
        const afterClaim = {
          ...awakeBound,
          lastTransitionAt: claimed.lastTransitionAt + 1,
        };

        it("neither consumes nor grants a launch from an active A that lost its support and queue just before expiry", async () => {
          const wake = vi.fn(async () => ok);
          // A claim granted by the partial row would run on to the Awake.
          const { outcome } = await run(
            [
              queued,
              ...repeat(nearExpiry - 1, quiet),
              ...repeat(pollsIn(ALLOWANCE_MS) / 2, partial),
              afterClaim,
            ],
            wake,
            () => ({}),
          );

          expect(outcome).toEqual(timedOut);
          expect(wake).toHaveBeenCalledTimes(1);
        });

        it("grants one launch allowance through Awake A for an explicit matching supported claim just before expiry", async () => {
          // A's POST proves A at once, long before any polling nears the
          // request's own 370s cutoff on this simulated clock.
          const wake = vi.fn(async () => ({
            ...ok,
            settled: false,
            wakeOperationId: WAKE_OPERATION_ID,
          }));
          const base = deps({
            initial,
            wake,
            reads: [
              queued,
              ...repeat(nearExpiry - 1, quiet),
              partial,
              ...repeat(pollsIn(ALLOWANCE_MS / 2), claimed),
              afterClaim,
            ],
          });

          const outcome = await ensureSandboxAwake({
            ...base,
            ...allowance(base, ALLOWANCE_MS),
          });

          expect(outcome).toEqual({
            kind: "awake",
            wakeOperationId: WAKE_OPERATION_ID,
          });
          // Past the first queue's own deadline, on the claim's allowance.
          expect(base.clock.t).toBeGreaterThan(ALLOWANCE_MS);
          expect(wake).toHaveBeenCalledTimes(1);
        });

        it("fails when the first observation is already a claimed launch and no queue follows", async () => {
          const wake = vi.fn(async () => ok);
          const { outcome } = await run(
            [...repeat(pollsIn(ALLOWANCE_MS) + 5, claimed), awakeBound],
            wake,
            () => ({}),
          );

          expect(outcome).toEqual(timedOut);
          expect(wake).toHaveBeenCalledTimes(1);
        });

        it("renews for a first queue seen in time, then follows it to Awake", async () => {
          // A's POST proves A at once, before the long polling begins.
          const wake = vi.fn(async () => ({
            ...ok,
            settled: false,
            wakeOperationId: WAKE_OPERATION_ID,
          }));
          const base = deps({
            initial,
            wake,
            reads: [
              ...repeat(pollsIn(ALLOWANCE_MS - 60_000), launching),
              ...repeat(pollsIn(ALLOWANCE_MS), queued),
              awakeBound,
            ],
          });

          const outcome = await ensureSandboxAwake({
            ...base,
            ...allowance(base, ALLOWANCE_MS),
          });

          expect(outcome).toEqual({
            kind: "awake",
            wakeOperationId: WAKE_OPERATION_ID,
          });
          expect(base.clock.t).toBeGreaterThan(ALLOWANCE_MS);
          expect(wake).toHaveBeenCalledTimes(1);
        });

        it("does not renew from a first queue whose read only answers past the allowance, and sends no second verb or cancel", async () => {
          const wake = vi.fn(async () => ok);
          const { outcome } = await run([queued, awakeBound], wake, (base) => ({
            readFacts: async () => {
              base.clock.t += ALLOWANCE_MS + 1;
              return queued;
            },
          }));

          expect(outcome).toEqual(timedOut);
          expect(wake).toHaveBeenCalledTimes(1);
        });
      });

      it("bounds active reads that lack an affirmative reservation", async () => {
        const base = deps({
          initial: supported,
          wake: async () => ok,
          reads: [{ ...launching, capacityWaitSupported: undefined }],
        });
        expect(await ensureSandboxAwake(base)).toEqual({
          kind: "failed",
          detail: SANDBOX_WAKE_TIMEOUT_DETAIL,
        });
      });

      it("renews once for a re-parked queue newer than the prior queue and as new as the claim, with the same operation and since", async () => {
        // The claim's whole allowance passes but two seconds, then the queue
        // is parked again and stays healthy past the old deadline.
        const base = deps({
          initial: supported,
          wake: async () => ({ ...ok, wakeOperationId: WAKE_OPERATION_ID }),
          reads: [
            queued,
            claimed,
            ...repeat(BUDGET_MS / POLL_MS - 2, claimed),
            ...repeat(6, parked),
            { ...awakeBound, lastTransitionAt: parked.lastTransitionAt + 1 },
          ],
        });

        const outcome = await ensureSandboxAwake({
          ...base,
          ...allowance(base, BUDGET_MS),
        });

        expect(outcome).toEqual({
          kind: "awake",
          wakeOperationId: WAKE_OPERATION_ID,
        });
      });

      it("never renews from a replay of the prior queue's clock after a claim", async () => {
        const replay = queued;
        const base = deps({
          initial: supported,
          wake: async () => ok,
          reads: [
            queued,
            claimed,
            ...repeat(BUDGET_MS / POLL_MS + 2, replay),
            awake,
          ],
        });

        const outcome = await ensureSandboxAwake({
          ...base,
          ...allowance(base, BUDGET_MS),
        });

        expect(outcome).toEqual({
          kind: "failed",
          detail: SANDBOX_WAKE_TIMEOUT_DETAIL,
        });
      });

      it("does not hand off a deliberate new press that a stale 202 repeating the previous id never proved", async () => {
        const wake = vi.fn(async () => ({
          kind: "ok" as const,
          settled: false,
          wakeOperationId: WAKE_OPERATION_ID,
        }));
        const onCapacityWait = vi.fn();
        const newer = {
          ...queued,
          lastTransitionAt: queued.lastTransitionAt + 1,
          wakeOperationId: replacement,
          capacityWait: { operationId: replacement, since: 1 },
        };
        const base = deps({
          initial: { ...supported, wakeOperationId: WAKE_OPERATION_ID },
          wake,
          reads: [
            newer,
            newer,
            {
              ...awake,
              wakeOperationId: replacement,
              lastTransitionAt: newer.lastTransitionAt + 1,
            },
          ],
        });

        const outcome = await ensureSandboxAwake({
          ...base,
          onCapacityWait,
        });

        expect(outcome.kind).toBe("failed");
        expect(wake).toHaveBeenCalledTimes(1);
      });
    });

    const cancelledOperation: NonNullable<SandboxDialFacts["operation"]> = {
      at: queued.lastTransitionAt,
      fromState: "suspended",
      state: "suspended",
      cause: "wake",
      outcomeCause: "failure",
      outcomeDetail: "capacity-wait-cancelled",
      actor: null,
      gesture: "send",
    };

    const cancelled = { kind: "stopped", detail: "capacity-wait-cancelled" };
    const replaced = {
      kind: "failed",
      detail: "the sandbox stopped before it was awake",
    };
    it.each([
      { id: WAKE_OPERATION_ID, enriched: true, expected: cancelled },
      { id: WAKE_OPERATION_ID, enriched: false, expected: cancelled },
      { id: replacement, enriched: true, expected: replaced },
      { id: replacement, enriched: false, expected: replaced },
    ])(
      "checks the cancelled wake at rest against $id (enriched: $enriched)",
      async ({ id, enriched, expected }) => {
        const resting: SandboxDialFacts = {
          ...supported,
          wakeOperationId: id,
          failureCode: "capacity-wait-cancelled",
          lastTransitionAt: queued.lastTransitionAt + 1,
          operation: enriched ? cancelledOperation : null,
        };
        const wake = vi.fn(async () => ok);
        const answer = await ensureSandboxAwake({
          ...untilStopped(
            deps({ initial: queued, wake, reads: [resting, null] }),
            new AbortController().signal,
          ),
        });
        expect(answer).toEqual(expected);
        expect(wake).not.toHaveBeenCalled();
      },
    );

    it.each([
      { name: "enriched", operation: cancelledOperation },
      { name: "not enriched", operation: null },
    ])(
      "fails, not cancelled, for a $name cancellation without an operation id when the POST never proved the binding",
      async ({ operation }) => {
        const resting: SandboxDialFacts = {
          ...supported,
          failureCode: "capacity-wait-cancelled",
          lastTransitionAt: queued.lastTransitionAt + 1,
          operation,
        };
        const answer = await ensureSandboxAwake({
          ...untilStopped(
            deps({
              initial: supported,
              wake: async () => ({ kind: "network-error", detail: "timeout" }),
              reads: [queued, resting, null],
            }),
            new AbortController().signal,
          ),
        });

        expect(answer.kind).toBe("failed");
      },
    );

    it("ignores a previous cancellation while a new wake starts", async () => {
      const old: SandboxDialFacts = {
        ...supported,
        wakeOperationId: WAKE_OPERATION_ID,
        failureCode: "capacity-wait-cancelled",
        operation: cancelledOperation,
      };
      const wake = vi.fn(async () => ({ ...ok, wakeOperationId: replacement }));
      const outcome = await ensureSandboxAwake({
        ...untilStopped(
          deps({
            initial: old,
            wake,
            reads: [
              old,
              { ...old, operation: null },
              {
                ...launching,
                wakeOperationId: replacement,
                lastTransitionAt: old.lastTransitionAt + 1,
              },
              {
                ...awake,
                wakeOperationId: replacement,
                lastTransitionAt: old.lastTransitionAt + 2,
              },
              null,
            ],
          }),
          new AbortController().signal,
        ),
      });
      expect(outcome).toEqual({
        kind: "awake",
        wakeOperationId: replacement,
      });
      expect(wake).toHaveBeenCalledTimes(1);
    });

    it("does not follow a replacement while waiting for the POST's wake", async () => {
      const wake = vi.fn(async () => ({
        ...ok,
        wakeOperationId: replacement,
      }));
      const onCapacityWait = vi.fn();
      const outcome = await ensureSandboxAwake({
        ...deps({ initial: supported, wake, reads: [queued, awake] }),
        onCapacityWait,
      });
      expect(outcome.kind).toBe("failed");
      expect(onCapacityWait).not.toHaveBeenCalled();
      expect(wake).toHaveBeenCalledTimes(1);
    });
  });

  describe("the wake budget covers the lifecycle verb", () => {
    it("answers stopped when sign-out aborts a budget wake queued for capacity", async () => {
      const controller = new AbortController();
      const controlled = controlledBudget();
      const entered = Promise.withResolvers<void>();
      const base = deps({
        initial: queued,
        wake: async () => ok,
        reads: [awake],
      });
      const pending = ensureSandboxAwake({
        ...base,
        limit: {
          ...budgetLimit(base.clock, controlled.start),
          signal: controller.signal,
        },
        readFacts: () => {
          entered.resolve();
          return new Promise<SandboxDialFacts | null>(() => undefined);
        },
      });

      await entered.promise;
      try {
        // Sign-out alone settles the wake; the budget is spent only afterwards.
        controller.abort();

        expect(await pending).toEqual({ kind: "stopped" });
      } finally {
        controlled.spend();
      }
    });

    it("treats one list timeout as a missed read, ignores its late result, and sends no second verb", async () => {
      vi.useFakeTimers();
      try {
        const late = Promise.withResolvers<SandboxDialFacts | null>();
        let reads = 0;
        const wake = vi.fn(async () => ({
          ...ok,
          settled: false,
          wakeOperationId: WAKE_OPERATION_ID,
        }));
        const base = deps({ initial: supported, wake, reads: [awakeBound] });
        const pending = ensureSandboxAwake({
          ...untilStopped(base, new AbortController().signal),
          readFacts: () => {
            reads += 1;
            return reads === 1 ? late.promise : Promise.resolve(awakeBound);
          },
        });

        await vi.advanceTimersByTimeAsync(LIST_TIMEOUT_MS);
        // The timed-out read answers late with a rest that would end the wake.
        late.resolve({
          ...suspended,
          state: "stopped",
          lastTransitionAt: supported.lastTransitionAt + 5,
        });

        expect(await pending).toEqual({
          kind: "awake",
          wakeOperationId: WAKE_OPERATION_ID,
        });
        expect(wake).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("bounds an until-stopped wake queued for capacity whose reads keep timing out", async () => {
      vi.useFakeTimers();
      try {
        const controller = new AbortController();
        const base = deps({
          initial: queued,
          wake: async () => ok,
          reads: [awake],
        });
        const pending = ensureSandboxAwake({
          ...untilStopped(base, controller.signal),
          readFacts: () =>
            new Promise<SandboxDialFacts | null>(() => undefined),
        });

        await vi.advanceTimersByTimeAsync(SANDBOX_VERB_FETCH_TIMEOUT_MS + 1);
        // Fallback so a wake with no read timeout fails instead of hanging.
        controller.abort();

        expect(await pending).toEqual({
          kind: "failed",
          detail: "the sandbox did not report awake in time",
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("starts the budget for the whole timeout before the verb is sent", async () => {
      const order: string[] = [];
      const controlled = controlledBudget();
      const outcome = await ensureSandboxAwake(
        withBudget(
          deps({
            initial: suspended,
            wake: async () => {
              order.push("wake");
              return ok;
            },
            reads: [awake],
          }),
          (ms) => {
            order.push(`budget:${ms}`);
            return controlled.start(ms);
          },
        ),
      );

      expect(outcome).toEqual({ kind: "awake" });
      expect(order).toEqual(["budget:5000", "wake"]);
      expect(controlled.start).toHaveBeenCalledTimes(1);
    });

    it("fails the wake as timed out when the verb's own request outlives the budget", async () => {
      const controlled = controlledBudget();
      const readFacts = vi.fn(async () => awake);
      const pending = ensureSandboxAwake({
        ...withBudget(
          deps({
            initial: suspended,
            // A request that never answers: the old budget only started after it.
            wake: () => new Promise<SandboxVerbFetchResult>(() => undefined),
            reads: [awake],
          }),
          controlled.start,
        ),
        readFacts,
      });
      controlled.spend();

      expect(await pending).toEqual({
        kind: "failed",
        detail: "the sandbox did not report awake in time",
      });
      // The poll never began: the verb ate the whole budget.
      expect(readFacts).not.toHaveBeenCalled();
      expect(controlled.cancel).toHaveBeenCalledTimes(1);
    });

    it("fails the wake as timed out when a poll read outlives the budget", async () => {
      const controlled = controlledBudget();
      const pending = ensureSandboxAwake({
        ...withBudget(
          deps({ initial: suspended, wake: async () => ok, reads: [awake] }),
          controlled.start,
        ),
        readFacts: () => new Promise<SandboxDialFacts | null>(() => undefined),
      });
      controlled.spend();

      expect(await pending).toEqual({
        kind: "failed",
        detail: "the sandbox did not report awake in time",
      });
      expect(controlled.cancel).toHaveBeenCalledTimes(1);
    });

    it("does not start a budget for a row that is settled before any verb", async () => {
      const controlled = controlledBudget();
      const wake = vi.fn(async () => ok);

      expect(
        await ensureSandboxAwake(
          withBudget(
            deps({ initial: awake, wake, reads: [awake] }),
            controlled.start,
          ),
        ),
      ).toEqual({ kind: "awake" });
      expect(
        await ensureSandboxAwake(
          withBudget(
            deps({
              initial: { ...suspended, frozen: true },
              wake,
              reads: [awake],
            }),
            controlled.start,
          ),
        ),
      ).toEqual({
        kind: "refused",
        code: "SANDBOX_FROZEN",
        message: SANDBOX_FROZEN_MESSAGE,
      });
      expect(controlled.start).not.toHaveBeenCalled();
      expect(controlled.cancel).not.toHaveBeenCalled();
    });

    it("releases the budget once on every way a started wake can end", async () => {
      const refused: SandboxVerbFetchResult = {
        kind: "refused",
        status: 402,
        code: "sandbox_frozen",
        reason: null,
        shortfallMc: null,
        newRateMcPerHour: null,
        currentAwakeBurnMcPerHour: null,
        message: null,
      };
      const cases: readonly {
        readonly name: string;
        readonly build: () => EnsureSandboxAwakeDeps & {
          readonly clock: { t: number };
        };
        readonly kind: string;
      }[] = [
        {
          name: "awake",
          build: () =>
            deps({ initial: suspended, wake: async () => ok, reads: [awake] }),
          kind: "awake",
        },
        {
          name: "the verb refused",
          build: () =>
            deps({
              initial: suspended,
              wake: async () => refused,
              reads: [awake],
            }),
          kind: "refused",
        },
        {
          name: "the row vanished",
          build: () =>
            deps({ initial: suspended, wake: async () => ok, reads: [null] }),
          kind: "not-wakeable",
        },
        {
          name: "the clock deadline passed",
          build: () =>
            deps({
              initial: suspended,
              wake: async () => ok,
              reads: [{ ...suspended, state: "resuming" }],
            }),
          kind: "failed",
        },
      ];
      for (const testCase of cases) {
        const controlled = controlledBudget();
        const outcome = await ensureSandboxAwake(
          withBudget(testCase.build(), controlled.start),
        );
        expect(outcome.kind, testCase.name).toBe(testCase.kind);
        expect(controlled.cancel, testCase.name).toHaveBeenCalledTimes(1);
      }
    });

    it("releases the budget when the verb throws", async () => {
      const controlled = controlledBudget();
      await expect(
        ensureSandboxAwake(
          withBudget(
            deps({
              initial: suspended,
              wake: async () => {
                throw new Error("socket closed");
              },
              reads: [awake],
            }),
            controlled.start,
          ),
        ),
      ).rejects.toThrow("socket closed");
      expect(controlled.cancel).toHaveBeenCalledTimes(1);
    });
  });
});

describe("the IAP proxy credential", () => {
  const PROXY_TOKEN = "proxy-token-fixture";

  it("sends the proxy token ahead of the user's bearer on a GET", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, { sandboxes: [] }),
    );

    await listSandboxesViaHttp(BASE, BEARER, PROXY_TOKEN);

    const headers = fetchMock.mock.calls[0][1]?.headers as Record<
      string,
      string
    >;
    expect(headers).toEqual({
      "Proxy-Authorization": `Bearer ${PROXY_TOKEN}`,
      Authorization: `Bearer ${BEARER}`,
      Accept: "application/json",
    });
    expect(Object.keys(headers)[0]).toBe("Proxy-Authorization");
  });

  it("sends it on a call with a body too, keeping the content type", async () => {
    const fetchMock = stubFetch(async () => jsonResponse(200, {}));

    await patchSandboxViaHttp(BASE, BEARER, PROXY_TOKEN, ULID, {
      displayName: null,
      idleMinutes: 45,
      destroyAfterRestingMinutes: 0,
    });

    const headers = fetchMock.mock.calls[0][1]?.headers as Record<
      string,
      string
    >;
    expect(headers).toEqual({
      "Proxy-Authorization": `Bearer ${PROXY_TOKEN}`,
      Authorization: `Bearer ${BEARER}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    });
    expect(Object.keys(headers)[0]).toBe("Proxy-Authorization");
  });

  it("sends the user's bearer alone when there is no proxy token", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, { sandboxes: [] }),
    );

    await listSandboxesViaHttp(BASE, BEARER, null);

    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({
      Authorization: `Bearer ${BEARER}`,
      Accept: "application/json",
    });
  });
});

describe("a redirect answered to a sandbox control call", () => {
  it.each([
    {
      name: "a 302 with a Location",
      answer: () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://elsewhere.test/sandboxes" },
        }),
      status: 302,
    },
    {
      name: "a browser's opaque redirect",
      answer: createOpaqueRedirectResponse,
      status: 0,
    },
  ])(
    "reads $name as a network error and follows nothing",
    async ({ answer, status }) => {
      const fetchMock = stubFetch(async () => answer());

      await expect(listSandboxesViaHttp(BASE, BEARER, null)).resolves.toEqual({
        kind: "network-error",
        detail: `the control plane answered HTTP ${status} without a typed refusal`,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][1]?.redirect).toBe("manual");
    },
  );
});

describe("sandboxWakeReady", () => {
  const A = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";
  const B = "5c0d3e8a-7a52-4f0b-9e1d-6a3b2c1d0e9f";
  const awakeRow = {
    ...sandboxSummarySchema.parse(SUMMARY),
    state: "awake" as const,
    frozen: false,
    guestConfigured: true,
    wakeOperationId: A,
  };

  it.each([
    { name: "A's Awake for A", row: awakeRow, id: A, expected: true },
    {
      name: "an unknown guest, which the contract reads as ready",
      row: { ...awakeRow, guestConfigured: null },
      id: A,
      expected: true,
    },
    {
      name: "an unmarked Awake for no known wake (null)",
      row: { ...awakeRow, wakeOperationId: undefined },
      id: null,
      expected: true,
    },
    {
      name: "an unmarked Awake for no known wake (undefined)",
      row: { ...awakeRow, wakeOperationId: undefined },
      id: undefined,
      expected: true,
    },
    {
      name: "B's Awake for A",
      row: { ...awakeRow, wakeOperationId: B },
      id: A,
      expected: false,
    },
    {
      name: "an Awake that lost its id for A",
      row: { ...awakeRow, wakeOperationId: undefined },
      id: A,
      expected: false,
    },
    {
      name: "a guest explicitly not configured",
      row: { ...awakeRow, guestConfigured: false },
      id: A,
      expected: false,
    },
    {
      name: "a frozen row",
      row: { ...awakeRow, frozen: true },
      id: A,
      expected: false,
    },
    {
      name: "a resting row",
      row: { ...awakeRow, state: "stopped" as const },
      id: A,
      expected: false,
    },
    {
      name: "a row still starting",
      row: { ...awakeRow, state: "starting" as const },
      id: A,
      expected: false,
    },
  ])("answers $expected for $name", ({ row, id, expected }) => {
    expect(sandboxWakeReady(row, id)).toBe(expected);
  });
});
