// Every checked-in test that sets a home or writes through the data root uses
// this helper to verify the home redirect. The source scan covers direct and
// bracket-literal assignments to process.env and literal uses of stubEnv and
// Object.assign, excluding dynamic keys, aliases and deliberate bypasses.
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
