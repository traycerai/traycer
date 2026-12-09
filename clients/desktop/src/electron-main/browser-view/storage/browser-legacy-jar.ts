import { access, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { app } from "electron";
import { clearLegacyBrowserViewJar } from "../browser-session";

const LEGACY_JAR_RETIRED_MARKER_FILE_NAME = "browser-legacy-jar-retired";
const LEGACY_FORGET_LEDGER_FILE_NAME = "browser-forget-ledger.json";

interface LegacyBrowserJarRetirement {
  readonly markerPath: string;
  readonly legacyLedgerPath: string;
  readonly clearLegacyJar: () => Promise<void>;
}

/** {@link retireLegacyBrowserJarOnce} for this computer's own files. */
export function retireLegacyBrowserJar(): Promise<boolean> {
  const userData = app.getPath("userData");
  return retireLegacyBrowserJarOnce({
    markerPath: join(userData, LEGACY_JAR_RETIRED_MARKER_FILE_NAME),
    legacyLedgerPath: join(userData, LEGACY_FORGET_LEDGER_FILE_NAME),
    clearLegacyJar: clearLegacyBrowserViewJar,
  });
}

/**
 * Before each account had its own durable jar, every account on this
 * computer browsed on one jar, with one forget ledger. The first start with
 * per-account jars empties that jar and deletes that ledger, once, so no
 * account inherits another's sign-ins. True when this call retired them.
 *
 * The marker is written last: a clear that fails leaves none, and the next
 * start tries again.
 */
export async function retireLegacyBrowserJarOnce(
  retirement: LegacyBrowserJarRetirement,
): Promise<boolean> {
  if (await fileExists(retirement.markerPath)) return false;
  await retirement.clearLegacyJar();
  await rm(retirement.legacyLedgerPath, { force: true });
  await writeFile(retirement.markerPath, "");
  return true;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
