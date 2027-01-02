import {
  SANDBOX_BOOKING_PROGRESS_HEADER,
  SANDBOX_BOOKING_PROGRESS_HEADER_VALUE,
} from "@traycer/protocol/host/sandbox-booking";
import {
  SANDBOX_MACOS_HEADER,
  SANDBOX_MACOS_HEADER_VALUE,
} from "@traycer/protocol/host/sandbox-control";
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
  decodeSandboxBooking,
  SANDBOX_FROZEN_MESSAGE,
  cancelSandboxWakeViaHttp,
  createSandboxViaHttp,
  createStagingLinuxCandidateViaHttp,
  destroySandboxViaHttp,
  ensureSandboxAwake,
  exchangeSandboxList,
  fetchSandboxBookingsViaHttp,
  fetchSandboxBookingOffersViaHttp,
  fetchSandboxBookingReceiptViaHttp,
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
  sandboxWakeRefusalMessage,
  updateSandboxVersionPolicyViaHttp,
  SANDBOX_VERB_FETCH_TIMEOUT_MS,
  SANDBOX_WAKE_TIMEOUT_DETAIL,
  sandboxWakeRenewal,
  WINDOWS_SANDBOX_CREATE_READY_TIMEOUT_MS,
  type EnsureSandboxAwakeDeps,
  type SandboxDialFacts,
  type SandboxVerbFetchResult,
  type SandboxWakeBudget,
  type SandboxWakeLimit,
} from "../sandbox-control";
import {
  SANDBOX_RESUME_SLOT_UNAVAILABLE,
  SANDBOX_RESUME_UNANSWERED,
  SANDBOX_START_SLOT_UNAVAILABLE,
  SANDBOX_START_UNANSWERED,
  sandboxSummarySchema,
} from "@traycer/protocol/host/sandbox-control";
import {
  SANDBOX_MAC_ROW_WIRE,
  SANDBOX_MACOS_LIST_WIRE,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-macos-routes";
import {
  BOOKED_MAC_ROW,
  BOOKING_CATALOGUE,
  BOOKING_LIST,
  ACCESS_REFUSAL,
  BALANCE_REFUSAL,
  EMPTY_BOOKING,
  FAILED_PURCHASE,
  FREE_RETRY_BOOKING,
  LIMIT_REFUSAL,
  LOST_REUSE,
  PARTIAL_RETURN,
  PENDING_BOOKING,
  PENDING_ORDER,
  PURCHASE_REQUEST,
  REUSE_OFFER,
  SETTLED_RETURN,
  STOCK_REFUSAL,
  TERM_OFFER,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-booking";
import { RETURN_DAY_COST } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-booking-usage";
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
      sandbox: expect.objectContaining({ id: wake.id, state: "starting" }),
      wakeOperationId: WAKE_OPERATION_ID,
    });
  });

  it.each(["suspend", "stop", "resume", "start"] as const)(
    "asks %s to answer once recorded, beside the gesture and the capacity opt-in",
    async (verb) => {
      const fetchMock = stubFetch(async () =>
        jsonResponse(202, { sandbox: SUMMARY }),
      );
      await runSandboxVerbViaHttp(
        BASE,
        BEARER,
        null,
        SUMMARY.id,
        verb,
        "send",
        VERB_TIMEOUT_MS,
        true,
        true,
      );
      expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
        gesture: "send",
        ...(verb === "start" || verb === "resume"
          ? { waitForCapacity: true }
          : {}),
        answerOnceRecorded: true,
      });
    },
  );

  it("sends no answerOnceRecorded unless asked", async () => {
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
      false,
      false,
    );
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe("{}");
  });

  it("sends force only for an explicit suspend and retains answerOnceRecorded", async () => {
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
      false,
      true,
      true,
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      answerOnceRecorded: true,
      force: true,
    });

    await runSandboxVerbViaHttp(
      BASE,
      BEARER,
      null,
      SUMMARY.id,
      "resume",
      null,
      VERB_TIMEOUT_MS,
      false,
      true,
      true,
    );
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      answerOnceRecorded: true,
    });

    await runSandboxVerbViaHttp(
      BASE,
      BEARER,
      null,
      SUMMARY.id,
      "suspend",
      null,
      VERB_TIMEOUT_MS,
      false,
      true,
      false,
    );
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toEqual({
      answerOnceRecorded: true,
    });
  });

  it("sends force on a stop, as signing out everywhere asks", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(200, { sandbox: SUMMARY }),
    );
    await runSandboxVerbViaHttp(
      BASE,
      BEARER,
      null,
      SUMMARY.id,
      "stop",
      null,
      VERB_TIMEOUT_MS,
      false,
      true,
      true,
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      answerOnceRecorded: true,
      force: true,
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
      ),
    ).toEqual({
      kind: "ok",
      settled: true,
      state: SUMMARY.state,
      sandbox: expect.objectContaining({ id: SUMMARY.id }),
    });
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
      ),
    ).toEqual({
      kind: "ok",
      settled: true,
      state: "stopped",
      sandbox: expect.objectContaining({ state: "stopped" }),
    });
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
      ),
    ).toEqual({ kind: "ok", settled: true, state: null });
  });

  it.each([
    { name: "a body that does not parse", body: {} },
    {
      name: "another sandbox's awake row",
      body: { sandbox: { ...SUMMARY, id: "sbx_2" } },
    },
    {
      name: "its own row still starting",
      body: { sandbox: { ...SUMMARY, state: "starting" } },
    },
  ])("does not read a Start's 200 with $name as settled", async ({ body }) => {
    stubFetch(async () => jsonResponse(200, body));
    const result = await runSandboxVerbViaHttp(
      BASE,
      BEARER,
      null,
      "sbx_1",
      "start",
      null,
      VERB_TIMEOUT_MS,
    );
    expect(result).toMatchObject({ kind: "ok", settled: false });
  });

  it("reads a Resume's 200 with its own awake row as settled", async () => {
    stubFetch(async () => jsonResponse(200, { sandbox: SUMMARY }));
    expect(
      await runSandboxVerbViaHttp(
        BASE,
        BEARER,
        null,
        "sbx_1",
        "resume",
        null,
        VERB_TIMEOUT_MS,
      ),
    ).toEqual({
      kind: "ok",
      settled: true,
      state: "awake",
      sandbox: expect.objectContaining({ id: SUMMARY.id }),
    });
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
      ),
    ).toEqual({
      kind: "ok",
      settled: false,
      state: SUMMARY.state,
      sandbox: expect.objectContaining({ id: SUMMARY.id }),
    });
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
    stubFetch(async () =>
      jsonResponse(409, {
        code: "sandbox_busy",
        forceSuspendSupported: true,
      }),
    );
    const result = await runSandboxVerbViaHttp(
      BASE,
      BEARER,
      null,
      "sbx_1",
      "suspend",
      null,
      VERB_TIMEOUT_MS,
    );
    expect(result).toMatchObject({
      kind: "refused",
      status: 409,
      code: "sandbox_busy",
      forceSuspendSupported: true,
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
      ),
    ).toEqual({ kind: "unauthorized" });
  });

  it("carries filesStillSaving: true from a 502 refusal's sandbox operation and omits it when absent", async () => {
    const operation = {
      at: 1_791_000_020_000,
      fromState: "stopped",
      state: "stopped",
      cause: "wake",
      outcomeCause: "failure",
      outcomeDetail: SANDBOX_START_SLOT_UNAVAILABLE,
      actor: null,
      gesture: null,
    };
    stubFetch(async () =>
      jsonResponse(502, {
        code: "provider_failed",
        failureCode: SANDBOX_START_SLOT_UNAVAILABLE,
        sandbox: { operation: { ...operation, filesStillSaving: true } },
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
      ),
    ).toEqual({
      kind: "refused",
      status: 502,
      code: "provider_failed",
      reason: null,
      failureCode: SANDBOX_START_SLOT_UNAVAILABLE,
      filesStillSaving: true,
      shortfallMc: null,
      creditSource: null,
      newRateMcPerHour: null,
      currentAwakeBurnMcPerHour: null,
      message: null,
    });

    for (const body of [
      {
        code: "provider_failed",
        failureCode: SANDBOX_START_SLOT_UNAVAILABLE,
      },
      {
        code: "provider_failed",
        failureCode: SANDBOX_START_SLOT_UNAVAILABLE,
        sandbox: { operation },
      },
    ]) {
      stubFetch(async () => jsonResponse(502, body));
      const plain = await runSandboxVerbViaHttp(
        BASE,
        BEARER,
        null,
        "sbx_1",
        "start",
        null,
        VERB_TIMEOUT_MS,
      );
      expect(plain).toEqual({
        kind: "refused",
        status: 502,
        code: "provider_failed",
        reason: null,
        failureCode: SANDBOX_START_SLOT_UNAVAILABLE,
        shortfallMc: null,
        creditSource: null,
        newRateMcPerHour: null,
        currentAwakeBurnMcPerHour: null,
        message: null,
      });
      expect(plain).not.toHaveProperty("filesStillSaving");
    }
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
      ),
    ).resolves.toMatchObject({
      kind: "ok",
      settled: true,
      state: SUMMARY.state,
    });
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

  it("sends the offline-only precondition (onlyIfIdle=offline) and preserves the typed CAS conflict", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(409, {
        code: "sandbox_transition_conflict",
        sandboxId: "sbx_1",
        state: "suspended",
      }),
    );
    expect(
      await destroySandboxViaHttp(BASE, BEARER, null, "sbx_1", "offline", true),
    ).toMatchObject({
      kind: "refused",
      status: 409,
      code: "sandbox_transition_conflict",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      `${BASE}/api/sandboxes/sbx_1?onlyIfIdle=offline`,
    );
    expect(fetchMock.mock.calls[0][1]?.body).toBe(
      JSON.stringify({ answerOnceRecorded: true }),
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

  it("asks for the answered row in the body and returns the row the server sends", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(202, { sandbox: SUMMARY }),
    );
    expect(
      await destroySandboxViaHttp(BASE, BEARER, null, "sbx_1", false, true),
    ).toMatchObject({
      kind: "ok",
      settled: false,
      sandbox: expect.objectContaining({ id: SUMMARY.id }),
    });
    expect(fetchMock.mock.calls[0][1]?.body).toBe(
      JSON.stringify({ answerOnceRecorded: true }),
    );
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
  const team = { type: "TEAM", teamId: "acme" } as const;
  const personal = { type: "PERSONAL" } as const;
  it.each([
    [team, {}, "network-error"],
    [personal, {}, "network-error"],
    [team, { payerTeamId: "other" }, "network-error"],
    [team, { id: "sbx_other", payerTeamId: "acme" }, "network-error"],
    [team, { payerTeamId: "acme" }, "ok"],
    [personal, { payerTeamId: null }, "ok"],
    [personal, { payerTeamId: "acme" }, "network-error"],
  ] as const)(
    "checks the requested payer %j against the returned row %j",
    async (accountContext, payer, kind) => {
      const request = {
        displayName: null,
        idleMinutes: null,
        destroyAfterRestingMinutes: null,
        accountContext,
      };
      const fetchMock = stubFetch(async () =>
        jsonResponse(200, {
          sandbox: { ...SUMMARY, state: "suspended", ...payer },
        }),
      );
      const result = await patchSandboxViaHttp(
        BASE,
        BEARER,
        null,
        "sbx_1",
        request,
      );
      expect(result.kind).toBe(kind);
      expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual(
        request,
      );
    },
  );

  it.each([
    [204, "ok"],
    [200, "network-error"],
    [409, "refused"],
  ] as const)("checks Hide acknowledgement %s", async (status, kind) => {
    const request = {
      hideDiskWarningForStopId: "stop-a",
      displayName: null,
      idleMinutes: null,
      destroyAfterRestingMinutes: null,
    };
    const fetchMock = stubFetch(async () =>
      status === 204
        ? new Response(null, { status })
        : jsonResponse(status, { code: "sandbox_transition_conflict" }),
    );
    expect(
      (await patchSandboxViaHttp(BASE, BEARER, null, "sbx_1", request)).kind,
    ).toBe(kind);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual(
      request,
    );
  });
  it.each([{}, { sandbox: { ...SUMMARY, payerTeamId: "other" } }])(
    "PATCHes settings without requiring a payer confirmation from %j",
    async (body) => {
      const fetchMock = stubFetch(async () => jsonResponse(200, body));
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
    },
  );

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

  it("negotiates version 2 and reads today's net and booking return beside the gross", async () => {
    const fetchMock = stubFetch(async () => jsonResponse(200, RETURN_DAY_COST));

    expect(
      await fetchSandboxCostsViaHttp(BASE, BEARER, null, null),
    ).toStrictEqual({ kind: "ok", costs: RETURN_DAY_COST });
    const [, init] = fetchMock.mock.calls[0];
    expect(new Headers(init?.headers).get("x-traycer-sandbox-cost")).toBe("2");
  });

  it("refuses a malformed version 2 answer rather than reading it as the old one", async () => {
    stubFetch(async () =>
      jsonResponse(200, {
        ...RETURN_DAY_COST,
        todayYoursNetMillicredits: -0.5,
      }),
    );

    expect(
      await fetchSandboxCostsViaHttp(BASE, BEARER, null, null),
    ).toMatchObject({ kind: "network-error" });
  });

  it.each([
    {
      timezone: "America/Los_Angeles",
      query: "?timezone=America%2FLos_Angeles",
    },
    { timezone: null, query: "" },
  ])(
    "asks for the list's cost with timezone $timezone",
    async ({ timezone, query }) => {
      const fetchMock = stubFetch(async () => jsonResponse(200, COSTS));
      await fetchSandboxCostsViaHttp(BASE, BEARER, null, timezone);
      expect(String(fetchMock.mock.calls[0][0])).toBe(
        `${BASE}/api/sandboxes/cost${query}`,
      );
    },
  );

  it.each([
    { timezone: "Asia/Kolkata", query: "?timezone=Asia%2FKolkata" },
    { timezone: null, query: "" },
  ])(
    "asks for one sandbox's cost with timezone $timezone",
    async ({ timezone, query }) => {
      const fetchMock = stubFetch(async () => jsonResponse(404, {}));
      await fetchSandboxCostViaHttp(BASE, BEARER, null, "sbx_1", timezone);
      expect(String(fetchMock.mock.calls[0][0])).toBe(
        `${BASE}/api/sandboxes/sbx_1/cost${query}`,
      );
    },
  );

  it("parses the user's cost view", async () => {
    const fetchMock = stubFetch(async () => jsonResponse(200, COSTS));
    const result = await fetchSandboxCostsViaHttp(BASE, BEARER, null, null);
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
    const result = await fetchSandboxCostsViaHttp(BASE, BEARER, null, null);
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
    const result = await fetchSandboxCostViaHttp(
      BASE,
      BEARER,
      null,
      "sbx_1",
      null,
    );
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
    expect(await fetchSandboxCostsViaHttp(BASE, BEARER, null, null)).toEqual({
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

describe("a row's setupBuild through every call that answers a row", () => {
  const rowBody = (sandbox: object): object => ({ sandbox });
  const calls: ReadonlyArray<{
    readonly name: string;
    readonly body: (sandbox: object) => object;
    readonly read: () => Promise<object | undefined>;
  }> = [
    {
      name: "list",
      body: (sandbox) => ({ sandboxes: [sandbox] }),
      read: async () => {
        const result = await listSandboxesViaHttp(BASE, BEARER, null);
        return result.kind === "ok" ? result.response.sandboxes[0] : undefined;
      },
    },
    {
      name: "get",
      body: rowBody,
      read: async () => {
        const result = await fetchSandboxViaHttp(BASE, BEARER, null, ULID);
        return result.kind === "ok" ? result.sandbox : undefined;
      },
    },
    {
      name: "lifecycle verb",
      body: rowBody,
      read: async () => {
        const result = await runSandboxVerbViaHttp(
          BASE,
          BEARER,
          null,
          ULID,
          "suspend",
          null,
          VERB_TIMEOUT_MS,
        );
        return result.kind === "ok" ? result.sandbox : undefined;
      },
    },
    {
      name: "destroy",
      body: rowBody,
      read: async () => {
        const result = await destroySandboxViaHttp(
          BASE,
          BEARER,
          null,
          ULID,
          false,
          true,
        );
        return result.kind === "ok" ? result.sandbox : undefined;
      },
    },
    {
      name: "create",
      body: (sandbox) => ({ sandboxId: ULID, hostId: SUMMARY.hostId, sandbox }),
      read: async () => {
        const result = await createSandboxViaHttp(BASE, BEARER, null, {
          os: "linux",
          cpus: 2,
          memoryMb: 4096,
          diskMb: null,
          region: null,
          displayName: "build-box",
          idleMinutes: null,
          burst: true,
          createdByHostId: null,
          createdByAgentId: null,
          environmentId: null,
          destroyAfterRestingMinutes: null,
          createdByTaskId: null,
          clientRequestId: null,
        });
        return result.kind === "ok" ? result.accepted.sandbox : undefined;
      },
    },
    {
      name: "Automations read",
      body: (sandbox) => ({ available: true, sandbox }),
      read: async () => {
        const result = await getSandboxAutomationViaHttp(
          BASE,
          BEARER,
          null,
          null,
        );
        return result.kind === "ok"
          ? (result.automation.sandbox ?? undefined)
          : undefined;
      },
    },
    {
      name: "Automations open",
      body: rowBody,
      read: async () => {
        const result = await openSandboxAutomationViaHttp(
          BASE,
          BEARER,
          null,
          null,
        );
        return result.kind === "ok" ? result.sandbox : undefined;
      },
    },
  ];

  it.each(calls)(
    "$name keeps true and false and leaves an unsent field absent",
    async ({ name, body, read }) => {
      const seen: unknown[] = [];
      for (const sent of [{ setupBuild: true }, { setupBuild: false }, {}]) {
        stubFetch(async () =>
          jsonResponse(200, body({ ...SUMMARY, id: ULID, ...sent })),
        );
        const sandbox = await read();
        if (sandbox === undefined) throw new Error(`${name} answered no row`);
        seen.push("setupBuild" in sandbox ? sandbox.setupBuild : "absent");
      }
      expect(seen).toEqual([true, false, "absent"]);
    },
  );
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
    expect(wake).toHaveBeenLastCalledWith(
      "sbx_1",
      "resume",
      5_000,
      false,
      expect.any(AbortSignal),
    );

    const started = await ensureSandboxAwake(
      deps({
        initial: { ...suspended, state: "stopped" },
        wake,
        reads: [awake],
      }),
    );
    expect(started).toEqual({ kind: "awake" });
    expect(wake).toHaveBeenLastCalledWith(
      "sbx_1",
      "start",
      5_000,
      false,
      expect.any(AbortSignal),
    );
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
    expect(wake).toHaveBeenLastCalledWith(
      "sbx_1",
      "start",
      5_000,
      false,
      expect.any(AbortSignal),
    );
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
    expect(wake).toHaveBeenCalledWith(
      "sbx_1",
      "resume",
      4_300,
      false,
      expect.any(AbortSignal),
    );
  });

  it("passes the whole budget to a wake sent the moment it starts", async () => {
    const wake = vi.fn(async () => ok);

    await ensureSandboxAwake(
      deps({ initial: suspended, wake, reads: [awake] }),
    );

    expect(wake).toHaveBeenCalledWith(
      "sbx_1",
      "resume",
      5_000,
      false,
      expect.any(AbortSignal),
    );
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

  it.each([true, false] as const)(
    "carries filesStillSaving (%s) from a 502 wake refusal and omits it when absent",
    async (filesStillSaving) => {
      const outcome = await ensureSandboxAwake(
        deps({
          initial: suspended,
          wake: async () => ({
            kind: "refused",
            status: 502,
            code: "provider_failed",
            reason: null,
            failureCode: SANDBOX_RESUME_SLOT_UNAVAILABLE,
            ...(filesStillSaving ? { filesStillSaving: true as const } : {}),
            shortfallMc: null,
            creditSource: null,
            newRateMcPerHour: null,
            currentAwakeBurnMcPerHour: null,
            message: null,
          }),
          reads: [awake],
        }),
      );
      expect(outcome).toEqual({
        kind: "failed",
        detail: "the control plane refused the wake (provider_failed)",
        failureCode: SANDBOX_RESUME_SLOT_UNAVAILABLE,
        ...(filesStillSaving ? { filesStillSaving: true } : {}),
      });
      if (!filesStillSaving) {
        expect(outcome).not.toHaveProperty("filesStillSaving");
      }
    },
  );

  it.each([
    {
      label: "with filesStillSaving: true",
      filesStillSaving: true,
      enriched: true,
    },
    {
      label: "without filesStillSaving on the operation",
      filesStillSaving: false,
      enriched: true,
    },
    {
      label: "with no operation enrichment",
      filesStillSaving: false,
      enriched: false,
    },
  ] as const)(
    "carries filesStillSaving from a polled resting row $label",
    async ({ filesStillSaving, enriched }) => {
      const outcome = await ensureSandboxAwake(
        deps({
          initial: suspended,
          wake: async () => ok,
          reads: [
            {
              ...suspended,
              state: "suspended",
              failureCode: SANDBOX_RESUME_SLOT_UNAVAILABLE,
              lastTransitionAt: suspended.lastTransitionAt + 1,
              operation: enriched
                ? {
                    at: suspended.lastTransitionAt + 1,
                    fromState: "resuming",
                    state: "suspended",
                    cause: "wake",
                    outcomeCause: "failure",
                    outcomeDetail: SANDBOX_RESUME_SLOT_UNAVAILABLE,
                    ...(filesStillSaving
                      ? { filesStillSaving: true as const }
                      : {}),
                    actor: null,
                    gesture: null,
                  }
                : null,
            },
          ],
        }),
      );
      expect(outcome).toEqual({
        kind: "failed",
        detail: "the sandbox stopped before it was awake",
        failureCode: SANDBOX_RESUME_SLOT_UNAVAILABLE,
        ...(filesStillSaving ? { filesStillSaving: true } : {}),
      });
      if (!filesStillSaving) {
        expect(outcome).not.toHaveProperty("filesStillSaving");
      }
    },
  );

  describe("a wake answered awake", () => {
    const answeredRow = sandboxSummarySchema.parse({
      ...SUMMARY,
      wakeOperationId: WAKE_OPERATION_ID,
      lastTransitionAt: suspended.lastTransitionAt + 1,
    });

    it.each([
      { name: "without", waitForCapacity: false },
      { name: "with", waitForCapacity: true },
    ])(
      "ends on the answer with no list read, $name a capacity wait",
      async ({ waitForCapacity }) => {
        const initial = waitForCapacity ? supported : suspended;
        const base = deps({
          initial,
          wake: async () => ({
            kind: "ok",
            settled: true,
            sandbox: answeredRow,
            wakeOperationId: WAKE_OPERATION_ID,
          }),
          reads: [awake],
        });
        const readFacts = vi.fn(base.readFacts);
        // The observer beside a held capacity POST is left in its first pause.
        const sleep = vi.fn(
          waitForCapacity
            ? () => new Promise<void>(() => undefined)
            : base.sleep,
        );
        const reported = Promise.withResolvers<void>();
        const onAnsweredAwake = vi.fn(() => reported.promise);
        let ended = false;
        const outcome = ensureSandboxAwake({
          ...base,
          supportsCapacityWait: waitForCapacity,
          readFacts,
          sleep,
          onAnsweredAwake,
        }).finally(() => {
          ended = true;
        });

        await vi.waitFor(() => expect(onAnsweredAwake).toHaveBeenCalled());
        expect(onAnsweredAwake.mock.calls).toEqual([[answeredRow]]);
        expect(ended).toBe(false);
        reported.resolve();

        expect(await outcome).toEqual({ kind: "awake" });
        expect(readFacts).not.toHaveBeenCalled();
        expect(sleep).toHaveBeenCalledTimes(waitForCapacity ? 1 : 0);
      },
    );

    it("rejects the wake when taking the answered row fails", async () => {
      const failure = new Error("row not taken");

      await expect(
        ensureSandboxAwake({
          ...deps({
            initial: suspended,
            wake: async () => ({
              kind: "ok",
              settled: true,
              sandbox: answeredRow,
              wakeOperationId: WAKE_OPERATION_ID,
            }),
            reads: [awake],
          }),
          onAnsweredAwake: async () => {
            throw failure;
          },
        }),
      ).rejects.toBe(failure);
    });

    it.each([
      {
        name: "is not settled",
        initial: suspended,
        settled: false,
        sandbox: answeredRow,
      },
      {
        name: "has no row",
        initial: suspended,
        settled: true,
        sandbox: undefined,
      },
      {
        name: "has a row that is not awake",
        initial: suspended,
        settled: true,
        sandbox: { ...answeredRow, state: "resuming" as const },
      },
      {
        name: "has a frozen row",
        initial: suspended,
        settled: true,
        sandbox: { ...answeredRow, frozen: true },
      },
      {
        name: "has another sandbox's row",
        initial: suspended,
        settled: true,
        sandbox: { ...answeredRow, id: "sbx_2" },
      },
      {
        name: "has a row with no operation id",
        initial: suspended,
        settled: true,
        sandbox: { ...answeredRow, wakeOperationId: undefined },
      },
      {
        name: "repeats the starting row's operation id",
        initial: { ...suspended, wakeOperationId: WAKE_OPERATION_ID },
        settled: true,
        sandbox: answeredRow,
      },
      {
        name: "has a row that has not moved on",
        initial: suspended,
        settled: true,
        sandbox: {
          ...answeredRow,
          lastTransitionAt: suspended.lastTransitionAt,
        },
      },
      {
        name: "has a row older than the starting one",
        initial: suspended,
        settled: true,
        sandbox: {
          ...answeredRow,
          lastTransitionAt: suspended.lastTransitionAt - 1,
        },
      },
    ])(
      "leaves the outcome to the list when the answer $name",
      async ({ initial, settled, sandbox }) => {
        const base = deps({
          initial,
          wake: async () => ({
            kind: "ok",
            settled,
            sandbox,
            wakeOperationId: sandbox?.wakeOperationId,
          }),
          reads: [awake],
        });
        const readFacts = vi.fn(base.readFacts);
        const onAnsweredAwake = vi.fn(async () => undefined);

        const outcome = await ensureSandboxAwake({
          ...base,
          readFacts,
          onAnsweredAwake,
        });

        expect(outcome).toEqual({ kind: "awake" });
        expect(readFacts).toHaveBeenCalledTimes(1);
        expect(base.clock.t).toBe(1_000);
        expect(onAnsweredAwake).not.toHaveBeenCalled();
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
    it.each([
      { host: false, initial: supported, expected: false },
      { host: true, initial: suspended, expected: false },
      { host: true, initial: supported, expected: true },
    ])(
      "opts in only with host and row support ($host, $initial.capacityWaitSupported)",
      async ({ host, initial, expected }) => {
        const wake = vi.fn(async () => ok);
        await ensureSandboxAwake({
          ...deps({ initial, wake, reads: [awake] }),
          supportsCapacityWait: host,
        });
        expect(wake).toHaveBeenCalledWith(
          "sbx_1",
          "resume",
          5_000,
          expected,
          expect.any(AbortSignal),
        );
      },
    );

    it("joins a matching queue without a verb and reports it once", async () => {
      const wake = vi.fn(async () => ok);
      const onCapacityWait = vi.fn();
      const outcome = await ensureSandboxAwake({
        ...deps({ initial: queued, wake, reads: [queued, awake] }),
        supportsCapacityWait: true,
        onCapacityWait,
      });

      expect(outcome).toEqual({ kind: "awake" });
      expect(wake).not.toHaveBeenCalled();
      expect(onCapacityWait.mock.calls).toEqual([["sbx_1", WAKE_OPERATION_ID]]);
    });

    it("observes a queue past the launch budget while the POST is pending", async () => {
      const reply = Promise.withResolvers<SandboxVerbFetchResult>();
      const wake = vi.fn(() => reply.promise);
      const base = deps({
        initial: supported,
        wake,
        reads: [...Array.from({ length: 8 }, () => queued), launching, awake],
      });
      const onCapacityWait = vi.fn();
      const outcome = await ensureSandboxAwake({
        ...base,
        supportsCapacityWait: true,
        onCapacityWait,
      });
      reply.resolve(ok);

      expect(outcome).toEqual({ kind: "awake" });
      expect(base.clock.t).toBeGreaterThan(5_000);
      expect(onCapacityWait.mock.calls).toEqual([["sbx_1", WAKE_OPERATION_ID]]);
      expect(wake).toHaveBeenCalledTimes(1);
    });

    it.each([
      {
        name: "after claim",
        reads: [
          { ...launching, lastTransitionAt: queued.lastTransitionAt + 1 },
          queued,
        ],
      },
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
      expect(
        await ensureSandboxAwake({ ...base, supportsCapacityWait: true }),
      ).toEqual({ kind: "failed", detail: SANDBOX_WAKE_TIMEOUT_DETAIL });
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
          awake,
        ],
      });
      const outcome = await ensureSandboxAwake({
        ...base,
        supportsCapacityWait: true,
        onCapacityWait: (id, op) => onCapacityWait(id, op, base.clock.t),
      });

      expect(outcome).toEqual({ kind: "awake" });
      expect(onCapacityWait.mock.calls).toEqual([
        ["sbx_1", WAKE_OPERATION_ID, 4_000],
      ]);
    });

    it("joins an exact queue after a transition-conflict response", async () => {
      const onCapacityWait = vi.fn();
      const outcome = await ensureSandboxAwake({
        ...deps({
          initial: supported,
          wake: async () => ({
            kind: "refused",
            status: 409,
            code: "sandbox_transition_conflict",
            reason: null,
            shortfallMc: null,
            creditSource: null,
            newRateMcPerHour: null,
            currentAwakeBurnMcPerHour: null,
            message: null,
          }),
          reads: [queued, awake],
        }),
        supportsCapacityWait: true,
        onCapacityWait,
      });

      expect(outcome).toEqual({ kind: "awake" });
      expect(onCapacityWait).toHaveBeenCalledTimes(1);
    });

    describe("a queue that is re-parked, and a stale reply", () => {
      const BUDGET_MS = 1_754_000; // 29m14s, a supported row's wakeBudgetMs
      const HEALTHY_MS = 2_309_000; // 38m29s of healthy queue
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
      function allowance(base: {
        readonly clock: { readonly t: number };
      }): Pick<EnsureSandboxAwakeDeps, "limit" | "pollIntervalMs"> {
        return {
          pollIntervalMs: POLL_MS,
          limit: {
            kind: "budget",
            timeoutMs: BUDGET_MS,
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
        "stops an opted-in $verb whose unqueued launch outlasts its allowance plus one renewal",
        async ({ from, state }) => {
          const wake = vi.fn<EnsureSandboxAwakeDeps["wake"]>(async () => ok);
          const base = deps({
            initial: { ...supported, state: from, wakeBudgetMs: BUDGET_MS },
            wake,
            // A healthy queue after the pre-queue time must not rescue it.
            reads: [
              ...repeat(Math.ceil((2 * BUDGET_MS) / POLL_MS) + 10, {
                ...launching,
                state,
              }),
              ...repeat(Math.ceil(HEALTHY_MS / POLL_MS), { ...queued, state }),
              awake,
            ],
          });

          const outcome = await ensureSandboxAwake({
            ...base,
            ...allowance(base),
            supportsCapacityWait: true,
          });

          expect(outcome).toEqual({
            kind: "failed",
            detail: SANDBOX_WAKE_TIMEOUT_DETAIL,
          });
          expect(base.clock.t).toBeGreaterThanOrEqual(BUDGET_MS);
          expect(base.clock.t).toBeLessThan(2 * BUDGET_MS);
        },
      );

      it.each([
        { verb: "resume", from: "suspended", state: "resuming" },
        { verb: "start", from: "stopped", state: "starting" },
      ] as const)(
        "keeps an opted-in $verb past 38m29s while it waits for capacity",
        async ({ verb, from, state }) => {
          const reply = Promise.withResolvers<SandboxVerbFetchResult>();
          const wake = vi.fn<EnsureSandboxAwakeDeps["wake"]>(
            () => reply.promise,
          );
          const polls = Math.ceil(HEALTHY_MS / POLL_MS);
          const base = deps({
            initial: { ...supported, state: from, wakeBudgetMs: BUDGET_MS },
            wake,
            reads: [...repeat(polls, { ...queued, state }), awake],
          });
          const onCapacityWait = vi.fn();
          const outcome = await ensureSandboxAwake({
            ...base,
            ...allowance(base),
            supportsCapacityWait: true,
            onCapacityWait,
          });
          reply.resolve(ok);
          expect(outcome).toEqual({ kind: "awake" });
          expect(base.clock.t).toBeGreaterThan(HEALTHY_MS);
          expect(wake).toHaveBeenCalledExactlyOnceWith(
            "sbx_1",
            verb,
            expect.any(Number),
            true,
            expect.any(AbortSignal),
          );
          expect(onCapacityWait).toHaveBeenCalledTimes(1);
        },
      );

      describe("which polled rows renew the wait", () => {
        it.each([
          {
            name: "a repeated unqueued supported row does not renew again",
            rows: [launching, launching, launching],
            renews: [true, false, false],
          },
          {
            name: "a matching queue keeps renewing",
            rows: [queued, queued, queued],
            renews: [true, true, true],
          },
          {
            name: "a claim newer than the queue renews once",
            rows: [queued, claimed, claimed],
            renews: [true, true, false],
          },
          {
            name: "a claim replayed after the queue returns does not reset the claim, and the queue keeps renewing",
            rows: [queued, claimed, parked, claimed, parked],
            renews: [true, true, true, false, true],
          },
        ])("$name", ({ rows, renews }) => {
          const renew = sandboxWakeRenewal();

          expect(rows.map((row) => renew(row))).toEqual(renews);
        });
      });

      it("bounds active reads that lack an affirmative reservation", async () => {
        const base = deps({
          initial: supported,
          wake: async () => ok,
          reads: [{ ...launching, capacityWaitSupported: undefined }],
        });
        expect(
          await ensureSandboxAwake({ ...base, supportsCapacityWait: true }),
        ).toEqual({
          kind: "failed",
          detail: SANDBOX_WAKE_TIMEOUT_DETAIL,
        });
      });

      it("renews once for a re-parked queue newer than the prior queue and as new as the claim, with the same operation and since", async () => {
        // The claim's whole allowance passes but two seconds, then the queue
        // is parked again and stays healthy past the old deadline.
        const base = deps({
          initial: supported,
          wake: async () => ok,
          reads: [
            queued,
            claimed,
            ...repeat(BUDGET_MS / POLL_MS - 2, claimed),
            ...repeat(6, parked),
            { ...awake, lastTransitionAt: parked.lastTransitionAt + 1 },
          ],
        });

        const outcome = await ensureSandboxAwake({
          ...base,
          ...allowance(base),
          supportsCapacityWait: true,
        });

        expect(outcome).toEqual({ kind: "awake" });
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
          ...allowance(base),
          supportsCapacityWait: true,
        });

        expect(outcome).toEqual({
          kind: "failed",
          detail: SANDBOX_WAKE_TIMEOUT_DETAIL,
        });
      });

      it("does not bind a deliberate new press to the id a stale 202 repeats from the previous wake", async () => {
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
            { ...awake, lastTransitionAt: newer.lastTransitionAt + 1 },
          ],
        });

        const outcome = await ensureSandboxAwake({
          ...base,
          supportsCapacityWait: true,
          onCapacityWait,
        });

        expect(outcome).toEqual({ kind: "awake" });
        expect(wake).toHaveBeenCalledTimes(1);
        expect(onCapacityWait.mock.calls).toEqual([["sbx_1", replacement]]);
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
          supportsCapacityWait: true,
        });
        expect(answer).toEqual(expected);
        expect(wake).not.toHaveBeenCalled();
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
              { ...awake, lastTransitionAt: old.lastTransitionAt + 2 },
              null,
            ],
          }),
          new AbortController().signal,
        ),
        supportsCapacityWait: true,
      });
      expect(outcome).toEqual({ kind: "awake" });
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
        supportsCapacityWait: true,
        onCapacityWait,
      });
      expect(outcome.kind).toBe("failed");
      expect(onCapacityWait).not.toHaveBeenCalled();
      expect(wake).toHaveBeenCalledTimes(1);
    });

    it("aborts the wake's request signal at the request's own cutoff while the wait goes on", async () => {
      vi.useFakeTimers();
      try {
        let wakeSignal: AbortSignal | undefined;
        const base = deps({
          initial: supported,
          wake: (_id, _verb, _timeoutMs, _waitForCapacity, signal) => {
            wakeSignal = signal;
            return new Promise<SandboxVerbFetchResult>(() => undefined);
          },
          reads: [queued],
        });
        let settled = false;
        void ensureSandboxAwake({
          ...base,
          supportsCapacityWait: true,
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        }).then(() => {
          settled = true;
        });

        await vi.advanceTimersByTimeAsync(4_999);
        expect(wakeSignal?.aborted).toBe(false);

        await vi.advanceTimersByTimeAsync(1);
        expect(wakeSignal?.aborted).toBe(true);
        expect(settled).toBe(false);
      } finally {
        vi.useRealTimers();
      }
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
        supportsCapacityWait: true,
        readFacts: () => {
          entered.resolve();
          return new Promise<SandboxDialFacts | null>(() => undefined);
        },
      });

      await entered.promise;
      controller.abort();

      expect(await pending).toEqual({ kind: "stopped" });
      controlled.spend();
    });

    it("observes Awake after a single stalled read times out", async () => {
      vi.useFakeTimers();
      try {
        const controller = new AbortController();
        const base = deps({
          initial: queued,
          wake: async () => ok,
          reads: [awake],
        });
        let reads = 0;
        const pending = ensureSandboxAwake({
          ...untilStopped(base, controller.signal),
          supportsCapacityWait: true,
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          readFacts: () => {
            reads += 1;
            return reads === 1
              ? new Promise<SandboxDialFacts | null>(() => undefined)
              : Promise.resolve({
                  ...awake,
                  lastTransitionAt: queued.lastTransitionAt + 1,
                });
          },
        });

        await vi.advanceTimersByTimeAsync(
          LIST_TIMEOUT_MS + 2 * base.pollIntervalMs,
        );

        expect(await pending).toEqual({ kind: "awake" });
        expect(reads).toBe(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps polling after read timeouts until the wake budget expires", async () => {
      vi.useFakeTimers();
      try {
        const controller = new AbortController();
        const base = deps({
          initial: queued,
          wake: async () => ok,
          reads: [awake],
        });
        let settled = false;
        const pending = ensureSandboxAwake({
          ...untilStopped(base, controller.signal),
          supportsCapacityWait: true,
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          readFacts: () =>
            new Promise<SandboxDialFacts | null>(() => undefined),
        }).then((outcome) => {
          settled = true;
          return outcome;
        });

        // One read's 10s timeout is not the wake's limit.
        await vi.advanceTimersByTimeAsync(LIST_TIMEOUT_MS * 3);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(SANDBOX_VERB_FETCH_TIMEOUT_MS);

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

    await listSandboxesViaHttp(
      BASE,
      BEARER,
      PROXY_TOKEN,
      "sandbox-page:user-action",
    );

    const headers = fetchMock.mock.calls[0][1]?.headers as Record<
      string,
      string
    >;
    expect(headers).toEqual({
      "Proxy-Authorization": `Bearer ${PROXY_TOKEN}`,
      Authorization: `Bearer ${BEARER}`,
      "x-traycer-list-read": "sandbox-page:user-action",
      Accept: "application/json",
      "x-traycer-sandbox-macos": "1",
      "x-traycer-booking-progress": "1",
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
      "x-traycer-sandbox-macos": "1",
      "x-traycer-booking-progress": "1",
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
      "x-traycer-list-read": "shared-client:user-action",
      Accept: "application/json",
      "x-traycer-sandbox-macos": "1",
      "x-traycer-booking-progress": "1",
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

describe("sandboxWakeRefusalMessage", () => {
  const FILES_STILL_SAVING =
    "This sandbox's files are still being saved, so it can't start yet. Try again in a few minutes.";
  const NO_ROOM =
    "No room to start this sandbox right now. Its files are safe.";
  const UNANSWERED =
    "This sandbox hasn't started yet. It may still start by itself, and its files are unchanged. If it doesn't, try again in a few minutes.";

  it.each([
    [SANDBOX_START_SLOT_UNAVAILABLE, true, FILES_STILL_SAVING],
    [SANDBOX_RESUME_SLOT_UNAVAILABLE, true, FILES_STILL_SAVING],
    [SANDBOX_START_SLOT_UNAVAILABLE, false, NO_ROOM],
    [SANDBOX_RESUME_SLOT_UNAVAILABLE, false, NO_ROOM],
    [SANDBOX_START_UNANSWERED, false, UNANSWERED],
    [SANDBOX_RESUME_UNANSWERED, true, UNANSWERED],
    [
      "start:firecracker-node-template-mismatch",
      false,
      "The sandbox image failed verification. The sandbox was stopped.",
    ],
    ["start:provider-timeout", true, null],
    [null, true, null],
    [undefined, false, null],
  ] as const)(
    "orders files-still-saving, no-room, unanswered and image verification for %s (saving: %s)",
    (failureCode, filesStillSaving, expected) => {
      expect(sandboxWakeRefusalMessage(failureCode, filesStillSaving)).toBe(
        expected,
      );
    },
  );
});

describe("the macOS opt-in", () => {
  const sends: ReadonlyArray<{
    readonly name: string;
    readonly send: () => Promise<unknown>;
  }> = [
    {
      name: "list",
      send: () => listSandboxesViaHttp(BASE, BEARER, null, undefined),
    },
    ...[
      { name: "list read", body: null, fallback: false },
      { name: "list check", body: "{}", fallback: false },
      { name: "list fallback", body: null, fallback: true },
    ].map(({ name, body, fallback }) => ({
      name,
      send: () =>
        exchangeSandboxList(BASE, null, {
          bearer: BEARER,
          read: "shared-client:user-action",
          body,
          timeoutMs: LIST_TIMEOUT_MS,
          fallback,
        }),
    })),
    {
      name: "get",
      send: () => fetchSandboxViaHttp(BASE, BEARER, null, ULID),
    },
    {
      name: "catalogue",
      send: () => fetchSandboxCatalogueViaHttp(BASE, BEARER, null, null),
    },
    {
      name: "verb",
      send: () =>
        runSandboxVerbViaHttp(
          BASE,
          BEARER,
          null,
          ULID,
          "stop",
          null,
          VERB_TIMEOUT_MS,
        ),
    },
    {
      name: "keep",
      send: () => keepSandboxViaHttp(BASE, BEARER, null, ULID),
    },
    {
      name: "destroy",
      send: () => destroySandboxViaHttp(BASE, BEARER, null, ULID, false),
    },
  ];

  it.each(sends)("$name asks for Macs", async ({ send }) => {
    const fetchMock = stubFetch(async () => jsonResponse(500, {}));

    await send();

    expect(fetchMock).toHaveBeenCalled();
    for (const [, init] of fetchMock.mock.calls) {
      expect(new Headers(init?.headers).get("x-traycer-sandbox-macos")).toBe(
        "1",
      );
      expect(new Headers(init?.headers).get("x-traycer-booking-progress")).toBe(
        "1",
      );
    }
  });

  it("reads a route list holding a Mac", async () => {
    stubFetch(async () => jsonResponse(200, SANDBOX_MACOS_LIST_WIRE));

    const result = await listSandboxesViaHttp(BASE, BEARER, null, undefined);

    if (result.kind !== "ok") throw new Error(`list failed: ${result.kind}`);
    expect(result.response.sandboxes.map((row) => row.os)).toEqual([
      "linux",
      "windows",
      "macos",
    ]);
  });

  it("reads a single Mac row", async () => {
    stubFetch(async () => jsonResponse(200, { sandbox: SANDBOX_MAC_ROW_WIRE }));

    expect(
      await fetchSandboxViaHttp(BASE, BEARER, null, SANDBOX_MAC_ROW_WIRE.id),
    ).toMatchObject({ kind: "ok", sandbox: { os: "macos" } });
  });
});

describe("fetchSandboxBookingReceiptViaHttp", () => {
  const receipt = {
    bookingId: BOOKED_MAC_ROW.booking.bookingId,
    coverage: "partial",
    sandboxLabel: "Build Mac",
    status: "active",
    terms: [],
  };

  it("reads the scoped receipt using the Mac reader capability", async () => {
    const fetchMock = stubFetch(async () => jsonResponse(200, receipt));

    expect(
      await fetchSandboxBookingReceiptViaHttp(
        BASE,
        BEARER,
        null,
        "env_personal",
        receipt.bookingId,
      ),
    ).toStrictEqual({ kind: "ok", ...receipt });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(
      `${BASE}/api/sandboxes/bookings/${receipt.bookingId}/receipt?environmentId=env_personal`,
    );
    expect(init?.method).toBe("GET");
    expect(new Headers(init?.headers).get(SANDBOX_MACOS_HEADER)).toBe(
      SANDBOX_MACOS_HEADER_VALUE,
    );
  });

  it("rejects a receipt for a different booking ID", async () => {
    stubFetch(async () => jsonResponse(200, receipt));

    expect(
      await fetchSandboxBookingReceiptViaHttp(
        BASE,
        BEARER,
        null,
        "env_personal",
        "booking-other",
      ),
    ).toMatchObject({ kind: "network-error" });
  });

  const { booking, createdAt } = BOOKED_MAC_ROW;
  const restored = {
    kind: "restored",
    amountMc: 25,
    receiptId: "restore-1",
    paidAtMs: booking.paidUntil,
    destination: "original",
    expiry: { kind: "none" },
  };
  const source = { source: "bonus", capturedMc: 100, effects: [restored] };
  const captured = {
    termId: "term-1",
    ordinal: 1,
    model: booking.model,
    region: booking.region,
    termDays: booking.termDays,
    wallet: { kind: "personal" },
    paidFromMs: createdAt,
    paidUntilMs: booking.paidUntil,
    returnReason: "mac_loss",
    state: "captured",
    capturedAtMs: createdAt,
    capturedMc: 100,
    returns: {
      targetMc: 25,
      restoredMc: 25,
      grantedMc: 0,
      voidedMc: 0,
      outstandingMc: 0,
      pending: false,
    },
    sources: [source],
  };
  const otherTerm = {
    ...captured,
    termId: "term-2",
    ordinal: 2,
    returns: null,
    sources: [{ ...source, effects: [] }],
  };
  const statement = { ...receipt, coverage: "complete", status: "ended" };

  function readCapture(term: object) {
    stubFetch(async () =>
      jsonResponse(200, { ...statement, terms: [term, otherTerm] }),
    );
    return fetchSandboxBookingReceiptViaHttp(
      BASE,
      BEARER,
      null,
      "env_personal",
      receipt.bookingId,
    );
  }

  it("preserves a receipt with a future wallet kind", async () => {
    const result = await readCapture({
      ...captured,
      wallet: { kind: "future" },
    });

    expect(result).toStrictEqual({
      kind: "ok",
      ...statement,
      terms: [{ ...captured, wallet: { kind: "unknown" } }, otherTerm],
    });
  });

  it("keeps the amount of a future effect without classifying it as a payment", async () => {
    const result = await readCapture({
      ...captured,
      sources: [{ ...source, effects: [{ ...restored, kind: "future" }] }],
    });

    expect(result).toStrictEqual({
      kind: "ok",
      ...statement,
      terms: [
        {
          ...captured,
          sources: [
            { ...source, effects: [{ kind: "unknown", amountMc: 25 }] },
          ],
        },
        otherTerm,
      ],
    });
  });

  it("preserves a known effect with a future expiry kind", async () => {
    function withExpiry(kind: string) {
      return {
        ...captured,
        sources: [{ ...source, effects: [{ ...restored, expiry: { kind } }] }],
      };
    }

    expect(await readCapture(withExpiry("future"))).toStrictEqual({
      kind: "ok",
      ...statement,
      terms: [withExpiry("unknown"), otherTerm],
    });
  });

  it("rejects a future effect whose amount breaks the return sum", async () => {
    expect(
      await readCapture({
        ...captured,
        sources: [{ ...source, effects: [{ kind: "future", amountMc: 24 }] }],
      }),
    ).toMatchObject({ kind: "network-error" });
  });

  it("rejects a malformed effect of a known kind", async () => {
    expect(
      await readCapture({
        ...captured,
        sources: [{ ...source, effects: [{ ...restored, receiptId: "" }] }],
      }),
    ).toMatchObject({ kind: "network-error" });
  });
});

describe("booking shapes", () => {
  it("reads only the environment's booking rows and reuse offers with the negotiated headers", async () => {
    const request = stubFetch(async (url) =>
      jsonResponse(
        200,
        url.includes("/offers?")
          ? { offers: [REUSE_OFFER], prices: [{ ignored: true }] }
          : { bookings: [BOOKED_MAC_ROW.booking, EMPTY_BOOKING] },
      ),
    );
    expect(
      await fetchSandboxBookingsViaHttp(BASE, BEARER, null, "env_personal"),
    ).toEqual({
      kind: "ok",
      bookings: [BOOKED_MAC_ROW.booking, EMPTY_BOOKING],
    });
    expect(
      await fetchSandboxBookingOffersViaHttp(
        BASE,
        BEARER,
        null,
        "env_personal",
      ),
    ).toEqual({ kind: "ok", offers: [REUSE_OFFER] });
    expect(request.mock.calls.map(([url]) => String(url))).toEqual([
      BASE + "/api/sandboxes/bookings?environmentId=env_personal",
      BASE + "/api/sandboxes/bookings/offers?environmentId=env_personal",
    ]);
    for (const [, init] of request.mock.calls) {
      expect(init?.method).toBe("GET");
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe("Bearer " + BEARER);
      expect(headers.get(SANDBOX_BOOKING_PROGRESS_HEADER)).toBe(
        SANDBOX_BOOKING_PROGRESS_HEADER_VALUE,
      );
      expect(headers.get(SANDBOX_MACOS_HEADER)).toBe(
        SANDBOX_MACOS_HEADER_VALUE,
      );
    }
  });
  it("does not turn missing or malformed booking answers into empty results", async () => {
    stubFetch(async () =>
      jsonResponse(200, { offers: [{ ...REUSE_OFFER, generation: -1 }] }),
    );
    expect(
      (await fetchSandboxBookingsViaHttp(BASE, BEARER, null, "env_personal"))
        .kind,
    ).toBe("network-error");
    expect(
      (
        await fetchSandboxBookingOffersViaHttp(
          BASE,
          BEARER,
          null,
          "env_personal",
        )
      ).kind,
    ).toBe("network-error");
  });
  it("list: reads a booked row beside a booking with no sandbox", async () => {
    const bookings = [PENDING_ORDER, FREE_RETRY_BOOKING];
    stubFetch(async () => jsonResponse(200, { ...BOOKING_LIST, bookings }));

    const result = await listSandboxesViaHttp(BASE, BEARER, null);

    if (result.kind !== "ok") throw new Error("expected the list");
    expect(result.response.sandboxes[0]?.booking).toStrictEqual(
      BOOKED_MAC_ROW.booking,
    );
    expect(result.response.bookings).toStrictEqual(bookings);
  });

  it("list: tells a missing auto-renew from false, and refuses null", async () => {
    const unsaid = Object.fromEntries(
      Object.entries(EMPTY_BOOKING).filter(([key]) => key !== "autoRenew"),
    );
    stubFetch(async () =>
      jsonResponse(200, { sandboxes: [], bookings: [unsaid] }),
    );
    const missing = await listSandboxesViaHttp(BASE, BEARER, null);
    if (missing.kind !== "ok") throw new Error("expected the list");
    expect(missing.response.bookings).toStrictEqual([unsaid]);

    stubFetch(async () =>
      jsonResponse(200, {
        sandboxes: [],
        bookings: [{ ...EMPTY_BOOKING, autoRenew: null }],
      }),
    );
    expect((await listSandboxesViaHttp(BASE, BEARER, null)).kind).toBe(
      "network-error",
    );
  });

  it("catalogue: reads a term offer", async () => {
    stubFetch(async () => jsonResponse(200, BOOKING_CATALOGUE));

    const result = await fetchSandboxCatalogueViaHttp(BASE, BEARER, null, null);

    if (result.kind !== "ok") throw new Error("expected the catalogue");
    expect(result.catalogue.termOffers).toStrictEqual([
      TERM_OFFER,
      REUSE_OFFER,
    ]);
  });

  it("booking: reads a pending operation that names no row or host", () => {
    expect(decodeSandboxBooking(202, PENDING_BOOKING)).toStrictEqual({
      kind: "ok",
      response: PENDING_BOOKING,
    });
  });

  it("booking: reads a failed operation as an answer, not a refusal", () => {
    expect(decodeSandboxBooking(200, LOST_REUSE)).toStrictEqual({
      kind: "ok",
      response: LOST_REUSE,
    });
  });

  it.each([BALANCE_REFUSAL, LIMIT_REFUSAL, STOCK_REFUSAL, ACCESS_REFUSAL])(
    "booking: reads a settled $operation.paymentRefusal refusal at HTTP 409",
    (answer) => {
      expect(decodeSandboxBooking(409, answer)).toStrictEqual({
        kind: "ok",
        response: answer,
      });
    },
  );

  it("booking: reads a keyed reservation failure at HTTP 409 with both return stages", () => {
    for (const returned of [PARTIAL_RETURN, SETTLED_RETURN]) {
      const answer = {
        operation: { ...FAILED_PURCHASE.operation, returns: [returned] },
      };

      expect(decodeSandboxBooking(409, answer)).toStrictEqual({
        kind: "ok",
        response: answer,
      });
    }
  });

  it("booking: answers a refusal and an unreadable body as other calls do", () => {
    expect(
      decodeSandboxBooking(402, { code: "insufficient_credit" }),
    ).toMatchObject({
      kind: "refused",
      status: 402,
      code: "insufficient_credit",
    });
    expect(decodeSandboxBooking(202, { operation: {} }).kind).toBe(
      "network-error",
    );
  });

  it("create: a pending operation is no accepted sandbox, and is sent once", async () => {
    const fetchMock = stubFetch(async () => jsonResponse(202, PENDING_BOOKING));

    const result = await createSandboxViaHttp(BASE, BEARER, null, {
      os: "macos",
      cpus: 12,
      memoryMb: 32_768,
      diskMb: null,
      region: null,
      displayName: PURCHASE_REQUEST.displayName,
      idleMinutes: null,
      burst: false,
      createdByHostId: null,
      createdByAgentId: null,
      environmentId: null,
      destroyAfterRestingMinutes: null,
      createdByTaskId: null,
      clientRequestId: PURCHASE_REQUEST.clientRequestId,
    });

    expect(result).toEqual({
      kind: "network-error",
      detail: "the create answer did not match the contract",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
