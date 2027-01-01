import "../../../sentry";
import * as Sentry from "@sentry/node";
import { installProcessFailureHandlers } from "../../../cli-entry";
import { config } from "../../../config";
import { createCliLogger } from "../../../logger";
import { spoolSentryEnvelopesTo } from "../../../sentry-transport";
import { runCommand } from "../../runner";

const [event, code, dir, mode] = process.argv.slice(2);
if (
  dir === undefined ||
  (event !== "uncaughtException" && event !== "unhandledRejection")
) {
  throw new Error("Missing fatal test arguments");
}
spoolSentryEnvelopesTo(dir);
installProcessFailureHandlers(createCliLogger(config.environment));

await runCommand(
  async () => {
    const failure = Object.assign(new Error("private-path-marker"), {
      code,
      errno: process.platform === "darwin" ? -69 : -122,
    });
    await new Promise<void>((resolve) => {
      process.once(event, () => resolve());
      if (event === "uncaughtException") {
        setImmediate(() => {
          throw failure;
        });
      } else {
        void Promise.reject(failure);
      }
    });
    await Sentry.flush(5_000);
    return { data: { completed: true }, human: null, exitCode: 0 };
  },
  { json: mode === "json", quiet: null, noProgress: null, noBootstrap: null },
);
