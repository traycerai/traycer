import { useHome } from "./test-home";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// Call from vi.hoisted when imports resolve home-relative paths.
export function usePrivateHome(): string {
  const home = mkdtempSync(join(tmpdir(), "traycer-home-"));
  let restore: () => void;
  try {
    restore = useHome(home);
  } catch (error) {
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
  afterAll(() => {
    restore();
    rmSync(home, { recursive: true, force: true });
  });
  return home;
}
