import { access, writeFile } from "node:fs/promises";
import type { CommandContext } from "../../../runner/runner";

const [boundary, gatePath, resultPath, platformMode] = process.argv.slice(2);
if (
  (boundary !== "before-rename" && boundary !== "after-rename") ||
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
