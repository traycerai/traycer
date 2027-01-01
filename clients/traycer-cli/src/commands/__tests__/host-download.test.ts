import {
  readHostDownloadFailure,
  readHostUpdateLastAttempt,
  removeHostUpdateLastAttempt,
  writeHostUpdateLastAttempt,
} from "@traycer-clients/shared/host-update";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const mocks = vi.hoisted(() => ({
  downloadAndStageHostMock: vi.fn(),
}));

vi.mock("../../installer/download-stage", () => ({
  downloadAndStageHost: mocks.downloadAndStageHostMock,
}));

import { buildHostDownloadCommand } from "../host-download";
import type { CommandContext } from "../../runner/runner";
import type { HostDownloadOutcome } from "../../installer/download-stage";
import { CLI_ERROR_CODES, cliError } from "../../runner/errors";
import { hostHomeDir } from "../../store/paths";

function fakeCtx(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: false,
      environment: "production",
      logger: {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      },
    },
    output: {
      progress: vi.fn(),
      human: vi.fn(),
      humanRequired: vi.fn(),
      emitResult: vi.fn(),
      emitError: vi.fn(),
    },
    progress: vi.fn(),
  };
}

describe("buildHostDownloadCommand", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("forwards the version request and automatic flag", async () => {
    mocks.downloadAndStageHostMock.mockResolvedValue({
      outcome: "promoted",
      stagedVersion: "1.5.0",
      installedVersion: "1.0.0",
    } satisfies HostDownloadOutcome);
    const command = buildHostDownloadCommand({
      versionRequest: "1.5.0",
      automatic: true,
    });
    await command(fakeCtx());
    expect(mocks.downloadAndStageHostMock).toHaveBeenCalledWith(
      expect.objectContaining({
        environment: "production",
        versionRequest: "1.5.0",
        automatic: true,
        registryClient: null,
      }),
    );
  });

  it("defaults versionRequest to null (latest) when omitted", async () => {
    mocks.downloadAndStageHostMock.mockResolvedValue({
      outcome: "short-circuit",
      reason: "installed-up-to-date",
      targetVersion: "1.0.0",
      installedVersion: "1.0.0",
      stagedVersion: null,
    } satisfies HostDownloadOutcome);
    const command = buildHostDownloadCommand({
      versionRequest: null,
      automatic: false,
    });
    await command(fakeCtx());
    expect(mocks.downloadAndStageHostMock).toHaveBeenCalledWith(
      expect.objectContaining({ versionRequest: null, automatic: false }),
    );
  });

  const humanCases: Array<{
    readonly outcome: HostDownloadOutcome;
    readonly expected: string;
  }> = [
    {
      outcome: {
        outcome: "short-circuit",
        reason: "installed-up-to-date",
        targetVersion: "1.0.0",
        installedVersion: "1.0.0",
        stagedVersion: null,
      },
      expected: "host already at 1.0.0 (no-op)",
    },
    {
      outcome: {
        outcome: "short-circuit",
        reason: "already-staged",
        targetVersion: "1.5.0",
        installedVersion: "1.0.0",
        stagedVersion: "1.5.0",
      },
      expected: "host 1.5.0 already staged (no-op)",
    },
    {
      outcome: {
        outcome: "short-circuit",
        reason: "automatic-refused-incomparable-installed",
        targetVersion: "1.5.0",
        installedVersion: "local-abc",
        stagedVersion: null,
      },
      expected:
        "automatic download refused: installed version local-abc is not comparable to the registry",
    },
    {
      outcome: {
        outcome: "discarded",
        reason: "install-record-vanished",
        targetVersion: "1.5.0",
      },
      expected:
        "discarded download 1.5.0: host was uninstalled during download",
    },
    {
      outcome: {
        outcome: "discarded",
        reason: "not-strictly-newer",
        targetVersion: "1.2.0",
      },
      expected:
        "discarded download 1.2.0: no longer newer than the current install/stage",
    },
    {
      outcome: {
        outcome: "promoted",
        stagedVersion: "1.5.0",
        installedVersion: "1.0.0",
      },
      expected: "staged host 1.5.0 (installed: 1.0.0)",
    },
  ];

  it.each(humanCases)(
    "renders human summary for $outcome.outcome/$outcome.reason",
    async ({ outcome, expected }) => {
      mocks.downloadAndStageHostMock.mockResolvedValue(outcome);
      const command = buildHostDownloadCommand({
        versionRequest: null,
        automatic: false,
      });
      const result = await command(fakeCtx());
      expect(result.human).toBe(expected);
      expect(result.data).toEqual(outcome);
      expect(result.exitCode).toBe(0);
    },
  );
});

describe("the record a download leaves", () => {
  const home = (): string => hostHomeDir("production");
  const last = () => readHostDownloadFailure(home());
  const busy = cliError({
    code: CLI_ERROR_CODES.CLI_LOCK_BUSY,
    message: "Another Traycer command is updating the host",
    details: {},
    exitCode: 75,
  });

  beforeEach(async () => {
    await removeHostUpdateLastAttempt(home());
  });

  afterEach(() => {
    vi.resetAllMocks();
    vi.unstubAllEnvs();
  });

  function download(versionRequest: string | null): Promise<unknown> {
    return buildHostDownloadCommand({ versionRequest, automatic: false })(
      fakeCtx(),
    );
  }

  it("one stopped before any transfer did not run", async () => {
    mocks.downloadAndStageHostMock.mockRejectedValue(busy);
    await expect(download("1.5.0")).rejects.toBe(busy);
    expect(await last()).toMatchObject({
      command: "host download",
      initiator: "manual",
      outcome: "refused",
      targetVersion: "1.5.0",
      code: CLI_ERROR_CODES.CLI_LOCK_BUSY,
      message: busy.message,
    });
  });

  it("one that broke in transfer failed, and names what it was fetching", async () => {
    const lost = new Error("connection reset");
    mocks.downloadAndStageHostMock.mockImplementation(
      async (options: {
        readonly onWillDownload: (version: string) => Promise<void>;
      }) => {
        await options.onWillDownload("1.6.0");
        throw lost;
      },
    );
    await expect(download(null)).rejects.toBe(lost);
    expect(await last()).toMatchObject({
      outcome: "failed",
      targetVersion: "1.6.0",
      code: null,
      message: "connection reset",
    });
  });

  it.each([
    {
      code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      message: "a newer update attempt took the stage during download",
      details: { phase: "waiting-for-work" },
    },
    {
      code: CLI_ERROR_CODES.CLI_LOCK_BUSY,
      message: "host download lost its promotion lock",
      details: { reason: "host-download", holder: null },
    },
  ] as const)(
    "records a promotion race lost with $code after transfer as refused",
    async ({ code, message, details }) => {
      const lostRace = cliError({ code, message, details, exitCode: 75 });
      mocks.downloadAndStageHostMock.mockImplementation(
        async (options: {
          readonly onWillDownload: (version: string) => Promise<void>;
        }) => {
          await options.onWillDownload("1.6.0");
          throw lostRace;
        },
      );

      await expect(download(null)).rejects.toBe(lostRace);
      expect(await last()).toMatchObject({
        command: "host download",
        initiator: "manual",
        outcome: "refused",
        targetVersion: "1.6.0",
        code,
        message,
      });
    },
  );

  it("one the app ran says so", async () => {
    mocks.downloadAndStageHostMock.mockRejectedValue(busy);
    vi.stubEnv("TRAYCER_HOST_UPDATE_INITIATOR", "desktop");
    await expect(download(null)).rejects.toBe(busy);
    expect(await last()).toMatchObject({ initiator: "desktop" });
  });

  const failure = {
    command: "host download",
    initiator: "desktop",
    outcome: "failed",
    targetVersion: "1.5.0",
    attemptId: null,
    code: null,
    message: "connection reset",
  } as const;

  it("one that stages clears the failure before it", async () => {
    await writeHostUpdateLastAttempt(home(), failure, { info: vi.fn() });
    mocks.downloadAndStageHostMock.mockResolvedValue({
      outcome: "promoted",
      stagedVersion: "1.5.0",
      installedVersion: "1.4.0",
    });
    await download(null);
    expect(await last()).toBeNull();
  });

  it.each<[string, HostDownloadOutcome]>([
    [
      "already staged",
      {
        outcome: "short-circuit",
        reason: "already-staged",
        targetVersion: "1.4.0",
        stagedVersion: "1.4.0",
        installedVersion: "1.3.0",
      },
    ],
    [
      "up to date",
      {
        outcome: "short-circuit",
        reason: "installed-up-to-date",
        targetVersion: "1.4.0",
        stagedVersion: null,
        installedVersion: "1.4.0",
      },
    ],
    [
      "refused automatically",
      {
        outcome: "short-circuit",
        reason: "automatic-refused-incomparable-installed",
        targetVersion: "1.5.0",
        stagedVersion: null,
        installedVersion: "local-1",
      },
    ],
    [
      "discarded as no longer newer",
      {
        outcome: "discarded",
        reason: "not-strictly-newer",
        targetVersion: "1.5.0",
      },
    ],
    [
      "discarded by an uninstall",
      {
        outcome: "discarded",
        reason: "install-record-vanished",
        targetVersion: "1.5.0",
      },
    ],
  ])("one that ends %s leaves it standing", async (_name, result) => {
    await writeHostUpdateLastAttempt(home(), failure, { info: vi.fn() });
    mocks.downloadAndStageHostMock.mockResolvedValue(result);
    await download(null);
    expect(await last()).toMatchObject({ message: "connection reset" });
  });

  it("one that is refused leaves the update it found standing", async () => {
    await writeHostUpdateLastAttempt(
      home(),
      { ...failure, command: "host update", outcome: "parked" },
      { info: vi.fn() },
    );
    mocks.downloadAndStageHostMock.mockRejectedValue(busy);
    await expect(download(null)).rejects.toBe(busy);
    expect(await readHostUpdateLastAttempt(home())).toMatchObject({
      command: "host update",
      outcome: "parked",
    });
  });
});
