import { ITEM_ROUTE_KINDS } from "../../../../shared/environment/authn-environment-schemas";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  writeCredentialsFile,
  type StoredCredentials,
} from "@traycer/protocol/config/credentials";
import { quarantinePath } from "@traycer/protocol/config/credentials-mutation";
import { createAuthenticatedUserFixture } from "../../../../shared/test-fixtures/authenticated-user";
import { unsignedJwt } from "../../../../shared/test-fixtures/unsigned-jwt";
import * as credentialsStore from "../../store/credentials-store";
import { readConfigurationItems } from "@traycer-clients/shared/environment/configuration-settings";
import { createCliEnvironmentCloud } from "../cli-environment-cloud";
import { checkedTaskBearer, readTaskCloud } from "../task-placement";
import { CLI_ERROR_CODES } from "../../runner/errors";
import { disposeAndRemoveCredentialsDirectory } from "./credentials-reserve-test-support";

const originalCreateCliCredentialsStore =
  credentialsStore.createCliCredentialsStore;

const paths = vi.hoisted(() => ({ credentials: "" }));
const identityProbe = vi.hoisted(() => ({
  sent: vi.fn(),
  beforeReject: vi.fn(async (): Promise<void> => undefined),
  rejectedToken: "",
  userId: "synthetic-user-for-task-cloud",
}));

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return { ...actual, cliCredentialsPath: () => paths.credentials };
});
vi.mock("../../../../shared/auth/auth-validation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../../shared/auth/auth-validation")
    >();
  return {
    ...actual,
    validateAuthTokenIdentityAccessOnly: async (
      _baseUrl: string,
      token: string,
    ) => {
      identityProbe.sent(token);
      if (token === identityProbe.rejectedToken) {
        await identityProbe.beforeReject();
        return { kind: "rejected" as const };
      }
      const fixture = createAuthenticatedUserFixture({});
      return {
        kind: "valid" as const,
        user: {
          ...fixture,
          user: { ...fixture.user, id: identityProbe.userId },
        },
      };
    },
  };
});

const USER_ID = "synthetic-user-for-task-cloud";
const ORIGINAL_TOKEN = "synthetic-original-sign-in";
const ROTATED_TOKEN = "synthetic-rotated-sign-in";
const FAMILY_A = "synthetic-family-a";
let home = "";

function credentials(userId: string, token: string): StoredCredentials {
  return {
    token,
    refreshToken: `refresh-${token}`,
    savedAt: "2026-01-01T00:00:00.000Z",
    user: { id: userId, email: "synthetic@example.test", name: "Synthetic" },
  };
}

async function storeCredentials(userId: string, token: string): Promise<void> {
  await writeCredentialsFile(paths.credentials, credentials(userId, token), 0);
}

beforeEach(async () => {
  identityProbe.sent.mockReset();
  identityProbe.beforeReject.mockReset();
  identityProbe.beforeReject.mockResolvedValue(undefined);
  identityProbe.rejectedToken = "";
  identityProbe.userId = USER_ID;
  home = await mkdtemp(join(tmpdir(), "task-cloud-sign-in-"));
  paths.credentials = join(home, "credentials.json");
  await storeCredentials(USER_ID, ORIGINAL_TOKEN);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ error: "refresh rejected" }, { status: 401 }),
    ),
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  const dir = home;
  home = "";
  await disposeAndRemoveCredentialsDirectory(dir, []);
});

function cloud() {
  return createCliEnvironmentCloud(
    {
      token: ORIGINAL_TOKEN,
      userId: USER_ID,
      authnBaseUrl: "https://authn.test",
    },
    true,
  );
}

describe("task placement sign-in boundary", () => {
  it("adopts a stored token rotation for the same user", async () => {
    const service = cloud();
    await storeCredentials(USER_ID, ROTATED_TOKEN);

    await expect(service.synchronize()).resolves.toBe("valid");
    expect(service.cloud.bearer.getBearerToken()).toBe(ROTATED_TOKEN);
    expect(service.cloud.onOriginSignIn()).toBe(true);
    expect(service.ended.aborted).toBe(false);
    await storeCredentials("different-synthetic-user", "other-user-token");
    await expect(service.synchronize()).resolves.toBe("lost");
  });

  it.each([
    {
      label: "family mismatch",
      replace: () =>
        storeCredentials(
          USER_ID,
          unsignedJwt({ familyId: FAMILY_A, generation: 2 }),
        ),
    },
    {
      label: "account mismatch",
      replace: () => storeCredentials("another-synthetic-user", ROTATED_TOKEN),
    },
    {
      label: "missing stored sign-in",
      replace: () => rm(paths.credentials, { force: true }),
    },
  ])(
    "does not probe an opaque task successor after $label",
    async ({ replace }) => {
      identityProbe.rejectedToken = ORIGINAL_TOKEN;
      identityProbe.beforeReject.mockImplementation(replace);

      await expect(
        readTaskCloud({
          token: ORIGINAL_TOKEN,
          userId: USER_ID,
          authnBaseUrl: "https://authn.test",
        }),
      ).rejects.toMatchObject({ code: CLI_ERROR_CODES.AUTH_REJECTED });
      expect(identityProbe.sent).toHaveBeenCalledTimes(1);
      expect(identityProbe.sent).toHaveBeenCalledWith(ORIGINAL_TOKEN);
    },
  );

  it("retries one environment 401 with a committed same-family sign-in", async () => {
    const original = unsignedJwt({ familyId: FAMILY_A });
    const replacement = unsignedJwt({ familyId: FAMILY_A, generation: 2 });
    await storeCredentials(USER_ID, original);
    const service = createCliEnvironmentCloud(
      { token: original, userId: USER_ID, authnBaseUrl: "https://authn.test" },
      true,
    );
    await expect(service.synchronize()).resolves.toBe("valid");
    const requests: Request[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        requests.push(new Request(input, init));
        if (requests.length === 1) {
          await storeCredentials(USER_ID, replacement);
          return new Response("unauthorized", { status: 401 });
        }
        return new Response("ok", { status: 200 });
      }),
    );

    const answer = await service.cloud.transport({
      url: "https://authn.test/api/v3/computers",
      method: "GET",
      headers: { Authorization: `Bearer ${original}` },
      body: null,
      signal: new AbortController().signal,
    });

    expect(answer.status).toBe(200);
    expect(requests).toHaveLength(2);
    expect(
      requests.map((request) => request.headers.get("authorization")),
    ).toEqual([`Bearer ${original}`, `Bearer ${replacement}`]);
  });

  it("starts fresh recovery for a later independent environment 401", async () => {
    const original = unsignedJwt({ familyId: FAMILY_A });
    const replacement = unsignedJwt({ familyId: FAMILY_A, generation: 4 });
    const later = unsignedJwt({ familyId: FAMILY_A, generation: 5 });
    await storeCredentials(USER_ID, original);
    const service = createCliEnvironmentCloud(
      { token: original, userId: USER_ID, authnBaseUrl: "https://authn.test" },
      true,
    );
    await service.synchronize();
    const requests: Request[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        requests.push(new Request(input, init));
        const index = requests.length;
        if (index === 1) {
          await storeCredentials(USER_ID, replacement);
          return new Response("unauthorized", { status: 401 });
        }
        if (index === 3) {
          await storeCredentials(USER_ID, later);
          return new Response("unauthorized", { status: 401 });
        }
        return new Response("ok", { status: 200 });
      }),
    );
    const request = () =>
      service.cloud.transport({
        url: "https://authn.test/api/v3/teams/team-settings",
        method: "GET",
        headers: {
          Authorization: `Bearer ${service.cloud.bearer.getBearerToken()}`,
        },
        body: null,
        signal: new AbortController().signal,
      });

    await expect(request()).resolves.toMatchObject({ status: 200 });
    await expect(request()).resolves.toMatchObject({ status: 200 });
    expect(requests).toHaveLength(4);
    expect(requests.map((entry) => entry.headers.get("authorization"))).toEqual(
      [
        `Bearer ${original}`,
        `Bearer ${replacement}`,
        `Bearer ${replacement}`,
        `Bearer ${later}`,
      ],
    );
  });

  it("recovers parallel settings pages after the first 401 adopts a same-family token", async () => {
    const original = unsignedJwt({ familyId: FAMILY_A });
    const replacement = unsignedJwt({ familyId: FAMILY_A, generation: 3 });
    await storeCredentials(USER_ID, original);
    const service = createCliEnvironmentCloud(
      { token: original, userId: USER_ID, authnBaseUrl: "https://authn.test" },
      true,
    );
    await service.synchronize();
    const sentBearers: string[] = [];
    let commit: Promise<void> | null = null;
    let releaseResponses = (): void => undefined;
    let requestsStarted = 0;
    const allRequestsStarted = new Promise<void>((resolve) => {
      releaseResponses = resolve;
    });
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init: RequestInit | undefined) => {
        const headers = new Headers(init?.headers);
        sentBearers.push(headers.get("authorization") ?? "");
        requestsStarted += 1;
        commit ??= storeCredentials(USER_ID, replacement);
        if (requestsStarted === ITEM_ROUTE_KINDS.length) releaseResponses();
        await Promise.all([commit, allRequestsStarted]);
        if (headers.get("authorization") === `Bearer ${original}`)
          return new Response("unauthorized", { status: 401 });
        return Response.json({ items: [] }, { status: 200 });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await readConfigurationItems(
      service.cloud,
      "synthetic-environment",
      ITEM_ROUTE_KINDS,
      [],
    );

    expect(result.items).toEqual([]);
    expect(
      sentBearers.filter((bearer) => bearer === `Bearer ${original}`),
    ).toHaveLength(ITEM_ROUTE_KINDS.length);
    expect(
      sentBearers.filter((bearer) => bearer === `Bearer ${replacement}`),
    ).toHaveLength(ITEM_ROUTE_KINDS.length);
  });

  it("propagates sign-in rejection from a settings page", async () => {
    const service = cloud();
    await expect(service.synchronize()).resolves.toBe("valid");
    identityProbe.rejectedToken = ORIGINAL_TOKEN;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("unauthorized", { status: 401 })),
    );

    await expect(
      readConfigurationItems(
        service.cloud,
        "synthetic-environment",
        ITEM_ROUTE_KINDS,
        [],
      ),
    ).rejects.toMatchObject({
      kind: "unauthorized",
      message: "Sign in again to manage settings.",
    });
  });

  it.each(["deleted", "tombstoned", "user-mismatch"] as const)(
    "retires the original task login at rotation on %s even if the next read would match",
    async (outcome) => {
      const service = cloud();
      const store = vi
        .spyOn(credentialsStore, "createCliCredentialsStore")
        .mockImplementation(() => ({
          ...originalCreateCliCredentialsStore(),
          rotate: async () => ({
            outcome,
            credentials:
              outcome === "user-mismatch"
                ? credentials("other", ROTATED_TOKEN)
                : null,
            rejection: null,
            diskPressure: null,
          }),
        }));
      let endedAtRotation = false;
      try {
        const answer = service.sendTask({
          signal: null,
          bearer: null,
          send: async () => 401,
          isUnauthorized: (status) => status === 401,
          recovery: async (run) => {
            const result = await run(() => true);
            endedAtRotation = service.ended.aborted;
            return result;
          },
        });
        await expect(answer).rejects.toMatchObject({
          code: CLI_ERROR_CODES.AUTH_REJECTED,
        });
        expect(endedAtRotation).toBe(true);
        expect(service.cloud.onOriginSignIn()).toBe(false);
        await expect(service.synchronize()).resolves.toBe("lost");
      } finally {
        store.mockRestore();
      }
    },
  );

  it("reports transient when the same-account snapshot cannot be read", async () => {
    const service = cloud();
    vi.spyOn(credentialsStore, "createCliCredentialsStore").mockImplementation(
      () => {
        const store = originalCreateCliCredentialsStore();
        return {
          ...store,
          read: async () => {
            throw new Error("synthetic read failure");
          },
        };
      },
    );
    try {
      await expect(service.synchronize()).resolves.toBe("transient");
      expect(service.ended.aborted).toBe(false);
      expect(service.cloud.bearer.getBearerToken()).toBe(ORIGINAL_TOKEN);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("does not adopt a sign-in belonging to another user", async () => {
    const environment = cloud();
    await storeCredentials("different-synthetic-user", ROTATED_TOKEN);

    await expect(environment.synchronize()).resolves.toBe("lost");
    expect(environment.cloud.bearer.getBearerToken()).toBe(ORIGINAL_TOKEN);
    expect(environment.cloud.onOriginSignIn()).toBe(false);
  });

  it("rejects a sign-out instead of retaining the original sign-in", async () => {
    const environment = cloud();
    await rm(paths.credentials);

    await expect(environment.synchronize()).resolves.toBe("lost");
    expect(environment.cloud.bearer.getBearerToken()).toBe(ORIGINAL_TOKEN);
    expect(environment.cloud.onOriginSignIn()).toBe(false);
  });

  it("does not adopt a same-user token still named by credential quarantine", async () => {
    const environment = cloud();
    const digest = createHash("sha256").update(ORIGINAL_TOKEN).digest("hex");
    await writeFile(
      quarantinePath(paths.credentials),
      JSON.stringify({ tokenDigests: [digest] }),
    );

    await expect(environment.synchronize()).resolves.toBe("lost");
    expect(environment.cloud.bearer.getBearerToken()).toBe(ORIGINAL_TOKEN);
    expect(environment.cloud.onOriginSignIn()).toBe(false);
  });

  it("rejects an Authn identity that does not match sign-in", async () => {
    identityProbe.userId = "different-synthetic-user";

    await expect(
      readTaskCloud({
        token: ORIGINAL_TOKEN,
        userId: USER_ID,
        authnBaseUrl: "https://authn.test",
      }),
    ).rejects.toMatchObject({ code: "E_AUTH_REJECTED" });
    expect(identityProbe.sent).toHaveBeenCalledTimes(1);
  });

  it("does not probe a family-bearing successor after an opaque identity probe is refused", async () => {
    const successor = unsignedJwt({
      familyId: "bootstrap-family-b",
      generation: 1,
    });
    identityProbe.rejectedToken = ORIGINAL_TOKEN;
    const refreshRequests: Request[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const request = new Request(input, init);
        if (new URL(request.url).pathname !== "/api/v3/auth/refresh")
          return Response.json({}, { status: 404 });
        refreshRequests.push(request);
        return Response.json({
          token: successor,
          refreshToken: "successor-refresh-token",
        });
      }),
    );

    await expect(
      readTaskCloud({
        token: ORIGINAL_TOKEN,
        userId: USER_ID,
        authnBaseUrl: "https://authn.test",
      }),
    ).rejects.toMatchObject({ code: CLI_ERROR_CODES.AUTH_REJECTED });
    expect(identityProbe.sent.mock.calls.map(([token]) => token)).toEqual([
      ORIGINAL_TOKEN,
    ]);
    expect(refreshRequests).toHaveLength(1);
    expect(refreshRequests[0]?.headers.get("authorization")).toBe(
      `Bearer ${ORIGINAL_TOKEN}`,
    );
    expect(JSON.parse(await refreshRequests[0]!.clone().text())).toMatchObject({
      refreshToken: `refresh-${ORIGINAL_TOKEN}`,
    });
    const store = originalCreateCliCredentialsStore();
    try {
      await expect(store.read()).resolves.toMatchObject({ token: successor });
    } finally {
      store.dispose();
    }
  });

  it("stops a task before dispatch when the stored account changes family", async () => {
    const original = unsignedJwt({ familyId: FAMILY_A });
    const replacement = unsignedJwt({ familyId: "synthetic-family-b" });
    await storeCredentials(USER_ID, original);
    const taskCloud = await readTaskCloud({
      token: original,
      userId: USER_ID,
      authnBaseUrl: "https://authn.test",
    });
    await storeCredentials(USER_ID, replacement);
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const operation = checkedTaskBearer(taskCloud).then((token) =>
      taskCloud.environment.transport({
        url: "https://authn.test/api/v3/computers",
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        body: null,
        signal: new AbortController().signal,
      }),
    );
    await expect(operation).rejects.toMatchObject({ code: "E_AUTH_REJECTED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
