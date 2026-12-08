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
  createSandboxViaHttp,
  destroySandboxViaHttp,
  ensureSandboxAwake,
  fetchSandboxCatalogueViaHttp,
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
  type EnsureSandboxAwakeDeps,
  type SandboxDialFacts,
  type SandboxVerbFetchResult,
  type SandboxWakeBudget,
} from "../sandbox-control";
import { createOpaqueRedirectResponse } from "../../test-fixtures/opaque-redirect";

const BASE = "https://server.example.test";
const BEARER = "user-jwt";
/** A request timeout the tests that do not examine it pass. */
const VERB_TIMEOUT_MS = 60_000;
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
      amountDue: null,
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
      amountDue: null,
      message: null,
    });
  });

  const AMOUNT_DUE_BODY = {
    code: "insufficient_credit",
    reason: "amount-due",
    payerScope: { kind: "personal" },
    payerDueMillicredits: 37_000,
    balanceMc: null,
    shortfallMc: null,
    creditSource: "personal",
    requiredMc: 120,
    newRateMcPerHour: 120,
    currentAwakeBurnMcPerHour: 0,
  };

  it.each([
    { payerScope: { kind: "personal" }, creditSource: "personal" },
    {
      payerScope: { kind: "team", environmentId: "env_1" },
      creditSource: "team",
    },
  ])(
    "carries a $payerScope.kind payer's amount due on the refusal",
    async ({ payerScope, creditSource }) => {
      stubFetch(async () =>
        jsonResponse(402, { ...AMOUNT_DUE_BODY, payerScope, creditSource }),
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
      ).toMatchObject({
        kind: "refused",
        amountDue: { payerScope, payerDueMillicredits: 37_000 },
      });
    },
  );

  it.each([
    {
      name: "a payer scope this build does not know",
      override: { payerScope: { kind: "organization" } },
    },
    { name: "no payerScope", override: { payerScope: undefined } },
    {
      name: "no payerDueMillicredits",
      override: { payerDueMillicredits: undefined },
    },
    { name: "another reason", override: { reason: "denied" } },
  ])(
    "keeps the credit refusal with no amount due for $name",
    async ({ override }) => {
      stubFetch(async () =>
        jsonResponse(402, { ...AMOUNT_DUE_BODY, ...override }),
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
      ).toMatchObject({
        kind: "refused",
        code: "insufficient_credit",
        amountDue: null,
      });
    },
  );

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
      amountDue: null,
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

  async function fetchCosts(body: unknown) {
    stubFetch(async () => jsonResponse(200, body));
    const result = await fetchSandboxCostsViaHttp(BASE, BEARER, null);
    if (result.kind !== "ok") throw new Error("expected ok");
    return result.costs;
  }

  const [row] = COSTS.sandboxes;
  const TWO_ROWS = [row, { ...row, sandboxId: "sbx_2" }];
  const PAYER_DUE = {
    personalMillicredits: 37_000,
    teams: [
      { environmentId: "env_1", dueMillicredits: 0 },
      { environmentId: "env_2", dueMillicredits: null },
    ],
  };

  it("reads an answer from before amount due as no payer total and nothing due per row", async () => {
    const costs = await fetchCosts({ ...COSTS, sandboxes: TWO_ROWS });

    expect(costs.payerDue).toBeNull();
    expect(costs.sandboxes.map((cost) => cost.dueMillicredits)).toEqual([0, 0]);
  });

  it("keeps the payer totals and a row's amount due", async () => {
    const costs = await fetchCosts({
      ...COSTS,
      sandboxes: [{ ...row, dueMillicredits: 370 }],
      payerDue: PAYER_DUE,
    });

    expect(costs.payerDue).toEqual(PAYER_DUE);
    expect(costs.sandboxes[0].dueMillicredits).toBe(370);
  });

  it.each([
    {
      name: "a negative amount",
      payerDue: { ...PAYER_DUE, personalMillicredits: -1 },
    },
    {
      name: "a string amount",
      payerDue: { ...PAYER_DUE, personalMillicredits: "37000" },
    },
    {
      name: "an empty environmentId",
      payerDue: {
        ...PAYER_DUE,
        teams: [{ environmentId: "", dueMillicredits: 0 }],
      },
    },
  ])(
    "drops payer totals with $name and keeps every row",
    async ({ payerDue }) => {
      const costs = await fetchCosts({
        ...COSTS,
        sandboxes: TWO_ROWS,
        payerDue,
      });

      expect(costs.payerDue).toBeNull();
      expect(costs.sandboxes).toMatchObject(TWO_ROWS);
    },
  );

  it("reads an unreadable row amount as untotalled and keeps the row's figures", async () => {
    const costs = await fetchCosts({
      ...COSTS,
      sandboxes: [{ ...row, dueMillicredits: "370" }],
    });

    expect(costs.sandboxes).toMatchObject([{ ...row, dueMillicredits: null }]);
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
      amountDue: null,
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
    readonly reads: readonly (SandboxDialFacts | null)[];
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
      now: () => clock.t,
      pollIntervalMs: 1_000,
      timeoutMs: 5_000,
      // A budget that never runs out on its own: the clock-driven deadline
      // is what ends a wake unless a test hands in a spendable one.
      startBudget: () => ({
        elapsed: new Promise<void>(() => undefined),
        cancel: () => undefined,
      }),
    };
  }

  const suspended: SandboxDialFacts = {
    sandboxId: "sbx_1",
    state: "suspended",
    frozen: false,
  };
  const awake: SandboxDialFacts = { ...suspended, state: "awake" };
  const ok: SandboxVerbFetchResult = { kind: "ok", settled: true };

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
          amountDue: null,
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
    expect(wake).toHaveBeenLastCalledWith("sbx_1", "resume", 5_000);

    const started = await ensureSandboxAwake(
      deps({
        initial: { ...suspended, state: "stopped" },
        wake,
        reads: [awake],
      }),
    );
    expect(started).toEqual({ kind: "awake" });
    expect(wake).toHaveBeenLastCalledWith("sbx_1", "start", 5_000);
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
    expect(wake).toHaveBeenLastCalledWith("sbx_1", "start", 5_000);
  });

  it("passes the wake what is left of its budget: the timeout minus the time already spent", async () => {
    const wake = vi.fn(async () => ok);
    const base = deps({ initial: suspended, wake, reads: [awake] });
    // Every read of the clock costs 700 ms of fake time, so the deadline is
    // taken at t = 0 and the verb is sent at t = 700.
    const ticking = {
      ...base,
      now: () => {
        const t = base.clock.t;
        base.clock.t += 700;
        return t;
      },
    };

    const outcome = await ensureSandboxAwake(ticking);

    expect(outcome).toEqual({ kind: "awake" });
    // timeoutMs 5_000 - 700.
    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledWith("sbx_1", "resume", 4_300);
  });

  it("passes the whole budget to a wake sent the moment it starts", async () => {
    const wake = vi.fn(async () => ok);

    await ensureSandboxAwake(
      deps({ initial: suspended, wake, reads: [awake] }),
    );

    expect(wake).toHaveBeenCalledWith("sbx_1", "resume", 5_000);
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
          amountDue: null,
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
      amountDue: null,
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
      amountDue: null,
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

  describe("the wake budget covers the lifecycle verb", () => {
    it("starts the budget for the whole timeout before the verb is sent", async () => {
      const order: string[] = [];
      const controlled = controlledBudget();
      const outcome = await ensureSandboxAwake({
        ...deps({
          initial: suspended,
          wake: async () => {
            order.push("wake");
            return ok;
          },
          reads: [awake],
        }),
        startBudget: (ms) => {
          order.push(`budget:${ms}`);
          return controlled.start(ms);
        },
      });

      expect(outcome).toEqual({ kind: "awake" });
      expect(order).toEqual(["budget:5000", "wake"]);
      expect(controlled.start).toHaveBeenCalledTimes(1);
    });

    it("fails the wake as timed out when the verb's own request outlives the budget", async () => {
      const controlled = controlledBudget();
      const readFacts = vi.fn(async () => awake);
      const pending = ensureSandboxAwake({
        ...deps({
          initial: suspended,
          // A request that never answers: the old budget only started after it.
          wake: () => new Promise<SandboxVerbFetchResult>(() => undefined),
          reads: [awake],
        }),
        readFacts,
        startBudget: controlled.start,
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
        ...deps({ initial: suspended, wake: async () => ok, reads: [awake] }),
        readFacts: () => new Promise<SandboxDialFacts | null>(() => undefined),
        startBudget: controlled.start,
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
        await ensureSandboxAwake({
          ...deps({ initial: awake, wake, reads: [awake] }),
          startBudget: controlled.start,
        }),
      ).toEqual({ kind: "awake" });
      expect(
        await ensureSandboxAwake({
          ...deps({
            initial: { ...suspended, frozen: true },
            wake,
            reads: [awake],
          }),
          startBudget: controlled.start,
        }),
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
        amountDue: null,
        message: null,
      };
      const cases: readonly {
        readonly name: string;
        readonly build: () => EnsureSandboxAwakeDeps;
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
        const outcome = await ensureSandboxAwake({
          ...testCase.build(),
          startBudget: controlled.start,
        });
        expect(outcome.kind, testCase.name).toBe(testCase.kind);
        expect(controlled.cancel, testCase.name).toHaveBeenCalledTimes(1);
      }
    });

    it("releases the budget when the verb throws", async () => {
      const controlled = controlledBudget();
      await expect(
        ensureSandboxAwake({
          ...deps({
            initial: suspended,
            wake: async () => {
              throw new Error("socket closed");
            },
            reads: [awake],
          }),
          startBudget: controlled.start,
        }),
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
