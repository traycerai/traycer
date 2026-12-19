import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  parseSandboxOwnershipStep,
  runSandboxOwnershipViaHttp,
  type SandboxOwnershipStep,
} from "../sandbox-control";

const BASE = "https://server.example.test";
const BEARER = "user-jwt";
const DIGEST = "a".repeat(64);
const SANDBOX_ID = "01jbz8k3m4n5p6q7r8s9t0vwxy";

const PREVIEW: SandboxOwnershipStep = {
  kind: "preview",
  sandboxId: SANDBOX_ID,
  request: {
    direction: "give",
    observedSharingGeneration: 7,
    targetEnvironmentId: "env-team",
  },
};
const CONFIRM: SandboxOwnershipStep = {
  kind: "confirm",
  sandboxId: SANDBOX_ID,
  request: {
    direction: "give",
    observedSharingGeneration: 7,
    give: {
      targetEnvironmentId: "env-team",
      disclosureVersion: 4,
      disclosureHash: DIGEST,
    },
  },
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubFetch(response: () => Response): Mock<typeof fetch> {
  const fetchMock = vi.fn<typeof fetch>(async () => response());
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("runSandboxOwnershipViaHttp", () => {
  it("POSTs a preview's request to the preview route and answers available", async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, {}));
    expect(
      await runSandboxOwnershipViaHttp(BASE, BEARER, null, PREVIEW),
    ).toEqual({ kind: "ok", outcome: "available" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(
      `${BASE}/api/sandboxes/${SANDBOX_ID}/ownership/preview`,
    );
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual(PREVIEW.request);
  });

  it.each([
    [200, "done"],
    [202, "pending"],
  ] as const)("answers a confirm's %i as %s", async (status, outcome) => {
    const fetchMock = stubFetch(() =>
      jsonResponse(status, { ownerChange: { outcome } }),
    );
    expect(
      await runSandboxOwnershipViaHttp(BASE, BEARER, null, CONFIRM),
    ).toEqual({ kind: "ok", outcome });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`${BASE}/api/sandboxes/${SANDBOX_ID}/ownership`);
    expect(JSON.parse(String(init?.body))).toEqual(CONFIRM.request);
  });

  it("hands a 409 owner_change_unavailable to the caller as a refusal", async () => {
    stubFetch(() => jsonResponse(409, { code: "owner_change_unavailable" }));
    expect(
      await runSandboxOwnershipViaHttp(BASE, BEARER, null, CONFIRM),
    ).toMatchObject({
      kind: "refused",
      status: 409,
      code: "owner_change_unavailable",
    });
  });

  it.each(["", ".", "..", "a/b", "a%2Fb", "odd id"])(
    "sends nothing and answers network-error for the sandbox id %j",
    async (sandboxId) => {
      const fetchMock = stubFetch(() => jsonResponse(200, {}));
      for (const step of [PREVIEW, CONFIRM])
        expect(
          await runSandboxOwnershipViaHttp(BASE, BEARER, null, {
            ...step,
            sandboxId,
          }),
        ).toEqual({
          kind: "network-error",
          detail: "the sandbox id is not one the control plane mints",
        });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("does not take a confirm's success without an outcome for done", async () => {
    stubFetch(() => jsonResponse(200, {}));
    expect(
      await runSandboxOwnershipViaHttp(BASE, BEARER, null, CONFIRM),
    ).toEqual({ kind: "unreadable" });
  });

  it.each([
    ["a 500 with an HTML body", 500, "<html>Bad gateway</html>"],
    ["a 500 with an empty body", 500, ""],
    ["a 404 with no typed body", 404, "{}"],
  ] as const)(
    "answers unreadable, not network-error, to %s, for the preview and the confirm",
    async (_name, status, body) => {
      stubFetch(() => new Response(body, { status }));
      for (const step of [PREVIEW, CONFIRM])
        expect(
          await runSandboxOwnershipViaHttp(BASE, BEARER, null, step),
        ).toEqual({ kind: "unreadable" });
    },
  );

  it("still answers network-error when the request never completes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() => Promise.reject(new TypeError("fetch failed"))),
    );
    for (const step of [PREVIEW, CONFIRM])
      expect(
        await runSandboxOwnershipViaHttp(BASE, BEARER, null, step),
      ).toMatchObject({ kind: "network-error" });
  });
});

describe("parseSandboxOwnershipStep", () => {
  it("reads the steps the app sends", () => {
    expect(parseSandboxOwnershipStep(PREVIEW)).toEqual(PREVIEW);
    expect(parseSandboxOwnershipStep(CONFIRM)).toEqual(CONFIRM);
  });

  it("rejects a confirm whose Give lacks its give", () => {
    expect(() =>
      parseSandboxOwnershipStep({
        kind: "confirm",
        sandboxId: SANDBOX_ID,
        request: {
          direction: "give",
          observedSharingGeneration: 7,
        },
      }),
    ).toThrow();
  });

  it("rejects a step without a sandbox id", () => {
    expect(() =>
      parseSandboxOwnershipStep({ kind: "preview", request: PREVIEW.request }),
    ).toThrow("not a sandbox owner change step");
  });

  it("rejects a request that still carries a host id", () => {
    expect(() =>
      parseSandboxOwnershipStep({
        ...PREVIEW,
        request: { ...PREVIEW.request, hostId: "host-1" },
      }),
    ).toThrow();
  });

  it("rejects an unknown kind", () => {
    expect(() =>
      parseSandboxOwnershipStep({ ...PREVIEW, kind: "cancel" }),
    ).toThrow("not a sandbox owner change step");
  });
});
