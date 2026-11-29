import { describe, expect, it } from "vitest";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  readSandboxSetupSettings,
  readSandboxSetupVersion,
} from "../sandbox-setup-account";

const versionId = "11111111-1111-4111-8111-111111111111";

const baseSettings = {
  setup: { enabled: true, turnOnCount: 2 },
  waiting: [
    {
      versionId,
      author: {
        userId: "22222222-2222-4222-8222-222222222222",
        displayName: "Owner",
      },
      repositories: [
        { owner: "org", repo: "first" },
        { owner: "org", repo: "second" },
      ],
      sentAt: "2026-11-28T00:00:00.000Z",
    },
  ],
  approved: null,
  running: null,
  history: [],
};

function settingsCloud(status: number, body: unknown): EnvironmentCloud {
  return {
    authnBaseUrl: "https://authn.example.invalid",
    bearer: { kind: "cloud", getBearerToken: () => "bearer" },
    onOriginSignIn: () => true,
    transport: () => Promise.resolve({ status, text: JSON.stringify(body) }),
  };
}

const target = { environmentId: "env-1", os: "linux" } as const;

describe("readSandboxSetupSettings waiting repository projection", () => {
  it("accepts the editor response without member-only repository metadata", async () => {
    const settings = await readSandboxSetupSettings(
      settingsCloud(200, { ...baseSettings, canEdit: true }),
      target,
    );

    expect(settings?.canEdit).toBe(true);
    expect(settings?.waitingRepositories).toBeUndefined();
  });

  it("retains the narrow waiting repository list returned to a member", async () => {
    const settings = await readSandboxSetupSettings(
      settingsCloud(200, {
        ...baseSettings,
        canEdit: false,
        waiting: [],
        waitingRepositories: [{ owner: "org", repo: "second" }],
      }),
      target,
    );

    expect(settings?.waitingRepositories).toEqual([
      { owner: "org", repo: "second" },
    ]);
  });
});

describe("sandbox setup capability probe", () => {
  const oldRoute = {
    statusCode: 404,
    error: "Not Found",
    message: "Route POST:/api/v3/sandbox-setup/settings not found",
  };

  it.each([oldRoute, { ...oldRoute, code: 404 }])(
    "reports absence for a Settings 404 without a string code",
    async (body) => {
      await expect(
        readSandboxSetupSettings(settingsCloud(404, body), target),
      ).resolves.toBeNull();
    },
  );

  it("treats an unavailable version as absent only on the version route", async () => {
    const versionUnavailable = settingsCloud(404, {
      code: "setup_version_unavailable",
    });

    await expect(
      readSandboxSetupVersion(
        versionUnavailable,
        target.environmentId,
        versionId,
      ),
    ).resolves.toBeNull();
    await expect(
      readSandboxSetupSettings(versionUnavailable, target),
    ).rejects.toMatchObject({
      code: "setup_version_unavailable",
      status: 404,
    });
  });

  it("hides an uncoded version 404 and rejects a coded environment error", async () => {
    await expect(
      readSandboxSetupVersion(
        settingsCloud(404, oldRoute),
        target.environmentId,
        versionId,
      ),
    ).resolves.toBeNull();
    const code = "setup_environment_unavailable";
    await expect(
      readSandboxSetupVersion(
        settingsCloud(404, { code }),
        target.environmentId,
        versionId,
      ),
    ).rejects.toMatchObject({ code, status: 404 });
  });

  it("rejects both service and transport failures on the probe", async () => {
    const cloud = settingsCloud(500, { statusCode: 500 });
    await expect(readSandboxSetupSettings(cloud, target)).rejects.toMatchObject(
      { status: 500 },
    );
    await expect(
      readSandboxSetupSettings(
        { ...cloud, transport: () => Promise.reject(new Error("offline")) },
        target,
      ),
    ).rejects.toMatchObject({ kind: "no_response" });
  });
});
