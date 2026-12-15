import { afterEach, describe, expect, it, vi } from "vitest";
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
const PUT = {
  versionId: VERSION_ID,
  accessRevision: 1,
  destinationPatterns: [],
};
const ACCESS = {
  secretId: SECRET_ID,
  name: "API_KEY",
  versionId: VERSION_ID,
  accessMode: "environment",
  accessRevision: 2,
  editable: true,
  destinationPatterns: [],
};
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

describe("configuration-secrets-broker environment wire", () => {
  it.each([404, 501])(
    "reads capabilities as null on %i, with no version query",
    async (status) => {
      const fetchMock = respond(status, {});
      expect(await readSecretsCapabilities(cloud, "env-a")).toBeNull();
      const url = String(fetchMock.mock.calls[0]?.[0]);
      expect(url).toMatch(/\/secrets\/capabilities$/);
    },
  );

  it("parses capabilities and lists secrets with ?include=access", async () => {
    const caps = { environmentSecretsWrite: true, networkPolicy: null };
    respond(200, caps);
    expect(await readSecretsCapabilities(cloud, "env-a")).toEqual(caps);

    const fetchMock = respond(200, { secrets: [], removed: [] });
    expect(await listSecrets(cloud, "env-a")).toEqual({
      secrets: [],
      removed: [],
    });
    const url = new URL(String(fetchMock.mock.calls.at(-1)?.[0]));
    expect(url.pathname).toMatch(/\/secrets\/?$/);
    expect(url.searchParams.get("include")).toBe("access");
  });

  it("creates a value and answers name_taken on a 409 conflict", async () => {
    respond(201, {
      secretId: SECRET_ID,
      name: "API_KEY",
      versionId: VERSION_ID,
      accessRevision: 1,
      destinationPatterns: [],
      delivery: { sandboxes: 2, failed: 0 },
    });
    const created = await createSecretValue(cloud, "env-a", CREATE);
    expect(created).toMatchObject({
      outcome: "created",
      body: { secretId: SECRET_ID, delivery: { sandboxes: 2, failed: 0 } },
    });

    const fetchMock = respond(409, {
      code: "secret_name_taken",
      message: "taken",
      secretId: SECRET_ID,
      name: "API_KEY",
      versionId: VERSION_ID,
      accessMode: "environment",
    });
    expect(await createSecretValue(cloud, "env-a", CREATE)).toMatchObject({
      outcome: "name_taken",
      body: { secretId: SECRET_ID },
    });
    expect(String(fetchMock.mock.calls.at(-1)?.[0])).toMatch(
      /\/secrets\/values$/,
    );
  });

  it("puts access, answering stale on a 409 conflict", async () => {
    respond(200, { access: ACCESS, delivery: { sandboxes: 0, failed: 0 } });
    expect(await putSecretAccess(cloud, "env-a", SECRET_ID, PUT)).toMatchObject(
      {
        outcome: "saved",
      },
    );

    respond(409, {
      code: "secret_access_stale",
      message: "stale",
      access: ACCESS,
    });
    expect(await putSecretAccess(cloud, "env-a", SECRET_ID, PUT)).toMatchObject(
      {
        outcome: "stale",
        body: { code: "secret_access_stale" },
      },
    );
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
