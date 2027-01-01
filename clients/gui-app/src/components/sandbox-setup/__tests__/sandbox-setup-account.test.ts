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

  it("retries only an older service's strict version request and leaves its two settings available", async () => {
    const requests: unknown[] = [];
    const invalid = {
      statusCode: 400,
      error: "Sandbox setup request is invalid",
    };
    const cloud: EnvironmentCloud = {
      ...settingsCloud(400, invalid),
      transport: (request) => {
        requests.push(request.body);
        return Promise.resolve({ status: 400, text: JSON.stringify(invalid) });
      },
    };
    const input = { environmentId: target.environmentId, versionId };
    await expect(
      readSandboxSetupVersion(cloud, target.environmentId, versionId),
    ).rejects.toMatchObject({ status: 400 });
    expect(requests).toEqual([{ ...input, supportsMacOS: true }, input]);
    await expect(
      readSandboxSetupSettings(cloud, { ...target, os: "macos" }),
    ).resolves.toBeNull();
    await expect(readSandboxSetupSettings(cloud, target)).rejects.toMatchObject(
      { status: 400 },
    );
  });

  it("surfaces a structured refusal without trying another contract", async () => {
    const code = "setup_macos_unsupported";
    const responses = settingsCloud(400, {
      code,
      error: "Sandbox setup request is invalid",
    });
    let calls = 0;
    const cloud: EnvironmentCloud = {
      ...responses,
      transport: (request) => {
        calls++;
        return responses.transport(request);
      },
    };
    await expect(
      readSandboxSetupVersion(cloud, target.environmentId, versionId),
    ).rejects.toMatchObject({ code, status: 400 });
    expect(calls).toBe(1);
  });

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

describe("readSandboxSetupVersion reads fields it does not know", () => {
  const status = {
    versionId,
    os: "linux",
    state: "sent",
    current: true,
    replaced: false,
    sender: null,
    approver: null,
    discarder: null,
  };
  const view = {
    ...status,
    baseVersionId: null,
    sourceHostId: null,
    author: null,
    proposalRepositories: [{ owner: "org", repo: "first" }],
    baseScript: null,
    content: {
      script: "npm ci",
      needsSecrets: false,
      repositories: [{ owner: "org", repo: "first" }],
      repositoryVersions: [],
      card: {
        summary: "Install",
        installed: [],
        checks: [{ name: "node --version", outcome: "passed", detail: null }],
        toCommit: [],
        updates: [],
        downloadUrls: [],
      },
    },
  };
  const read = (body: unknown) =>
    readSandboxSetupVersion(settingsCloud(200, body), "env-1", versionId);

  it("accepts a status with a field a later service adds", async () => {
    const answer = await read({
      setup: { enabled: true, turnOnCount: 2 },
      version: { ...status, laterField: "kept out" },
      laterTopLevel: 1,
    });

    expect(answer?.version).toEqual(status);
  });

  it("reads a view with added fields as a view, and a check outcome it does not know as written", async () => {
    const answer = await read({
      setup: { enabled: true, turnOnCount: 2 },
      version: {
        ...view,
        heldLock: null,
        createdAt: "2026-11-28T00:00:00.000Z",
        content: {
          ...view.content,
          toolAnswers: [],
          card: {
            ...view.content.card,
            checks: [
              { name: "node --version", outcome: "warned", detail: null },
            ],
          },
        },
      },
    });

    const version = answer?.version;
    if (version === undefined || !("content" in version))
      throw new Error("expected a version view");
    expect(version.content.card.checks).toEqual([
      { name: "node --version", outcome: "warned", detail: null },
    ]);
  });

  it("keeps what a proposal says of its tools, packages and checks", async () => {
    const installed = [
      {
        tool: "node",
        version: "24.20.0",
        repositories: ["org/first"],
        unpinned: false,
        versionFrom: ".nvmrc",
        onSandbox: null,
      },
      // Its host could not tell what the sandbox had.
      { tool: "jq", version: "1.7.1", unpinned: true, versionFrom: null },
    ];
    const checks = [
      {
        name: "unit",
        outcome: "passed",
        detail: null,
        ranBy: "a later runner",
        command: "bun test",
        output: "12 passed",
        earlierFailure: "A port was taken; freed it.",
      },
    ];
    const answer = await read({
      setup: { enabled: true, turnOnCount: 2 },
      version: {
        ...view,
        content: {
          ...view.content,
          card: {
            ...view.content.card,
            installed,
            systemPackages: ["jq"],
            checks,
          },
        },
      },
    });

    const version = answer?.version;
    if (version === undefined || !("content" in version))
      throw new Error("expected a version view");
    expect(version.content.card.installed).toStrictEqual(installed);
    expect(version.content.card.systemPackages).toStrictEqual(["jq"]);
    expect(version.content.card.checks).toStrictEqual(checks);
  });

  it("refuses a view whose content does not parse rather than reading it as a status", async () => {
    await expect(
      read({
        setup: { enabled: true, turnOnCount: 2 },
        version: { ...view, content: { ...view.content, script: 7 } },
      }),
    ).rejects.toThrow();
  });
});
