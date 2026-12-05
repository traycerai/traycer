import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuthenticatedUserFixture } from "../../../../shared/test-fixtures/authenticated-user";
import type { EnvironmentCloud } from "../../../../shared/environment/environment-cloud";
import { fetchSandboxCatalogueViaHttp } from "../../../../shared/host-client/sandbox-control";
import {
  unusedEnvironmentCloud,
  SANDBOX_SELECTION,
  sandboxCatalogue,
} from "./task-cloud-test-support";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import type { TaskCloud } from "../task-placement";
import { planTaskSandbox } from "../task-sandbox";
import { readConfigurationItemsSettled } from "@traycer-clients/shared/environment/configuration-settings";

vi.mock("../iap-proxy-token", () => ({
  cliIapProxyToken: vi.fn(async () => "synthetic-iap-token"),
}));
vi.mock(
  "@traycer-clients/shared/environment/configuration-settings",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/environment/configuration-settings")
      >();
    return { ...actual, readConfigurationItemsSettled: vi.fn() };
  },
);
vi.mock(
  "@traycer-clients/shared/host-client/sandbox-control",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/sandbox-control")
      >();
    return { ...actual, fetchSandboxCatalogueViaHttp: vi.fn() };
  },
);

const settingsMock = vi.mocked(readConfigurationItemsSettled);
const catalogueMock = vi.mocked(fetchSandboxCatalogueViaHttp);

function taskCloudWithPersonalSettings(): TaskCloud {
  const fixture = createAuthenticatedUserFixture({});
  const user = {
    ...fixture,
    environments: { ...fixture.environments, personal: "personal-settings" },
  };
  const environment: EnvironmentCloud = unusedEnvironmentCloud();
  const cloud: TaskCloud = {
    authnBaseUrl: "https://authn.test",
    user,
    environment,
    sendTask: async (request) =>
      request.send(request.bearer ?? "synthetic-token"),
    bearer: () => "synthetic-token",
    synchronize: async () => "valid",
    bindLease: () => undefined,
  };
  return cloud;
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("task sandbox settings fallback", () => {
  it("propagates AUTH_REJECTED from settled settings pages instead of using defaults", async () => {
    const signInFailure = new CliError({
      code: CLI_ERROR_CODES.AUTH_REJECTED,
      message: "traycer: sign in again with `traycer login`, then retry.",
      details: null,
      exitCode: 1,
    });
    const siblingFailure = new Error("ordinary settings page failed");
    catalogueMock.mockResolvedValue({
      kind: "ok",
      catalogue: sandboxCatalogue(),
    });
    settingsMock.mockRejectedValueOnce(
      new AggregateError([siblingFailure, signInFailure]),
    );

    const cloud = taskCloudWithPersonalSettings();
    await expect(planTaskSandbox(cloud, null, SANDBOX_SELECTION)).rejects.toBe(
      signInFailure,
    );
    expect(settingsMock).toHaveBeenCalledWith(
      cloud.environment,
      "personal-settings",
    );
  });
});
