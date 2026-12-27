import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  writeCredentialsFile,
  type StoredCredentials,
} from "@traycer/protocol/config/credentials";
import { createAuthenticatedUserFixture } from "../../../../shared/test-fixtures/authenticated-user";
import { unsignedJwt } from "../../../../shared/test-fixtures/unsigned-jwt";
import { CLI_ERROR_CODES } from "../../runner/errors";
import * as credentialsStore from "../../store/credentials-store";
import { planTaskSandbox } from "../task-sandbox";
import { readTaskCloud } from "../task-placement";
import { fetchSandboxCatalogueViaHttp } from "@traycer-clients/shared/host-client/sandbox-control";
import {
  SANDBOX_SELECTION,
  sandboxCatalogue,
  recordingOutput,
} from "./task-cloud-test-support";
import { disposeAndRemoveCredentialsDirectory } from "./credentials-reserve-test-support";

const originalCreateCliCredentialsStore =
  credentialsStore.createCliCredentialsStore;
const paths = vi.hoisted(() => ({ credentials: "" }));
const userId = "settings-transport-rejection-user";
const tokenA = unsignedJwt({
  familyId: "settings-transport-family-a",
  generation: 1,
});
const tokenB = unsignedJwt({
  familyId: "settings-transport-family-b",
  generation: 1,
});
let home = "";

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return { ...actual, cliCredentialsPath: () => paths.credentials };
});
vi.mock("@traycer/protocol/config/paths", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@traycer/protocol/config/paths")>();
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
        user: {
          ...fixture,
          user: { ...fixture.user, id: userId },
          environments: {
            ...fixture.environments,
            personal: "settings-transport-environment",
          },
        },
      };
    },
  };
});
vi.mock("../iap-proxy-token", () => ({
  cliIapProxyToken: vi.fn(async () => "synthetic-iap-token"),
}));
vi.mock(
  "@traycer-clients/shared/host-client/sandbox-control",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/sandbox-control")
      >();
    return {
      ...actual,
      fetchSandboxCatalogueViaHttp: vi.fn(),
    };
  },
);

const catalogueMock = vi.mocked(fetchSandboxCatalogueViaHttp);

async function saveCredentials(
  token: string,
  refreshToken: string,
): Promise<void> {
  const credentials: StoredCredentials = {
    token,
    refreshToken,
    savedAt: "2026-01-01T00:00:00.000Z",
    user: {
      id: userId,
      email: "settings-transport@example.test",
      name: "Settings Transport",
    },
  };
  await writeCredentialsFile(paths.credentials, credentials, 0);
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "task-sandbox-settings-transport-"));
  paths.credentials = join(home, "credentials.json");
  await saveCredentials(tokenA, "settings-refresh-A");
  catalogueMock.mockReset();
  catalogueMock.mockResolvedValue({
    kind: "ok",
    catalogue: sandboxCatalogue(),
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  const dir = home;
  home = "";
  await disposeAndRemoveCredentialsDirectory(dir, []);
});

describe("sandbox defaults settings through the real environment transport", () => {
  it("propagates the task sign-in rejection after settings 401 recovery changes family", async () => {
    const settingsRequests: Request[] = [];
    const refreshRequests: Request[] = [];
    let firstSettingsRequest = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        if (url.pathname === "/api/v3/auth/refresh") {
          refreshRequests.push(request);
          return Response.json({
            token: tokenB,
            refreshToken: "settings-refresh-B",
          });
        }
        settingsRequests.push(request);
        if (firstSettingsRequest) {
          firstSettingsRequest = false;
          return Response.json({ error: "expired" }, { status: 401 });
        }
        return Response.json({ items: [] });
      }),
    );
    const cloud = await readTaskCloud({
      token: tokenA,
      userId,
      authnBaseUrl: "https://authn.test",
    });

    await expect(
      planTaskSandbox(cloud, null, SANDBOX_SELECTION, recordingOutput()),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.AUTH_REJECTED,
      message: "traycer: sign in again with `traycer login`, then retry.",
    });
    expect(refreshRequests).toHaveLength(1);
    expect(refreshRequests[0]?.headers.get("authorization")).toBe(
      `Bearer ${tokenA}`,
    );
    expect(
      settingsRequests.every(
        (request) =>
          request.headers.get("authorization") === `Bearer ${tokenA}`,
      ),
    ).toBe(true);
    const store = originalCreateCliCredentialsStore();
    try {
      await expect(store.read()).resolves.toMatchObject({ token: tokenB });
    } finally {
      store.dispose();
    }
  });
});
