import { rm } from "node:fs/promises";
import { CURRENT_CLIENT_COMPATIBILITY_EPOCH } from "@traycer/protocol/framework/index";
import {
  desktopAppRecordPath,
  serializeDesktopAppRecord,
} from "@traycer-clients/shared/host-update";
import { describeLogError, log } from "../app/logger";
import { writeTextAtomically } from "./host-lifecycle-policy";

/**
 * Record this app beside the local host, so an update the host starts by
 * itself does not install a version that refuses it.
 *
 * Every launch, in every lifecycle mode: the launch after an app update is
 * what raises the number, and a host this app does not manage can still be
 * opened from it.
 */
export async function recordInstalledDesktopApp(
  hostHomeDir: string,
): Promise<void> {
  const path = desktopAppRecordPath(hostHomeDir);
  try {
    await writeTextAtomically(
      path,
      serializeDesktopAppRecord({
        compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
        // An AppImage runs from a mount that is gone once the app quits.
        executablePath: process.env.APPIMAGE ?? process.execPath,
      }),
    );
  } catch (error) {
    log.warn("[host] could not record this app beside the host", {
      error: describeLogError(error),
    });
    // The number of the app this one replaced would hold the host back.
    await rm(path, { force: true }).catch(() => undefined);
  }
}
