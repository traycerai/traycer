import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeCredentialsFile } from "@traycer/protocol/config/credentials";
import { createAuthenticatedUserFixture } from "../../../../shared/test-fixtures/authenticated-user";
import { unsignedJwt } from "../../../../shared/test-fixtures/unsigned-jwt";
import {
  acmeTeamSubscription,
  recordingOutput,
} from "./task-cloud-test-support";
import { readTaskCloud } from "../task-placement";
import { planTaskSandbox } from "../task-sandbox";
import { disposeAndRemoveCredentialsDirectory } from "./credentials-reserve-test-support";

const paths = vi.hoisted(() => ({ credentials: "" }));
const USER_ID = "synthetic-team-recovery-user";
const FAMILY = "synthetic-team-recovery-family";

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
vi.mock("../iap-proxy-token", () => ({
  cliIapProxyToken: vi.fn(async () => "synthetic-iap-token"),
}));
vi.mock(
  "../../../../shared/host-client/sandbox-control",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../shared/host-client/sandbox-control")
      >();
    return {
      ...actual,
      fetchSandboxCatalogueViaHttp: vi.fn(async () => ({
        kind: "network-error" as const,
        detail: "synthetic catalogue unavailable",
      })),
    };
  },
);

let home = "";
const tokenA = unsignedJwt({ familyId: FAMILY, generation: 1 });
const tokenB = unsignedJwt({ familyId: FAMILY, generation: 2 });

async function saveToken(token: string): Promise<void> {
  await writeCredentialsFile(
    paths.credentials,
    {
      token,
      refreshToken: `refresh-${token}`,
      savedAt: "2026-01-01T00:00:00.000Z",
      user: { id: USER_ID, email: "team-test@example.test", name: "Team Test" },
    },
    0,
  );
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "team-env-recovery-"));
  paths.credentials = join(home, "credentials.json");
  await saveToken(tokenA);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  const dir = home;
  home = "";
  await disposeAndRemoveCredentialsDirectory(dir, []);
});

describe("planTaskSandbox team environment recovery", () => {
  it("retries the real team-environment request with a committed same-family token", async () => {
    const readCloud = await readTaskCloud({
      token: tokenA,
      userId: USER_ID,
      authnBaseUrl: "https://authn.test",
    });
    const cloud = {
      ...readCloud,
      user: { ...readCloud.user, teamSubscriptions: [acmeTeamSubscription()] },
    };
    const sent: string[] = [];
    let replaced = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (_input: RequestInfo | URL, init: RequestInit | undefined) => {
          const bearer = new Headers(init?.headers).get("authorization") ?? "";
          sent.push(bearer);
          if (!replaced) {
            replaced = true;
            await saveToken(tokenB);
          }
          if (bearer === `Bearer ${tokenA}`)
            return Response.json({ error: "expired" }, { status: 401 });
          return Response.json({ environmentId: "env-acme" }, { status: 200 });
        },
      ),
    );

    await expect(
      planTaskSandbox(
        cloud,
        "acme",
        { harnessId: "codex", model: "test" },
        recordingOutput(),
      ),
    ).rejects.toThrow("couldn't read sandbox sizes and prices");

    expect(sent).toEqual([`Bearer ${tokenA}`, `Bearer ${tokenB}`]);
  });

  it.each([
    { status: 403, title: "403" },
    { status: 404, title: "404 not-a-member" },
  ])("does not retry a team request answered $title", async ({ status }) => {
    const cloud = await readTaskCloud({
      token: tokenA,
      userId: USER_ID,
      authnBaseUrl: "https://authn.test",
    });
    const taskCloud = {
      ...cloud,
      user: { ...cloud.user, teamSubscriptions: [acmeTeamSubscription()] },
    };
    const sent: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (_input: RequestInfo | URL, init: RequestInit | undefined) => {
          sent.push(new Headers(init?.headers).get("authorization") ?? "");
          return Response.json({}, { status });
        },
      ),
    );

    await expect(
      planTaskSandbox(
        taskCloud,
        "acme",
        { harnessId: "codex", model: "test" },
        recordingOutput(),
      ),
    ).rejects.toThrow("couldn't read your team's sandbox settings");

    expect(sent).toEqual([`Bearer ${tokenA}`]);
  });

  it("preserves team sign-in rejection when catalogue lookup also fails", async () => {
    const cloud = await readTaskCloud({
      token: tokenA,
      userId: USER_ID,
      authnBaseUrl: "https://authn.test",
    });
    const taskCloud = {
      ...cloud,
      user: { ...cloud.user, teamSubscriptions: [acmeTeamSubscription()] },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (new URL(String(input)).pathname === "/api/v3/auth/refresh")
          return Response.json({
            token: unsignedJwt({ familyId: "another-family", generation: 1 }),
            refreshToken: "refresh-new-login",
          });
        return Response.json({ error: "expired" }, { status: 401 });
      }),
    );

    await expect(
      planTaskSandbox(
        taskCloud,
        "acme",
        { harnessId: "codex", model: "test" },
        recordingOutput(),
      ),
    ).rejects.toMatchObject({ code: "E_AUTH_REJECTED" });
  });
});
