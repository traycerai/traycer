import { access, readFile } from "node:fs/promises";
import {
  desktopAppRecordPath,
  parseDesktopAppRecord,
} from "@traycer-clients/shared/host-update";
import { CURRENT_CLIENT_COMPATIBILITY_EPOCH } from "@traycer/protocol/framework/index";
import { runByDesktop } from "../host/update-contender";
import type { Environment } from "../runner/environment";
import { hostHomeDir } from "../store/paths";

/**
 * The client generation of the Traycer app on this computer, or `null` when
 * there is none to protect: no app ever ran here, it was removed, or its
 * record cannot be read.
 *
 * A computer without the app (a server, a container) has to keep updating its
 * host, so every doubt answers `null`.
 */
export async function installedAppEpoch(
  environment: Environment,
): Promise<number | null> {
  // The app runs the CLI of its own release, so both carry the same number.
  if (runByDesktop()) return CURRENT_CLIENT_COMPATIBILITY_EPOCH;
  try {
    const record = parseDesktopAppRecord(
      await readFile(desktopAppRecordPath(hostHomeDir(environment)), "utf8"),
    );
    if (record === null) return null;
    await access(record.executablePath);
    return record.compatibilityEpoch;
  } catch {
    return null;
  }
}
