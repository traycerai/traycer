import { app } from "electron";
import { join } from "node:path";
import { config, DESKTOP_APP_NAME } from "../config";
import { resolveDesktopRuntimeIdentity } from "./dev-desktop-runtime";
import { RESOLUTION_TEST_USER_DATA_DIR_ENV } from "./windows/resolution-test-env";

/**
 * Electron keys both the single-instance lock and the entire userData
 * directory off the app name/userData path. This sets identity BEFORE the lock
 * is requested and before anything reads userData, so each build/run gets its
 * own lock + Electron runtime state. Production/staging/no-slot dev keep their
 * stamped app name; multi-run dev adds a slot suffix without changing
 * `config.environment`. The boot entry (`main-boot.ts`) runs this first.
 */
export function applyDesktopRuntimeIdentity(): void {
  const runtimeIdentity = resolveDesktopRuntimeIdentity(
    DESKTOP_APP_NAME,
    config.environment,
    process.env,
  );
  app.setName(runtimeIdentity.appName);
  if (runtimeIdentity.userDataDirName !== null) {
    app.setPath(
      "userData",
      join(app.getPath("appData"), runtimeIdentity.userDataDirName),
    );
  }
  const resolutionTestUserDataDir =
    process.env[RESOLUTION_TEST_USER_DATA_DIR_ENV] ?? null;
  if (
    resolutionTestUserDataDir !== null &&
    resolutionTestUserDataDir.length > 0
  ) {
    app.setPath("userData", resolutionTestUserDataDir);
  }
}
