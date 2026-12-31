import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// A test's vi.unstubAllEnvs() must never put subsequent writes back in the
// caller's home. Keep these overrides independent of the test's stubs.
export function useHome(home: string): () => void {
  const previousHome = process.env.HOME;
  const previousProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  const restore = (): void => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousProfile;
  };
  if (homedir() !== home) {
    restore();
    throw new Error("The test home did not take effect");
  }
  return restore;
}

// Call from vi.hoisted so even module-level paths use this file's home
// when Vitest is started without the package setup.
export function usePrivateHome(): string {
  const home = mkdtempSync(join(tmpdir(), "traycer-home-"));
  const restore = useHome(home);
  afterAll(() => {
    restore();
    rmSync(home, { recursive: true, force: true });
  });
  return home;
}
