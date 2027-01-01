// The scan reads tracked JS/TS (including JSX, TSX, CJS, MJS, CTS and MTS)
// matching *.test.*, *.spec.*, */__tests__/*, */test-fixtures/*, */test-support/*,
// */vitest*.ts, clients/traycer-cli/scripts/windows-restoration-proof/*,
// scripts/test-worker-environment.ts, scripts/test-poll-lasts-its-test.ts and
// scripts/test-home.ts, except clients/gui-app/browser-tests/a2a-review-desk-layout.spec.ts.
// It checks every homedir token and, in files with env or stubEnv, every HOME
// or USERPROFILE token. Only the helper and its shims, homedir properties in OS
// mock factories and individual uses with local reasons are allowed. Runtime-built
// keys and aliases are outside the scan.
import { syncBuiltinESMExports } from "node:module";
import { homedir } from "node:os";

function captureHome(): () => void {
  const previousHome = process.env.HOME;
  const previousProfile = process.env.USERPROFILE;
  return () => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousProfile;
  };
}

// The data root uses the named binding. A spy on the builtin object can
// change only its method, while a module mock can change only the import.
function verifyHome(home: string, restore: () => void): void {
  if (process.getBuiltinModule("os").homedir() !== home || homedir() !== home) {
    restore();
    throw new Error(
      "The test home did not take effect, refusing to run a suite that writes home-relative paths",
    );
  }
}

export function useHome(home: string): () => void {
  const restore = captureHome();
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  verifyHome(home, restore);
  return restore;
}

// Suites that switch homes more than once restore them with vi.unstubAllEnvs().
export function stubHome(
  home: string,
  vi: Pick<typeof import("vitest").vi, "stubEnv">,
): void {
  const restore = captureHome();
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  verifyHome(home, restore);
}

// Desktop dependencies use both require("os") and named ESM imports. Both
// must see the same redirect on runtimes that cache the startup home.
export function useDesktopHome(home: string): void {
  const os = process.getBuiltinModule("os");
  (os as { homedir: () => string }).homedir = () =>
    (process.platform === "win32"
      ? process.env.USERPROFILE
      : process.env.HOME) ?? home;
  syncBuiltinESMExports();
  useHome(home);
}
