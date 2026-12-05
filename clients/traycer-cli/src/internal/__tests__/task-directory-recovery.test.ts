import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deleteCredentialsFile,
  writeCredentialsFile,
} from "@traycer/protocol/config/credentials";
import { createAuthenticatedUserFixture } from "../../../../shared/test-fixtures/authenticated-user";
import { unsignedJwt } from "../../../../shared/test-fixtures/unsigned-jwt";
import { CLI_ERROR_CODES } from "../../runner/errors";
import {
  HOST_CONNECT_WAIT_MS,
  readTaskCloud,
  readTaskHosts,
  waitForTaskHost,
} from "../task-placement";
import { hostRow } from "./task-cloud-test-support";

const paths = vi.hoisted(() => ({ credentials: "" }));
const USER_ID = "synthetic-directory-recovery-user";
const FAMILY = "synthetic-directory-recovery-family";
const tokenA = unsignedJwt({ familyId: FAMILY, generation: 1 });
const tokenB = unsignedJwt({ familyId: FAMILY, generation: 2 });
let home = "";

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
    validateAuthTokenIdentityAccessOnly: async () => {
      const fixture = createAuthenticatedUserFixture({});
      return {
        kind: "valid" as const,
        user: { ...fixture, user: { ...fixture.user, id: USER_ID } },
      };
    },
  };
});

async function saveToken(token: string): Promise<void> {
  await writeCredentialsFile(
    paths.credentials,
    {
      token,
      refreshToken: `refresh-${token}`,
      savedAt: "2026-01-01T00:00:00.000Z",
      user: { id: USER_ID, email: "directory@example.test", name: "Directory" },
    },
    0,
  );
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "task-directory-recovery-"));
  paths.credentials = join(home, "credentials.json");
  await saveToken(tokenA);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(home, { recursive: true, force: true });
});

describe("task directory bearer recovery", () => {
  it("reports the existing unreachable result when the deadline aborts an active directory request", async () => {
    const cloud = await readTaskCloud({
      token: tokenA,
      userId: USER_ID,
      authnBaseUrl: "https://authn.test",
    });
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout");
    timeout.mockReturnValueOnce(deadline.signal);
    const started = Promise.withResolvers<void>();
    const fetchHosts = vi.fn(
      (_input: RequestInfo | URL, init: RequestInit | undefined) => {
        const signal = init?.signal;
        if (signal == null) throw new Error("directory request has no signal");
        return new Promise<Response>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
          started.resolve();
        });
      },
    );
    vi.stubGlobal("fetch", fetchHosts);
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const waiting = expect(
        waitForTaskHost(cloud, "directory-host"),
      ).rejects.toMatchObject({ code: CLI_ERROR_CODES.HOST_UNREACHABLE });
      await started.promise;
      expect(timeout).toHaveBeenCalledWith(HOST_CONNECT_WAIT_MS);
      clock.mockReturnValue(now + HOST_CONNECT_WAIT_MS);
      deadline.abort();
      await waiting;
      expect(fetchHosts).toHaveBeenCalledTimes(1);
    } finally {
      deadline.abort();
      clock.mockRestore();
      timeout.mockRestore();
    }
  });

  it("rejects the held directory response when sign-out removes the live credentials", async () => {
    const cloud = await readTaskCloud({
      token: tokenA,
      userId: USER_ID,
      authnBaseUrl: "https://authn.test",
    });
    const started = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", () => {
      started.resolve();
      return response.promise;
    });
    const result = expect(readTaskHosts(cloud)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.AUTH_REJECTED,
    });
    await started.promise;
    try {
      await deleteCredentialsFile(paths.credentials);
    } finally {
      response.resolve(
        Response.json({ hosts: [hostRow("directory-host", "Directory", {})] }),
      );
    }
    await result;
  });

  it("retries the real directory request with a committed same-family token", async () => {
    const cloud = await readTaskCloud({
      token: tokenA,
      userId: USER_ID,
      authnBaseUrl: "https://authn.test",
    });
    const sent: string[] = [];
    const refreshBodies: string[] = [];
    let firstRequest = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const url = new URL(String(input));
        const bearer = new Headers(init?.headers).get("authorization") ?? "";
        if (url.pathname === "/api/v3/auth/refresh") {
          refreshBodies.push(String(init?.body ?? ""));
          return Response.json({
            token: tokenB,
            refreshToken: `refresh-${tokenB}`,
          });
        }
        sent.push(bearer);
        if (firstRequest) {
          firstRequest = false;
          return Response.json({ error: "expired" }, { status: 401 });
        }
        return Response.json({
          hosts: [hostRow("directory-host", "Directory", {})],
        });
      }),
    );

    await expect(readTaskHosts(cloud)).resolves.toEqual([
      hostRow("directory-host", "Directory", {}),
    ]);
    expect(sent).toEqual([`Bearer ${tokenA}`, `Bearer ${tokenB}`]);
    expect(refreshBodies).toHaveLength(1);
    expect(JSON.parse(refreshBodies[0] ?? "{}")).toMatchObject({
      refreshToken: `refresh-${tokenA}`,
    });
  });
});
