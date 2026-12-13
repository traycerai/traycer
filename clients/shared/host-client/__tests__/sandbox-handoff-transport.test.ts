import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  runSandboxHandoffViaHttp,
  sandboxHandoffRequestSchema,
  type SandboxHandoffRequest,
} from "../sandbox-control";

const BASE = "https://server.example.test";
const BEARER = "user-jwt";
const SANDBOX_ID = "01jbz8k3m4n5p6q7r8s9t0vwxy";
const OPERATION_KEY = "01JBZ8K3M4N5P6Q7R8S9T0VWXY";
const REQUEST_KEY = "7b1f6a52-2d0e-4a43-9c1f-5e8d3b2a1c90";
const BINDING_HASH = "a".repeat(64);

const STATUS_BODY = {
  operationKey: OPERATION_KEY,
  kind: "give",
  phase: "planned",
  allocationId: "alloc_1",
  revision: 3,
  bindingHash: BINDING_HASH,
  quote: {
    sourceRetainedMcPerHour: 2,
    destinationStartAwakeMcPerHour: 120,
    destinationCeilingAwakeMcPerHour: 120,
    retentionDays: 7,
  },
  expiresAt: 1_791_000_600_000,
  destinationMode: "fresh",
  approvals: { source: false, destination: false },
  sourceSandboxId: SANDBOX_ID,
  destinationSandboxId: null,
  failure: null,
  updatedAt: 1_791_000_000_000,
};

const PLAN: HandoffOf<"plan"> = {
  verb: "plan",
  sandboxId: SANDBOX_ID,
  body: {
    kind: "give",
    destinationEnvironmentId: "env_team",
    destination: { mode: "fresh" },
    retentionDays: 7,
    requestKey: REQUEST_KEY,
  },
};
const ACCEPT: HandoffOf<"accept"> = {
  verb: "accept",
  operationKey: OPERATION_KEY,
  body: { expectedRevision: 3, bindingHash: BINDING_HASH, side: "source" },
};
const EXECUTE: HandoffOf<"execute"> = {
  verb: "execute",
  operationKey: OPERATION_KEY,
  body: { expectedRevision: 3, bindingHash: BINDING_HASH },
};
const CANCEL: HandoffOf<"cancel"> = {
  verb: "cancel",
  operationKey: OPERATION_KEY,
  body: { expectedRevision: 3 },
};
const STATUS: HandoffOf<"status"> = {
  verb: "status",
  operationKey: OPERATION_KEY,
};

type HandoffOf<V extends SandboxHandoffRequest["verb"]> = Extract<
  SandboxHandoffRequest,
  { readonly verb: V }
>;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubFetch(
  respond: (url: string, init: RequestInit) => Promise<Response>,
): Mock<typeof fetch> {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) =>
    respond(String(input), init ?? {}),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function run(request: SandboxHandoffRequest) {
  return runSandboxHandoffViaHttp(BASE, BEARER, null, request);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("runSandboxHandoffViaHttp routes", () => {
  it.each([
    {
      name: "plan",
      request: PLAN,
      method: "POST",
      path: `/api/sandboxes/${SANDBOX_ID}/handoff`,
      body: PLAN.body,
    },
    {
      name: "accept",
      request: ACCEPT,
      method: "POST",
      path: `/api/sandboxes/handoffs/${OPERATION_KEY}/accept`,
      body: ACCEPT.body,
    },
    {
      name: "execute",
      request: EXECUTE,
      method: "POST",
      path: `/api/sandboxes/handoffs/${OPERATION_KEY}/execute`,
      body: EXECUTE.body,
    },
    {
      name: "cancel",
      request: CANCEL,
      method: "POST",
      path: `/api/sandboxes/handoffs/${OPERATION_KEY}/cancel`,
      body: CANCEL.body,
    },
    {
      name: "status",
      request: STATUS,
      method: "GET",
      path: `/api/sandboxes/handoffs/${OPERATION_KEY}`,
      body: null,
    },
  ])(
    "sends $name to its route with the user bearer",
    async ({ request, method, path, body }) => {
      const fetchMock = stubFetch(async () => jsonResponse(200, STATUS_BODY));

      const result = await run(request);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(String(url)).toBe(`${BASE}${path}`);
      expect(init?.method).toBe(method);
      expect(init?.headers).toMatchObject({
        Authorization: `Bearer ${BEARER}`,
      });
      if (body === null) {
        expect(init?.body ?? null).toBeNull();
      } else {
        expect(JSON.parse(String(init?.body))).toEqual(body);
      }
      expect(result).toMatchObject({
        kind: "ok",
        accepted: false,
        status: { operationKey: OPERATION_KEY, phase: "planned" },
      });
    },
  );
});

describe("runSandboxHandoffViaHttp answers", () => {
  it("reads accepted only from a 202", async () => {
    stubFetch(async () => jsonResponse(202, STATUS_BODY));
    expect(await run(EXECUTE)).toMatchObject({ kind: "ok", accepted: true });
  });

  it("keeps a 403 handoff refusal's code and reason instead of reading a lost sign-in", async () => {
    stubFetch(async () =>
      jsonResponse(403, { code: "handoff_refused", reason: "seat-required" }),
    );
    expect(await run(ACCEPT)).toMatchObject({
      kind: "refused",
      status: 403,
      code: "handoff_refused",
      reason: "seat-required",
    });
  });

  it("answers an untyped 404 as handoff_unavailable", async () => {
    stubFetch(async () => jsonResponse(404, {}));
    expect(await run(PLAN)).toMatchObject({
      kind: "refused",
      status: 404,
      code: "handoff_unavailable",
      reason: null,
    });
  });

  it("keeps a typed 404 as its own code", async () => {
    stubFetch(async () => jsonResponse(404, { code: "handoff_not_found" }));
    expect(await run(STATUS)).toMatchObject({
      kind: "refused",
      status: 404,
      code: "handoff_not_found",
    });
  });

  it("answers 401 as unauthorized even with a handoff code", async () => {
    stubFetch(async () =>
      jsonResponse(401, { code: "handoff_refused", reason: "seat-required" }),
    );
    expect(await run(STATUS)).toMatchObject({
      kind: "unauthorized",
      status: 401,
    });
  });

  it("answers a success body off the contract as a network error", async () => {
    stubFetch(async () => jsonResponse(200, { operationKey: OPERATION_KEY }));
    expect(await run(STATUS)).toEqual({
      kind: "network-error",
      detail: "the handoff answer did not match the contract",
    });
  });

  it("answers a phase this build does not know as a network error", async () => {
    stubFetch(async () =>
      jsonResponse(200, { ...STATUS_BODY, phase: "teleporting" }),
    );
    expect(await run(STATUS)).toMatchObject({ kind: "network-error" });
  });
});

describe("runSandboxHandoffViaHttp ids", () => {
  it.each(["", ".", "..", "a/b", "a%2Fb", "odd id"])(
    "refuses the sandbox id %j before any request",
    async (sandboxId) => {
      const fetchMock = stubFetch(async () => jsonResponse(200, STATUS_BODY));
      const result = await run({ ...PLAN, sandboxId });
      expect(result).toMatchObject({ kind: "network-error" });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe("sandboxHandoffRequestSchema", () => {
  it("accepts each well-formed verb", () => {
    for (const request of [PLAN, ACCEPT, EXECUTE, CANCEL, STATUS]) {
      expect(sandboxHandoffRequestSchema.safeParse(request).success).toBe(true);
    }
  });

  it.each([
    {
      name: "an unknown verb",
      request: { verb: "teleport", operationKey: OPERATION_KEY },
    },
    {
      name: "an operation key that is not a ULID",
      request: { ...STATUS, operationKey: "../../etc" },
    },
    {
      name: "an accept body with an unknown side",
      request: { ...ACCEPT, body: { ...ACCEPT.body, side: "both" } },
    },
    {
      name: "an accept body with a short binding hash",
      request: { ...ACCEPT, body: { ...ACCEPT.body, bindingHash: "abc" } },
    },
    {
      name: "an execute body with an extra key",
      request: { ...EXECUTE, body: { ...EXECUTE.body, extra: true } },
    },
    {
      name: "a give plan with no destination environment",
      request: {
        verb: "plan",
        sandboxId: SANDBOX_ID,
        body: {
          kind: "give",
          destination: { mode: "fresh" },
          retentionDays: 7,
          requestKey: REQUEST_KEY,
        },
      },
    },
    {
      name: "a retention term outside 7 and 30",
      request: {
        ...PLAN,
        body: { ...PLAN.body, retentionDays: 14 },
      },
    },
  ])("rejects $name", ({ request }) => {
    expect(sandboxHandoffRequestSchema.safeParse(request).success).toBe(false);
  });
});
