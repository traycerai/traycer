import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const homeRef = vi.hoisted(() => ({ path: "" }));

const entryMocks = vi.hoisted(() => ({
  admit: vi.fn(),
  isRunningFromSlot: vi.fn(),
  refresh: vi.fn(),
  refreshSupervised: vi.fn(),
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => homeRef.path };
});

vi.mock("../data-migration-admission", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../data-migration-admission")>();
  return { ...actual, admitCliInvocation: entryMocks.admit };
});

vi.mock("../store/well-known-cli", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../store/well-known-cli")>();
  return {
    ...actual,
    isRunningFromWellKnownSlot: entryMocks.isRunningFromSlot,
    refreshWellKnownSlotIfStale: entryMocks.refresh,
    refreshWellKnownSlotForSupervisedStart: entryMocks.refreshSupervised,
  };
});

describe("read-only descriptor capability CLI entry", () => {
  afterEach(() => {
    homeRef.path = "";
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("runs the real entrypoint and emits capability JSON without slot admission or refresh", async () => {
    const home = await mkdtemp(join(tmpdir(), "cli-capability-entry-"));
    homeRef.path = home;
    const originalArgv = process.argv;
    const output: string[] = [];
    const write = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        output.push(String(chunk));
        return true;
      });
    process.argv = [
      process.argv[0] ?? "node",
      "/tmp/traycer",
      "host",
      "descriptor-eligibility-capability",
      "--json",
    ];

    try {
      const slotPath = join(home, ".traycer", "cli", "dev", "bin", "traycer");
      await mkdir(dirname(slotPath), { recursive: true });
      const slotBytes = Buffer.from("preexisting-well-known-cli-slot\n");
      await writeFile(slotPath, slotBytes, { mode: 0o751 });
      const slotBefore = await stat(slotPath);
      entryMocks.admit.mockReset().mockResolvedValue({ kind: "admitted" });
      entryMocks.isRunningFromSlot.mockReset().mockResolvedValue(false);
      entryMocks.refresh.mockReset().mockResolvedValue(null);
      entryMocks.refreshSupervised.mockReset().mockResolvedValue(null);
      vi.resetModules();
      await import("../index");
      const { wellKnownCliBinaryPath } =
        await import("../store/well-known-cli");
      expect(wellKnownCliBinaryPath("dev")).toBe(slotPath);
      await vi.waitFor(() => {
        expect(output.join("")).toContain('"descriptorEligibilityVersion":1');
      });

      const events = output
        .join("")
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "result",
          data: { descriptorEligibilityVersion: 1 },
        }),
      );
      expect(entryMocks.admit).not.toHaveBeenCalled();
      expect(entryMocks.isRunningFromSlot).not.toHaveBeenCalled();
      expect(entryMocks.refresh).not.toHaveBeenCalled();
      expect(entryMocks.refreshSupervised).not.toHaveBeenCalled();
      const slotAfter = await stat(slotPath);
      expect(await readFile(slotPath)).toEqual(slotBytes);
      expect({
        size: slotAfter.size,
        mode: slotAfter.mode,
        mtimeMs: slotAfter.mtimeMs,
      }).toEqual({
        size: slotBefore.size,
        mode: slotBefore.mode,
        mtimeMs: slotBefore.mtimeMs,
      });
      await expect(
        readFile(join(home, ".traycer", "cli", "dev", "cli.log")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(
        stat(join(home, ".traycer-bootstrap")),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      process.argv = originalArgv;
      write.mockRestore();
      await rm(home, { recursive: true, force: true });
    }
  });
});
