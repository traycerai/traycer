import { mock } from "bun:test";
import { dirname } from "node:path";
import * as fsPromises from "node:fs/promises";
import { access, writeFile } from "node:fs/promises";
import type { BeforeCooperativeCommit } from "../../../service/index";
import type { CommandContext } from "../../../runner/runner";

const [boundary, gatePath, resultPath, platformMode, version] =
  process.argv.slice(2);
if (
  (boundary !== "before-rename" &&
    boundary !== "after-rename" &&
    boundary !== "between-renames") ||
  gatePath === undefined ||
  resultPath === undefined ||
  (platformMode !== "native" && platformMode !== "darwin-launch")
) {
  throw new Error("invalid host apply crash worker arguments");
}

if (platformMode === "darwin-launch") {
  Object.defineProperty(process, "platform", { value: "darwin" });
}

while (true) {
  try {
    await access(gatePath);
    break;
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const os = { ...(await import("node:os")) };
// The fake launchd job belongs to the fixture account, even on runtimes
// where the account directory comes from the OS rather than the environment.
const account = os.userInfo();
mock.module("node:os", () => ({
  ...os,
  platform: () => "darwin",
  userInfo: () => ({ ...account, homedir: dirname(gatePath) }),
}));
if (version) {
  const fs = { ...fsPromises };
  // Kill the command at the real directory rename, leaving the old tree aside.
  if (boundary === "between-renames") {
    const rename: typeof fs.rename = async (from, to) => {
      await fs.rename(from, to);
      if (
        String(to).startsWith(String(from) + ".old-") &&
        String(from).endsWith("/install")
      ) {
        process.kill(process.pid, "SIGKILL");
      }
    };
    mock.module("node:fs/promises", () => ({
      ...fs,
      rename,
      default: { ...fs, rename },
    }));
  }
  const { hostPidMetadataPath } = await import("../../../store/paths");
  const { readProcessStartIdentity } =
    await import("@traycer-clients/shared/host-lock/process-identity");
  const pidPath = hostPidMetadataPath("production");
  await writeFile(
    pidPath,
    JSON.stringify({
      pid: process.pid,
      hostId: "host-test",
      version,
      websocketUrl: "ws://127.0.0.1:58036/rpc",
      startedAt: "2026-01-01T00:00:00.000Z",
      processStartIdentity: readProcessStartIdentity(process.pid),
    }),
  );
  const activity = { ...(await import("../../../host/busy-check")) };
  const shutdown = {
    ...(await import("../../../service/platforms/desktop-agent-shutdown")),
  };
  mock.module("../../../host/busy-check", () => ({
    ...activity,
    assertHostNotBusy: async () => {},
  }));
  mock.module("../../../service/platforms/desktop-agent-shutdown", () => ({
    ...shutdown,
    requestStrictCooperativeShutdown: async (
      _environment: string,
      intent: string,
      addressed: (() => void) | null,
      beforeCommit: BeforeCooperativeCommit,
    ) => {
      if (intent !== "restart") throw new Error("expected restart");
      addressed?.();
      await beforeCommit();
      await fs.rm(pidPath);
      return { kind: "stopped" };
    },
  }));
}

const { buildHostApplyCommand } = await import("../../host-apply");

const ctx: CommandContext = {
  runtime: {
    json: false,
    quiet: false,
    noProgress: false,
    noBootstrap: false,
    nonInteractive: true,
    environment: "production",
    logger: {
      debug: () => undefined,
      info: (message, fields) => {
        if (
          boundary === "after-rename" &&
          message === "Host update could not record its outcome" &&
          fields.outcome === "applied"
        ) {
          process.kill(process.pid, "SIGKILL");
        }
      },
      warn: () => undefined,
      error: () => undefined,
    },
  },
  output: {
    progress: () => undefined,
    human: () => undefined,
    humanRequired: () => undefined,
    emitResult: () => undefined,
    emitError: () => undefined,
  },
  progress: (info) => {
    if (boundary === "before-rename" && info.stage === "swap") {
      process.kill(process.pid, "SIGKILL");
    }
  },
};

const result = await buildHostApplyCommand({
  force: false,
  noService: true,
  expectedStageFingerprint: "crash-stage-1.8.0",
  desktopStagedTarget: "1.8.0",
  acceptStoreFormatLoss: false,
  respectHold: true,
  attemptAdoption: null,
  lifecycleOrigin: "desktop",
})(ctx);

// Reaching this write would mean the command escaped the intended crash point.
await writeFile(resultPath, JSON.stringify(result));
