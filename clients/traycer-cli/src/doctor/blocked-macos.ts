import { config } from "../config";
import { serviceLabelFor, smAppServiceAgentLabelId } from "../service/label";
import {
  probeLabelDisabled,
  probeLabelLoaded,
  type ProcessRunner,
} from "../service/platforms/macos";
import { runCommand } from "../service/process-runner";

// Admission failed. Never run the doctor engine here: it can contact the
// host and take a lease. Only ask launchd about the current user's two jobs.
// Do not resolve a binary through PATH or return raw launchctl output.
const readLaunchd: ProcessRunner = async (command, args, options) => {
  if (
    command !== "launchctl" ||
    (args[0] !== "print" && args[0] !== "print-disabled")
  ) {
    throw new Error("Only launchd status queries are available.");
  }
  return runCommand("/bin/launchctl", args, options);
};

export async function readBlockedDoctorStatus(argv: readonly string[]) {
  const args = argv
    .slice(2)
    .filter(
      (arg) => arg !== "--json" && arg !== "--quiet" && arg !== "--no-progress",
    );
  if (
    process.platform !== "darwin" ||
    args.length !== 2 ||
    args[0] !== "host" ||
    args[1] !== "doctor"
  )
    return null;

  const label = serviceLabelFor(config.environment);
  const [desktopJob, fallbackJob, fallbackOverride] = await Promise.all([
    probeLabelLoaded(smAppServiceAgentLabelId(label), readLaunchd),
    probeLabelLoaded(label.id, readLaunchd),
    probeLabelDisabled(label.id, readLaunchd),
  ]);
  return {
    details: { launchd: { desktopJob, fallbackJob, fallbackOverride } },
    message: `Limited macOS checks only. Desktop job: ${desktopJob}. Fallback job: ${fallbackJob}. Fallback service: ${fallbackOverride}.`,
  };
}
