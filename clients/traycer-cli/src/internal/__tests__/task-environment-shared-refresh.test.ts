import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeCredentialsFile } from "@traycer/protocol/config/credentials";
import { unsignedJwt } from "../../../../shared/test-fixtures/unsigned-jwt";
import { fetchEnvironmentTransport } from "../../../../shared/environment/environment-cloud";
import * as credentialsStore from "../../store/credentials-store";
import { createCliEnvironmentCloud } from "../cli-environment-cloud";
import { disposeAndRemoveCredentialsDirectory } from "./credentials-reserve-test-support";

const paths = vi.hoisted(() => ({ credentials: "" }));
const userId = "synthetic-concurrent-refresh-user";
const familyId = "synthetic-concurrent-refresh-family";
const tokenA = unsignedJwt({ familyId, generation: 1 });
const tokenB = unsignedJwt({ familyId, generation: 2 });
let home = "";

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return { ...actual, cliCredentialsPath: () => paths.credentials };
});

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve = (_value: T): void => undefined;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function saveCredentials(
  token: string,
  refreshToken: string,
): Promise<void> {
  await writeCredentialsFile(
    paths.credentials,
    {
      token,
      refreshToken,
      savedAt: "2026-01-01T00:00:00.000Z",
      user: { id: userId, email: "synthetic@example.test", name: "Synthetic" },
    },
    0,
  );
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "task-shared-refresh-"));
  paths.credentials = join(home, "credentials.json");
  await saveCredentials(tokenA, "refresh-A");
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  const dir = home;
  home = "";
  await disposeAndRemoveCredentialsDirectory(dir, []);
});

describe("task environment shared refresh", () => {
  it("returns the original 401 when recovery finishes spent after a successor is committed", async () => {
    const cloud = createCliEnvironmentCloud(
      { token: tokenA, userId, authnBaseUrl: "https://authn.test" },
      true,
    );
    await cloud.synchronize();
    const recoveryEntered = deferred<void>();
    const releaseRecovery = deferred<void>();
    const answer = new Response("original unauthorized", { status: 401 });
    const sent: string[] = [];
    const pending = cloud.sendTask({
      signal: new AbortController().signal,
      bearer: tokenA,
      send: async (bearer) => {
        sent.push(bearer);
        return answer;
      },
      isUnauthorized: (value) => value.status === 401,
      recovery: async () => {
        recoveryEntered.resolve();
        await releaseRecovery.promise;
        return "spent";
      },
    });
    await recoveryEntered.promise;
    await saveCredentials(tokenB, "refresh-B");
    releaseRecovery.resolve();
    await expect(pending).resolves.toBe(answer);
    expect(sent).toEqual([tokenA]);
  });

  it("skips recovery when demand is already stale after the first 401", async () => {
    const cloud = createCliEnvironmentCloud(
      { token: tokenA, userId, authnBaseUrl: "https://authn.test" },
      true,
    );
    await cloud.synchronize();
    const storeReads = vi.spyOn(credentialsStore, "createCliCredentialsStore");
    const answer = new Response("unauthorized", { status: 401 });
    const sent: string[] = [];
    const recovery = vi.fn(async () => "spent" as const);
    const stillCurrent = vi.fn(() => false);
    await expect(
      cloud.sendTask({
        signal: new AbortController().signal,
        bearer: tokenA,
        send: async (bearer) => {
          sent.push(bearer);
          return answer;
        },
        isUnauthorized: (value) => value.status === 401,
        stillCurrent,
        recovery,
      }),
    ).resolves.toBe(answer);
    expect(recovery).not.toHaveBeenCalled();
    expect(storeReads).not.toHaveBeenCalled();
    expect(sent).toEqual([tokenA]);
  });

  it("returns the first 401 when demand retires during recovery", async () => {
    const cloud = createCliEnvironmentCloud(
      { token: tokenA, userId, authnBaseUrl: "https://authn.test" },
      true,
    );
    await cloud.synchronize();
    const entered = deferred<void>();
    const release = deferred<void>();
    const answer = new Response("unauthorized", { status: 401 });
    const sent: string[] = [];
    let storeReadCount = 0;
    const createStore = credentialsStore.createCliCredentialsStore;
    vi.spyOn(credentialsStore, "createCliCredentialsStore").mockImplementation(
      () => {
        const store = createStore();
        const read = store.read.bind(store);
        vi.spyOn(store, "read").mockImplementation(async () => {
          storeReadCount += 1;
          return read();
        });
        return store;
      },
    );
    let current = true;
    const pending = cloud.sendTask({
      signal: new AbortController().signal,
      bearer: tokenA,
      send: async (bearer) => {
        sent.push(bearer);
        return answer;
      },
      isUnauthorized: (value) => value.status === 401,
      stillCurrent: () => current,
      recovery: async () => {
        entered.resolve();
        await release.promise;
        current = false;
        return "adopted";
      },
    });
    await entered.promise;
    release.resolve();
    await expect(pending).resolves.toBe(answer);
    expect(storeReadCount).toBe(1);
    expect(sent).toEqual([tokenA]);
  });

  it("shares one held real refresh response across concurrent 401s and retries both", async () => {
    const cloud = createCliEnvironmentCloud(
      { token: tokenA, userId, authnBaseUrl: "https://authn.test" },
      true,
    );
    await expect(cloud.synchronize()).resolves.toBe("valid");
    const refreshStarted = deferred<void>();
    const releaseRefresh = deferred<void>();
    const refreshBodies: string[] = [];
    const environmentBearers: string[] = [];
    const bothRequestsEnteredRecovery = deferred<void>();
    let recoveryEntries = 0;
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const url = String(input);
        const bearer = new Headers(init?.headers).get("authorization") ?? "";
        if (url.endsWith("/api/v3/auth/refresh")) {
          refreshBodies.push(String(init?.body ?? ""));
          refreshStarted.resolve();
          await releaseRefresh.promise;
          return Response.json({ token: tokenB, refreshToken: "refresh-B" });
        }
        environmentBearers.push(bearer);
        if (bearer === `Bearer ${tokenA}`) {
          return Response.json({ error: "expired" }, { status: 401 });
        }
        return Response.json({ ok: true }, { status: 200 });
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    const request = (path: string) =>
      cloud.sendTask({
        signal: new AbortController().signal,
        bearer: tokenA,
        send: (bearer) =>
          fetchEnvironmentTransport({
            url: `https://authn.test/api/v3/environments/${path}`,
            method: "GET",
            headers: { Authorization: `Bearer ${bearer}` },
            body: null,
            signal: new AbortController().signal,
          }),
        isUnauthorized: (answer) => answer.status === 401,
        recovery: (run) => {
          recoveryEntries += 1;
          if (recoveryEntries === 2) bothRequestsEnteredRecovery.resolve();
          return run(() => true);
        },
      });

    const first = request("settings-a");
    const second = request("settings-b");
    await Promise.all([
      refreshStarted.promise,
      bothRequestsEnteredRecovery.promise,
    ]);
    releaseRefresh.resolve();
    const answers = await Promise.all([first, second]);

    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    expect(refreshBodies).toHaveLength(1);
    expect(JSON.parse(refreshBodies[0] ?? "{}")).toMatchObject({
      refreshToken: "refresh-A",
    });
    expect(environmentBearers).toEqual([
      `Bearer ${tokenA}`,
      `Bearer ${tokenA}`,
      `Bearer ${tokenB}`,
      `Bearer ${tokenB}`,
    ]);
  });
});
