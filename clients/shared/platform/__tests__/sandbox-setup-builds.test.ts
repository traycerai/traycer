import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  EnvironmentTransport,
  EnvironmentTransportAnswer,
} from "../../environment/environment-cloud";
import {
  createSandboxSetupBuildCalls,
  knownSandboxSetupFailureKind,
  sandboxSetupVersionBuild,
  type SandboxSetupBuildCalls,
} from "../sandbox-setup-builds";

const environmentId = "environment-1";

function build(overrides: Record<string, unknown>) {
  return {
    buildId: "build-1",
    versionId: "version-1",
    os: "linux",
    turnOnCount: 1,
    approvalNumber: 1,
    buildNumber: 1,
    state: "built",
    reason: "approved",
    startedAt: 1,
    endedAt: 2,
    imageCreatedAt: 2,
    failedStep: null,
    failureKind: null,
    costMillicredits: 0,
    payer: null,
    ...overrides,
  };
}

function answering(body: unknown): EnvironmentTransport {
  return () => Promise.resolve({ status: 200, text: JSON.stringify(body) });
}

function calls(transport: EnvironmentTransport): SandboxSetupBuildCalls {
  return createSandboxSetupBuildCalls(
    "https://server.example.invalid",
    () => Promise.resolve(null),
    transport,
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe("setup build calls wait as long as the server may still answer", () => {
  const answers: Record<string, unknown> = {
    list: { builds: [] },
    log: { text: "", before: null, detail: null },
    rebuild: { buildId: "build-2" },
    cancel: { buildIds: ["build-1"] },
    use: {
      os: "linux",
      turnOnCount: 1,
      approvalNumber: 1,
      versionId: "version-1",
    },
  };
  const send = {
    list: (api: SandboxSetupBuildCalls) =>
      api.listSandboxSetupBuilds("bearer", environmentId),
    log: (api: SandboxSetupBuildCalls) =>
      api.readSandboxSetupBuildLog("bearer", environmentId, "build-1", null),
    rebuild: (api: SandboxSetupBuildCalls) =>
      api.rebuildSandboxSetup("bearer", environmentId, {
        os: "linux",
        turnOnCount: 1,
        approvalNumber: 1,
      }),
    cancel: (api: SandboxSetupBuildCalls) =>
      api.cancelSandboxSetupBuild("bearer", environmentId, {
        os: "linux",
        turnOnCount: 1,
        approvalNumber: 1,
      }),
    use: (api: SandboxSetupBuildCalls) =>
      api.useSandboxSetupBuild("bearer", environmentId, "build-1", 1),
  };

  // The list is a read whose late answer changes nothing, so it has its own
  // shorter bound; the others wait as long as the server may still answer.
  const bounds = {
    list: 30_000,
    log: 60_000,
    rebuild: 60_000,
    cancel: 60_000,
    use: 60_000,
  };

  it.each(["list", "log", "rebuild", "cancel", "use"] as const)(
    "takes a %s answer that arrives a second before its bound",
    async (call) => {
      vi.useFakeTimers();
      let answer: (value: EnvironmentTransportAnswer) => void = () => undefined;
      const api = calls(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      );
      const result = send[call](api);
      await vi.advanceTimersByTimeAsync(bounds[call] - 1_000);
      answer({ status: 200, text: JSON.stringify(answers[call]) });

      await expect(result).resolves.toMatchObject({ kind: "ok" });
    },
  );

  it.each(["list", "log", "rebuild", "cancel", "use"] as const)(
    "gives up on a %s call once its bound has passed",
    async (call) => {
      vi.useFakeTimers();
      const api = calls(() => new Promise(() => undefined));
      const result = send[call](api);
      await vi.advanceTimersByTimeAsync(bounds[call]);

      await expect(result).resolves.toEqual({ kind: "no-response" });
    },
  );

  it.each(["list", "log", "rebuild", "cancel", "use"] as const)(
    "gives a %s call its whole bound after a slow proxy token",
    async (call) => {
      vi.useFakeTimers();
      let token: (value: string | null) => void = () => undefined;
      let answer: (value: EnvironmentTransportAnswer) => void = () => undefined;
      const sent: string[] = [];
      const api = createSandboxSetupBuildCalls(
        "https://server.example.invalid",
        () =>
          new Promise((resolve) => {
            token = resolve;
          }),
        (request) => {
          sent.push(request.headers["Proxy-Authorization"] ?? "");
          return new Promise((resolve) => {
            answer = resolve;
          });
        },
      );
      const result = send[call](api);
      // A cold token cache: the desktop provider's acquisition takes 15 s.
      await vi.advanceTimersByTimeAsync(15_000);
      token("proxy-token");
      await vi.advanceTimersByTimeAsync(bounds[call] - 1_000);
      answer({ status: 200, text: JSON.stringify(answers[call]) });

      await expect(result).resolves.toMatchObject({ kind: "ok" });
      expect(sent).toEqual(["Bearer proxy-token"]);
    },
  );

  it("gives up without sending once the proxy token takes past its own bound", async () => {
    vi.useFakeTimers();
    const transport = vi.fn<EnvironmentTransport>(() =>
      Promise.resolve({ status: 200, text: JSON.stringify(answers.rebuild) }),
    );
    const api = createSandboxSetupBuildCalls(
      "https://server.example.invalid",
      () => new Promise(() => undefined),
      transport,
    );
    let settled: unknown = null;
    void send.rebuild(api).then((value) => {
      settled = value;
    });
    await vi.advanceTimersByTimeAsync(20_000);

    expect(settled).toEqual({ kind: "no-response" });
    expect(transport).not.toHaveBeenCalled();
  });
});

describe("setup build answers with values a later server adds", () => {
  it("reads a build whose reason, failed step and payer kind it does not know", async () => {
    const row = build({
      state: "failed",
      reason: "later-reason",
      failedStep: "later-step",
      failureKind: "script",
      later: "a field this app does not read",
      payer: { kind: "later-payer", id: "payer-1" },
    });
    const result = await calls(
      answering({ builds: [row] }),
    ).listSandboxSetupBuilds("bearer", environmentId);

    expect(result).toMatchObject({
      kind: "ok",
      value: {
        builds: [
          {
            buildId: "build-1",
            reason: "later-reason",
            failedStep: "later-step",
            payer: { kind: "later-payer", id: "payer-1" },
          },
        ],
      },
    });
  });

  it("reads a build's stage and failure, as null from an older server and for a later stage", async () => {
    const failed = {
      state: "failed",
      failedStep: "install",
      failureKind: "script",
    };
    const result = await calls(
      answering({
        builds: [
          build({
            ...failed,
            stage: "failed",
            failedStage: "storing",
            failureMessage: "disk full",
          }),
          build(failed),
          build({ ...failed, stage: "cancelled", failedStage: "cancelled" }),
        ],
      }),
    ).listSandboxSetupBuilds("bearer", environmentId);

    const unknown = { stage: null, failedStage: null, failureMessage: null };
    expect(result).toMatchObject({
      kind: "ok",
      value: {
        builds: [
          {
            stage: "failed",
            failedStage: "storing",
            failureMessage: "disk full",
          },
          unknown,
          unknown,
        ],
      },
    });
  });

  it("reads a cancelled build as the version's own, unlike a stopped one", async () => {
    const cancelled = {
      state: "failed",
      failedStep: "system",
      failureKind: "cancelled",
    };
    const result = await calls(
      answering({
        builds: [
          build({ ...cancelled, buildId: "stopped", failureKind: "stopped" }),
          build({ ...cancelled, buildId: "cancelled" }),
          build({ buildId: "built-before" }),
        ],
      }),
    ).listSandboxSetupBuilds("bearer", environmentId);

    if (result.kind !== "ok") throw new Error("Expected builds");
    const shown = sandboxSetupVersionBuild(result.value.builds, {
      versionId: "version-1",
      os: "linux",
    });
    expect(shown?.buildId).toBe("cancelled");
    expect(knownSandboxSetupFailureKind("cancelled")).toBe("cancelled");
  });

  it("reads whether an image can be reused, and a row from a server that does not say", async () => {
    const result = await calls(
      answering({
        builds: [
          build({ imageReusable: true }),
          build({ imageReusable: false }),
          build({}),
        ],
      }),
    ).listSandboxSetupBuilds("bearer", environmentId);

    if (result.kind !== "ok") throw new Error("Expected builds");
    expect(result.value.builds.map((row) => row.imageReusable)).toEqual([
      true,
      false,
      undefined,
    ]);
  });

  it("drops a build for a platform it does not know and keeps the rest", async () => {
    const result = await calls(
      answering({
        builds: [
          build({ buildId: "later-platform", os: "later-os" }),
          build({ buildId: "linux-build" }),
        ],
      }),
    ).listSandboxSetupBuilds("bearer", environmentId);

    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.value.builds.map(({ buildId }) => buildId)).toEqual([
      "linux-build",
    ]);
  });

  it("reads a log page with a field it does not know", async () => {
    const result = await calls(
      answering({ text: "line", before: null, detail: null, later: true }),
    ).readSandboxSetupBuildLog("bearer", environmentId, "build-1", null);

    expect(result).toEqual({
      kind: "ok",
      value: { text: "line", before: null, detail: null },
    });
  });
});
