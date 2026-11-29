import type { ProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import type { Environment } from "../runner/environment";
import { serviceLabelFor } from "../service/label";
import { linuxServiceIsStartable } from "../service/platforms/linux";
import { macosServiceIsStartable } from "../service/platforms/macos";
import {
  readWindowsServiceTaskOwnership,
  windowsTaskXmlEnabledState,
} from "../service/platforms/windows";
import { getPublishedProcessIdentityVerdict } from "../store/process-identity";
import { findForegroundHostRun } from "./foreground-host-run";
import { readHostPidMetadata } from "./pid-metadata";

export interface UpdateResumeOrigin {
  readonly pid: number;
  readonly startIdentity: ProcessStartIdentity;
}

/** Called under the executor lock before claiming an automatically resumed park. */
export async function canResumeParkFromOrigin(
  environment: Environment,
  origin: UpdateResumeOrigin,
): Promise<"eligible" | "origin-changed" | "service-unstartable"> {
  const host = await readHostPidMetadata(environment);
  if (
    host?.pid !== origin.pid ||
    host.processStartIdentity !== origin.startIdentity
  ) {
    return "origin-changed";
  }
  const foreground = await findForegroundHostRun(environment);
  const canStart =
    foreground?.hostPid === origin.pid ||
    (await hasStartableRegistration(environment).catch(() => false));
  const verdict = await getPublishedProcessIdentityVerdict(
    origin.pid,
    origin.startIdentity,
  );
  if (verdict !== "current") return "origin-changed";
  // A service probe can outlive the slot publication even while its old
  // process still exists. The published origin must still own the slot.
  const current = await readHostPidMetadata(environment);
  if (
    current?.pid !== origin.pid ||
    current.processStartIdentity !== origin.startIdentity
  ) {
    return "origin-changed";
  }
  return canStart ? "eligible" : "service-unstartable";
}

async function hasStartableRegistration(
  environment: Environment,
): Promise<boolean> {
  const label = serviceLabelFor(environment);
  switch (process.platform) {
    case "darwin":
      return macosServiceIsStartable(label);
    case "linux":
      return linuxServiceIsStartable(label);
    case "win32": {
      const ownership = await readWindowsServiceTaskOwnership(label);
      return (
        ownership.kind === "caller" &&
        windowsTaskXmlEnabledState(ownership.xml).kind === "enabled"
      );
    }
    default:
      return false;
  }
}
