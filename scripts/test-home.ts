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

// A worker thread can change its copy of process.env while the native
// homedir() still uses the parent's home. A suite's os mock cannot verify it.
function verifyHome(home: string, restore: () => void): void {
  if (process.getBuiltinModule("os").homedir() !== home) {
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
