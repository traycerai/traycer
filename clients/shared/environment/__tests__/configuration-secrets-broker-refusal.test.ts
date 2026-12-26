import { afterEach, describe, expect, it, vi, type MockInstance } from "vitest";
import {
  createSecretValue,
  listSecrets,
  putSecretAccess,
  readSecretsCapabilities,
} from "../configuration-secrets-broker";
import { createEnvironmentCloud } from "./environment-cloud-test-support";

const SYNTH_BEARER = "SYNTH_BROKER_BEARER_a1b2c3";
const SYNTH_VALUE = "SYNTH_BROKER_VALUE_d4e5f6";
const SECRET_ID = "00000000-0000-4000-8000-000000000010";
const VERSION_ID = "00000000-0000-4000-8000-000000000011";
const GENERIC_REFUSED = "Your environment did not accept this change.";
const CREATE = { name: "API_KEY", value: SYNTH_VALUE, destinationPatterns: [] };
const PUT = { accessRevision: 1, destinationPatterns: [] };
const cloud = createEnvironmentCloud(SYNTH_BEARER);

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function respond(status: number, body: unknown) {
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(answer(status, body));
}

afterEach(() => {
  vi.restoreAllMocks();
});

function sentBody(fetchMock: MockInstance<typeof fetch>): unknown {
  const init = fetchMock.mock.calls.at(-1)?.[1];
  return JSON.parse(String(init?.body));
}

const TAKEN = {
  code: "secret_name_taken",
  message: "taken",
  accessMode: "environment",
  secretId: SECRET_ID,
  versionId: VERSION_ID,
};
const STALE = {
  code: "secret_access_stale",
  message: "stale",
  accessRevision: 2,
  versionId: VERSION_ID,
};

describe("configuration-secrets-broker environment wire", () => {
  it.each([404, 501])(
    "reads capabilities as null on %i, asking only for include=enabled,bulk_remove,computers",
    async (status) => {
      const fetchMock = respond(status, {});
      expect(await readSecretsCapabilities(cloud, "env-a")).toBeNull();
      const url = String(fetchMock.mock.calls[0]?.[0]);
      expect(url).toMatch(
        /\/secrets\/capabilities\?include=enabled,bulk_remove,computers$/,
      );
    },
  );

  it("parses an old server's two-key capabilities answer, with the field absent", async () => {
    const caps = { environmentSecretsWrite: true, networkPolicy: null };
    respond(200, caps);
    const read = await readSecretsCapabilities(cloud, "env-a");
    expect(read).toStrictEqual(caps);
    expect(read?.environmentSecretsEnabled).toBeUndefined();
  });

  it.each([
    { write: false, enabled: true },
    { write: false, enabled: false },
    { write: true, enabled: true },
  ])(
    "parses a capabilities answer carrying environmentSecretsEnabled for write $write, enabled $enabled",
    async ({ write, enabled }) => {
      const caps = {
        environmentSecretsWrite: write,
        environmentSecretsEnabled: enabled,
        networkPolicy: null,
      };
      respond(200, caps);
      expect(await readSecretsCapabilities(cloud, "env-a")).toStrictEqual(caps);
    },
  );

  it("requests capabilities with include=enabled,bulk_remove,computers on a successful read too", async () => {
    const fetchMock = respond(200, {
      environmentSecretsWrite: false,
      networkPolicy: null,
    });
    await readSecretsCapabilities(cloud, "env-a");
    expect(String(fetchMock.mock.calls[0]?.[0])).toMatch(
      /\/secrets\/capabilities\?include=enabled,bulk_remove,computers$/,
    );
  });

  it("lists with ?include=access and ignores keys beyond the access fields", async () => {
    const fetchMock = respond(200, {
      secrets: [
        {
          id: SECRET_ID,
          name: "API_KEY",
          hosts: [],
          accessMode: "environment",
          destinationPatterns: ["*.example.com"],
          accessRevision: 2,
        },
      ],
      removed: [],
    });
    expect(await listSecrets(cloud, "env-a")).toEqual({
      secrets: [
        {
          id: SECRET_ID,
          accessMode: "environment",
          destinationPatterns: ["*.example.com"],
          accessRevision: 2,
        },
      ],
    });
    const url = new URL(String(fetchMock.mock.calls.at(-1)?.[0]));
    expect(url.pathname).toMatch(/\/secrets\/?$/);
    expect(url.searchParams.get("include")).toBe("access");
  });

  it("creates a value as { secretId, delivery }", async () => {
    const fetchMock = respond(201, {
      secretId: SECRET_ID,
      delivery: { sandboxes: 2, failed: 0 },
    });
    expect(await createSecretValue(cloud, "env-a", CREATE)).toEqual({
      outcome: "created",
      body: { secretId: SECRET_ID, delivery: { sandboxes: 2, failed: 0 } },
    });
    expect(String(fetchMock.mock.calls.at(-1)?.[0])).toMatch(
      /\/secrets\/values$/,
    );
    expect(sentBody(fetchMock)).toEqual(CREATE);
  });

  it("answers name_taken on a 409 and passes a clean message through", async () => {
    respond(409, TAKEN);
    expect(await createSecretValue(cloud, "env-a", CREATE)).toEqual({
      outcome: "name_taken",
      body: TAKEN,
    });
  });

  it.each([
    ["the submitted value", SYNTH_VALUE],
    ["the bearer", SYNTH_BEARER],
  ])(
    "answers name_taken without a message that echoes %s",
    async (_label, echoed) => {
      respond(409, { ...TAKEN, message: `name held, got ${echoed}` });
      const result = await createSecretValue(cloud, "env-a", CREATE);
      expect(result).toMatchObject({
        outcome: "name_taken",
        body: { secretId: SECRET_ID },
      });
      const message =
        result.outcome === "name_taken" ? result.body.message : "";
      expect(message).toBe(GENERIC_REFUSED);
      expect(message).not.toContain(echoed);
    },
  );

  it("puts only { accessRevision, destinationPatterns } and answers saved", async () => {
    const fetchMock = respond(200, { delivery: { sandboxes: 0, failed: 0 } });
    expect(await putSecretAccess(cloud, "env-a", SECRET_ID, PUT)).toEqual({
      outcome: "saved",
      body: { delivery: { sandboxes: 0, failed: 0 } },
    });
    expect(sentBody(fetchMock)).toEqual(PUT);
  });

  it("answers stale on a 409 limits conflict, without a bearer the message echoes", async () => {
    respond(409, STALE);
    expect(await putSecretAccess(cloud, "env-a", SECRET_ID, PUT)).toEqual({
      outcome: "stale",
      body: STALE,
    });

    respond(409, { ...STALE, message: `stale for ${SYNTH_BEARER}` });
    const result = await putSecretAccess(cloud, "env-a", SECRET_ID, PUT);
    expect(result).toMatchObject({
      outcome: "stale",
      body: { accessRevision: 2 },
    });
    const message = result.outcome === "stale" ? result.body.message : "";
    expect(message).toBe(GENERIC_REFUSED);
    expect(message).not.toContain(SYNTH_BEARER);
  });
});

describe("configuration-secrets-broker refusal mapping", () => {
  it("maps 401, 403 and 5xx to their error kinds", async () => {
    for (const [status, kind] of [
      [401, "unauthorized"],
      [403, "forbidden"],
      [503, "unavailable"],
    ] as const) {
      respond(status, { error: "x" });
      await expect(listSecrets(cloud, "env-a")).rejects.toMatchObject({
        kind,
      });
    }
  });

  it("maps a malformed 2xx body to unavailable", async () => {
    respond(200, { secrets: "nope" });
    await expect(listSecrets(cloud, "env-a")).rejects.toMatchObject({
      kind: "unavailable",
    });
  });

  it("withholds the bearer and the submitted value from a 422 refusal", async () => {
    respond(422, { error: `echo ${SYNTH_BEARER} then ${SYNTH_VALUE}` });
    await expect(
      createSecretValue(cloud, "env-a", CREATE),
    ).rejects.toMatchObject({
      kind: "invalid",
      message: GENERIC_REFUSED,
    });
  });

  it("keeps a refusal that echoes neither", async () => {
    respond(422, { error: "The role cannot make this change." });
    await expect(
      createSecretValue(cloud, "env-a", CREATE),
    ).rejects.toMatchObject({
      kind: "invalid",
      message: "The role cannot make this change.",
    });
  });

  it("refuses an empty value before anything is sent", async () => {
    const fetchMock = respond(201, {});
    await expect(
      createSecretValue(cloud, "env-a", { ...CREATE, value: "" }),
    ).rejects.toMatchObject({ kind: "invalid", message: GENERIC_REFUSED });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
