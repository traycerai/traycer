import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  writeCredentialsFile,
  type StoredCredentials,
} from "@traycer/protocol/config/credentials";
import type { MutationResult } from "@traycer/protocol/config/credentials-mutation";
import { quarantinePath } from "@traycer/protocol/config/credentials-mutation";
import { createAuthenticatedUserFixture } from "../../../../shared/test-fixtures/authenticated-user";
import * as credentialsStore from "../../store/credentials-store";
import { createCliEnvironmentCloud } from "../cli-environment-cloud";
import { readTaskCloud } from "../task-placement";

const originalCreateCliCredentialsStore =
  credentialsStore.createCliCredentialsStore;

const paths = vi.hoisted(() => ({ credentials: "" }));
const environmentTransport = vi.hoisted(() => ({ fetch: vi.fn() }));
const refreshCalls = vi.hoisted(() => ({ values: [] as string[] }));
const guardedProbe = vi.hoisted(() => ({
  before: vi.fn(),
  sent: vi.fn(),
  userId: "synthetic-user-for-task-cloud",
}));
const finalCredentialSample = vi.hoisted(() => ({
  path: "",
  reads: 0,
  beforeRead: null as (() => void) | null,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      if (String(args[0]) === finalCredentialSample.path) {
        finalCredentialSample.reads += 1;
        if (finalCredentialSample.reads === 3)
          finalCredentialSample.beforeRead?.();
      }
      return actual.readFileSync(...args);
    },
  };
});

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return { ...actual, cliCredentialsPath: () => paths.credentials };
});
vi.mock(
  "@traycer-clients/shared/environment/environment-cloud",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/environment/environment-cloud")
      >();
    return {
      ...actual,
      fetchEnvironmentTransport: environmentTransport.fetch,
    };
  },
);
vi.mock("../../../../shared/auth/auth-validation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../../shared/auth/auth-validation")
    >();
  return {
    ...actual,
    refreshOnceAbortable: async (args: { readonly refreshToken: string }) => {
      refreshCalls.values.push(args.refreshToken);
      return {
        kind: "refreshed" as const,
        token: "refresh-produced-token",
        refreshToken: "refresh-produced-refresh-token",
      };
    },
    validateAuthTokenIdentityAccessOnly: async () => ({
      kind: "valid" as const,
      user: createAuthenticatedUserFixture({}),
    }),
    validateAuthTokenIdentityAccessOnlyGuarded: async (
      _authnBaseUrl: string,
      _token: string,
      assertCurrent: () => void,
    ) => {
      guardedProbe.before();
      assertCurrent();
      guardedProbe.sent();
      return {
        kind: "valid" as const,
        user: createAuthenticatedUserFixture({
          user: {
            ...createAuthenticatedUserFixture({}).user,
            id: guardedProbe.userId,
          },
        }),
      };
    },
  };
});

const USER_ID = "synthetic-user-for-task-cloud";
const ORIGINAL_TOKEN = "synthetic-original-sign-in";
const ROTATED_TOKEN = "synthetic-rotated-sign-in";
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

function scriptCredentialRotations(results: readonly MutationResult[]): void {
  const remaining = [...results];
  vi.spyOn(credentialsStore, "createCliCredentialsStore").mockImplementation(
    () => {
      const store = originalCreateCliCredentialsStore();
      const rotate = store.rotate.bind(store);
      return {
        ...store,
        rotate: async (args) => remaining.shift() ?? rotate(args),
      };
    },
  );
}

function scriptLossThenRestoreRotations(
  outcome: "deleted" | "tombstoned" | "user-mismatch",
): void {
  vi.spyOn(credentialsStore, "createCliCredentialsStore").mockImplementation(
    () => {
      const store = originalCreateCliCredentialsStore();
      return {
        ...store,
        rotate: async () => {
          const result: MutationResult = {
            outcome,
            credentials:
              outcome === "user-mismatch"
                ? credentials("foreign-user", "foreign-token")
                : null,
            rejection: null,
            diskPressure: null,
          };
          await storeCredentials(USER_ID, ROTATED_TOKEN);
          return result;
        },
      };
    },
  );
}

beforeEach(async () => {
  environmentTransport.fetch.mockReset();
  refreshCalls.values.length = 0;
  guardedProbe.before.mockReset();
  guardedProbe.sent.mockReset();
  guardedProbe.userId = USER_ID;
  home = await mkdtemp(join(tmpdir(), "task-cloud-sign-in-"));
  paths.credentials = join(home, "credentials.json");
  await storeCredentials(USER_ID, ORIGINAL_TOKEN);
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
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
    const service = createCliEnvironmentCloud(
      {
        token: ORIGINAL_TOKEN,
        userId: USER_ID,
        authnBaseUrl: "https://authn.test",
      },
      true,
    );
    await storeCredentials(USER_ID, ROTATED_TOKEN);

    await expect(service.synchronizeSignIn()).resolves.toBe(true);
    expect(service.cloud.bearer.getBearerToken()).toBe(ROTATED_TOKEN);
    expect(service.accountStable()).toBe(true);
  });

  it("reports transient when the same-account snapshot cannot be read", async () => {
    const service = cloud();
    await expect(service.synchronizeTask()).resolves.toBe("valid");
    const spy = vi
      .spyOn(credentialsStore, "createCliCredentialsStore")
      .mockImplementation(() => {
        const store = originalCreateCliCredentialsStore();
        return { ...store, read: async () => null };
      });
    try {
      await expect(service.synchronizeTask()).resolves.toBe("transient");
      expect(service.accountPresent()).toBe(true);
      expect(service.accountStable()).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it("does not publish a stale snapshot when the same account rotates during sync", async () => {
    const service = cloud();
    const disk = originalCreateCliCredentialsStore();
    const snapshot = await disk.read();
    disk.dispose();
    if (snapshot === null) throw new Error("expected stored credentials");
    let announceRead: () => void = () => undefined;
    const readStarted = new Promise<void>((resolve) => {
      announceRead = resolve;
    });
    let finishRead: () => void = () => undefined;
    const readGate = new Promise<void>((resolve) => {
      finishRead = resolve;
    });
    const spy = vi
      .spyOn(credentialsStore, "createCliCredentialsStore")
      .mockImplementation(() => {
        const store = originalCreateCliCredentialsStore();
        return {
          ...store,
          read: async () => {
            announceRead();
            await readGate;
            return snapshot;
          },
        };
      });
    try {
      const syncing = service.synchronizeTask();
      await readStarted;
      await storeCredentials(USER_ID, ROTATED_TOKEN);
      finishRead();

      await expect(syncing).resolves.toBe("transient");
      expect(service.cloud.bearer.getBearerToken()).toBe(ORIGINAL_TOKEN);
    } finally {
      finishRead();
      spy.mockRestore();
    }
  });

  it("denies candidate authority when quarantine appears before the final credential sample", async () => {
    const digest = createHash("sha256").update(ORIGINAL_TOKEN).digest("hex");
    finalCredentialSample.path = paths.credentials;
    finalCredentialSample.reads = 0;
    finalCredentialSample.beforeRead = () =>
      writeFileSync(
        quarantinePath(paths.credentials),
        JSON.stringify({ tokenDigests: [digest] }),
      );
    try {
      await expect(
        readTaskCloud({
          token: ORIGINAL_TOKEN,
          userId: USER_ID,
          authnBaseUrl: "https://authn.test",
        }),
      ).rejects.toMatchObject({ code: "E_AUTH_REJECTED" });
      expect(finalCredentialSample.reads).toBe(3);
      expect(guardedProbe.sent).not.toHaveBeenCalled();
    } finally {
      finalCredentialSample.path = "";
      finalCredentialSample.reads = 0;
      finalCredentialSample.beforeRead = null;
    }
  });

  it("retries an environment 401 with a same-user token installed while the request was in flight", async () => {
    const environment = createCliEnvironmentCloud(
      {
        token: ORIGINAL_TOKEN,
        userId: USER_ID,
        authnBaseUrl: "https://authn.test",
      },
      true,
    );
    environmentTransport.fetch
      .mockImplementationOnce(async () => {
        await storeCredentials(USER_ID, ROTATED_TOKEN);
        return { status: 401, text: null };
      })
      .mockResolvedValueOnce({ status: 200, text: null });

    const answer = await environment.cloud.transport({
      url: "https://authn.test/api/v3/environments",
      method: "GET",
      headers: { Authorization: `Bearer ${ORIGINAL_TOKEN}` },
      body: null,
      signal: new AbortController().signal,
    });

    expect(answer.status).toBe(200);
    expect(
      environmentTransport.fetch.mock.calls.map(
        ([request]) => request.headers.Authorization,
      ),
    ).toEqual([`Bearer ${ORIGINAL_TOKEN}`, `Bearer ${ROTATED_TOKEN}`]);
    expect(refreshCalls.values).toEqual([]);
  });

  it("does not latch a late retry 401 after a newer same-user sign-in is installed", async () => {
    const environment = createCliEnvironmentCloud(
      {
        token: ORIGINAL_TOKEN,
        userId: USER_ID,
        authnBaseUrl: "https://authn.test",
      },
      true,
    );
    environmentTransport.fetch
      .mockResolvedValueOnce({ status: 401, text: null })
      .mockImplementationOnce(async () => {
        await storeCredentials(USER_ID, "synthetic-newest-sign-in");
        return { status: 401, text: null };
      });

    const answer = await environment.cloud.transport({
      url: "https://authn.test/api/v3/environments",
      method: "GET",
      headers: { Authorization: `Bearer ${ORIGINAL_TOKEN}` },
      body: null,
      signal: new AbortController().signal,
    });

    expect(answer.status).toBe(401);
    expect(environment.signInRejected()).toBe(false);
    expect(environment.cloud.bearer.getBearerToken()).toBe(
      "synthetic-newest-sign-in",
    );
    expect(environmentTransport.fetch).toHaveBeenCalledTimes(2);
    expect(refreshCalls.values).toEqual([`refresh-${ORIGINAL_TOKEN}`]);
  });

  it("does not adopt a sign-in belonging to another user", async () => {
    const environment = cloud();
    await storeCredentials("different-synthetic-user", ROTATED_TOKEN);

    await expect(environment.synchronizeSignIn()).resolves.toBe(false);
    expect(environment.cloud.bearer.getBearerToken()).toBe(ORIGINAL_TOKEN);
    expect(environment.accountStable()).toBe(false);
  });

  it("rejects a sign-out instead of retaining the original sign-in", async () => {
    const environment = cloud();
    await rm(paths.credentials);

    await expect(environment.synchronizeSignIn()).resolves.toBe(false);
    expect(environment.cloud.bearer.getBearerToken()).toBe(ORIGINAL_TOKEN);
    expect(environment.accountStable()).toBe(false);
  });

  it("does not adopt a same-user token still named by credential quarantine", async () => {
    const environment = cloud();
    const digest = createHash("sha256").update(ORIGINAL_TOKEN).digest("hex");
    await writeFile(
      quarantinePath(paths.credentials),
      JSON.stringify({ tokenDigests: [digest] }),
    );

    await expect(environment.synchronizeSignIn()).resolves.toBe(false);
    expect(environment.cloud.bearer.getBearerToken()).toBe(ORIGINAL_TOKEN);
    expect(environment.accountStable()).toBe(false);
  });

  it("denies an initially quarantined credential before the guarded Authn probe", async () => {
    const digest = createHash("sha256").update(ORIGINAL_TOKEN).digest("hex");
    await writeFile(
      quarantinePath(paths.credentials),
      JSON.stringify({ tokenDigests: [digest] }),
    );

    await expect(
      readTaskCloud({
        token: ORIGINAL_TOKEN,
        userId: USER_ID,
        authnBaseUrl: "https://authn.test",
      }),
    ).rejects.toMatchObject({ code: "E_AUTH_REJECTED" });
    expect(guardedProbe.sent).not.toHaveBeenCalled();
  });

  it("rechecks quarantine immediately before the guarded Authn request", async () => {
    const digest = createHash("sha256").update(ORIGINAL_TOKEN).digest("hex");
    guardedProbe.before.mockImplementation(() => {
      writeFileSync(
        quarantinePath(paths.credentials),
        JSON.stringify({ tokenDigests: [digest] }),
      );
    });

    await expect(
      readTaskCloud({
        token: ORIGINAL_TOKEN,
        userId: USER_ID,
        authnBaseUrl: "https://authn.test",
      }),
    ).rejects.toMatchObject({ code: "E_AUTH_REJECTED" });
    expect(guardedProbe.sent).not.toHaveBeenCalled();
  });

  it("rejects the guarded Authn result when its user id does not match sign-in", async () => {
    guardedProbe.userId = "different-synthetic-user";

    await expect(
      readTaskCloud({
        token: ORIGINAL_TOKEN,
        userId: USER_ID,
        authnBaseUrl: "https://authn.test",
      }),
    ).rejects.toMatchObject({ code: "E_AUTH_REJECTED" });
    expect(guardedProbe.sent).toHaveBeenCalledTimes(1);
  });

  it("keeps a strict Give sign-in when an accepted refresh commit retry hits the lock", async () => {
    const environment = createCliEnvironmentCloud(
      {
        token: ORIGINAL_TOKEN,
        userId: USER_ID,
        authnBaseUrl: "https://authn.test",
      },
      false,
    );
    scriptCredentialRotations([
      {
        outcome: "commit-failed",
        credentials: credentials(USER_ID, "accepted-but-not-landed"),
        rejection: null,
        diskPressure: "clear",
      },
      {
        outcome: "lock-busy",
        credentials: null,
        rejection: null,
        diskPressure: null,
      },
    ]);

    await expect(
      environment.refreshSignIn(
        ORIGINAL_TOKEN,
        new AbortController().signal,
        () => true,
      ),
    ).resolves.toBe("unreachable");
    expect(environment.cloud.bearer.getBearerToken()).toBe(ORIGINAL_TOKEN);
    expect(environment.signInRejected()).toBe(false);
  });

  it("does not adopt a superseding sign-in for strict Give", async () => {
    const environment = createCliEnvironmentCloud(
      {
        token: ORIGINAL_TOKEN,
        userId: USER_ID,
        authnBaseUrl: "https://authn.test",
      },
      false,
    );
    scriptCredentialRotations([
      {
        outcome: "superseded",
        credentials: credentials(USER_ID, "sibling-sign-in"),
        rejection: null,
        diskPressure: null,
      },
    ]);

    await expect(
      environment.refreshSignIn(
        ORIGINAL_TOKEN,
        new AbortController().signal,
        () => true,
      ),
    ).resolves.toBe("not-own");
    expect(environment.cloud.bearer.getBearerToken()).toBe(ORIGINAL_TOKEN);
    expect(environment.signInRejected()).toBe(false);
  });

  it.each(["deleted", "tombstoned", "user-mismatch"] as const)(
    "keeps a definitive %s rotate result even when the original account returns before reread",
    async (outcome) => {
      const environment = cloud();
      scriptLossThenRestoreRotations(outcome);

      await expect(
        environment.refreshSignIn(
          ORIGINAL_TOKEN,
          new AbortController().signal,
          () => true,
        ),
      ).resolves.toBe("not-own");
      expect(environment.cloud.bearer.getBearerToken()).toBe(ORIGINAL_TOKEN);
    },
  );
});
