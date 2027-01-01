import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuthenticatedUserFixture } from "../../../../shared/test-fixtures/authenticated-user";
import type { EnvironmentCloud } from "../../../../shared/environment/environment-cloud";
import { fetchSandboxCatalogueViaHttp } from "../../../../shared/host-client/sandbox-control";
import {
  recordingOutput,
  unusedEnvironmentCloud,
  SANDBOX_SELECTION,
  sandboxCatalogue,
} from "./task-cloud-test-support";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import type { TaskCloud } from "../task-placement";
import { planTaskSandbox } from "../task-sandbox";
import { readConfigurationItemKind } from "@traycer-clients/shared/environment/configuration-settings";
import { SANDBOX_DEFAULTS_KIND } from "@traycer-clients/shared/sandboxes/sandbox-defaults";
import { EnvironmentTransportError } from "@traycer-clients/shared/environment/environment-cloud";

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
    return { ...actual, readConfigurationItemKind: vi.fn() };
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

const settingsMock = vi.mocked(readConfigurationItemKind);
const catalogueMock = vi.mocked(fetchSandboxCatalogueViaHttp);

function taskCloudWithPersonalSettings(): TaskCloud {
  const fixture = createAuthenticatedUserFixture({});
  const user = {
    ...fixture,
    environments: { ...fixture.environments, personal: "personal-settings" },
  };
  const environment: EnvironmentCloud = unusedEnvironmentCloud();
  const cloud: TaskCloud = {
    authority: {
      signal: new AbortController().signal,
      userId: user.user.id,
      canAccess: () => true,
    },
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
  it.each([
    {
      arrival: "inside a transport error",
      rejection: (failure: CliError): Error =>
        new EnvironmentTransportError("no answer", failure),
    },
    { arrival: "bare", rejection: (failure: CliError): Error => failure },
  ])(
    "propagates AUTH_REJECTED arriving $arrival instead of using defaults",
    async ({ rejection }) => {
      const signInFailure = new CliError({
        code: CLI_ERROR_CODES.AUTH_REJECTED,
        message: "traycer: sign in again with `traycer login`, then retry.",
        details: null,
        exitCode: 1,
      });
      catalogueMock.mockResolvedValue({
        kind: "ok",
        catalogue: sandboxCatalogue(),
      });
      settingsMock.mockRejectedValueOnce(rejection(signInFailure));
      const output = recordingOutput();

      const cloud = taskCloudWithPersonalSettings();
      await expect(
        planTaskSandbox(cloud, null, SANDBOX_SELECTION, output),
      ).rejects.toBe(signInFailure);
      expect(settingsMock).toHaveBeenCalledWith(
        cloud.environment,
        "personal-settings",
        SANDBOX_DEFAULTS_KIND,
        [],
        null,
      );
      expect(output.humanRequired).not.toHaveBeenCalled();
    },
  );
});
