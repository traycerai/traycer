import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  parseDesktopPresenceText,
  serializeDesktopPresence,
} from "@traycer/protocol/config/desktop-presence";
import type { RegularFileNoFollowRead } from "@traycer/protocol/config/host-update-attempt-fs";
import { ownPidStartFingerprintAsync } from "@traycer/protocol/config/credentials-lock";
import {
  readRecordProvingAbsence,
  recordClaimPath,
} from "@traycer/protocol/config/record-claim";
import { formatDarwinProcessStartIdentity } from "@traycer/protocol/host/lifecycle/process-start-identity";

const renameWindow = vi.hoisted(() => ({
  target: null as string | null,
  replacement: "",
  intercepted: false,
  proof: null as RegularFileNoFollowRead | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (source: string, destination: string) => {
      if (source === renameWindow.target && !renameWindow.intercepted) {
        renameWindow.intercepted = true;
        await actual.rm(source, { force: true });
        await actual.writeFile(source, renameWindow.replacement);
        await actual.rename(source, destination);
        renameWindow.proof = await readRecordProvingAbsence(source);
        return;
      }
      await actual.rename(source, destination);
    },
  };
});

const IDENTITY = formatDarwinProcessStartIdentity("Sun Jul 6 12:00:00 2026");
if (IDENTITY === null) throw new Error("test start identity was invalid");
let root: string;

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  renameWindow.target = null;
  renameWindow.replacement = "";
  renameWindow.intercepted = false;
  renameWindow.proof = null;
});

it("restores a successor claimed in the presence removal window", async () => {
  root = mkdtempSync(join(tmpdir(), "presence-claim-test-"));
  const { mkdir, readFile, writeFile, readdir } =
    await import("node:fs/promises");
  const { HostLifecyclePolicyStore } = await import("../host-lifecycle-policy");
  const store = new HostLifecyclePolicyStore({
    hostHomeDir: root,
    pidMetadataFile: join(root, "pid.json"),
    ownPid: process.pid,
    readOwnStartIdentity: () => Promise.resolve(IDENTITY),
    now: () => new Date("2026-09-24T10:00:00.000Z"),
  });
  await mkdir(root, { recursive: true });
  await writeFile(
    store.presencePath,
    serializeDesktopPresence({
      v: 1,
      pid: process.pid,
      processStartIdentity: IDENTITY,
      onExit: "keep",
      policyRev: 1,
      writtenAt: "2026-09-24T09:00:00.000Z",
    }),
  );
  const successor = {
    v: 1 as const,
    pid: process.pid + 1,
    processStartIdentity: IDENTITY,
    onExit: "stop" as const,
    policyRev: 2,
    writtenAt: "2026-09-24T09:01:00.000Z",
  };
  renameWindow.target = store.presencePath;
  renameWindow.replacement = serializeDesktopPresence(successor);

  await store.removeOwnPresence();

  expect(renameWindow.proof).toEqual({
    kind: "unreadable",
    cause: "record-claimed-aside",
  });
  const actual = await readFile(store.presencePath, "utf8");
  expect(parseDesktopPresenceText(actual)).toEqual(successor);
  expect(await readdir(root)).toEqual(["desktop-presence.json"]);
});

it("sweeps dead presence claims on write and preserves a claim held by this process", async () => {
  root = mkdtempSync(join(tmpdir(), "presence-sweep-test-"));
  const { access, mkdir, writeFile } = await import("node:fs/promises");
  const { HostLifecyclePolicyStore } = await import("../host-lifecycle-policy");
  const store = new HostLifecyclePolicyStore({
    hostHomeDir: root,
    pidMetadataFile: join(root, "pid.json"),
    ownPid: process.pid,
    readOwnStartIdentity: () => Promise.resolve(IDENTITY),
    now: () => new Date("2026-09-24T10:00:00.000Z"),
  });
  await mkdir(root, { recursive: true });
  const child = spawn(process.execPath, ["-e", "process.exit(0)"]);
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", () => resolve());
  });
  if (child.pid === undefined) throw new Error("child process had no pid");
  const stale = recordClaimPath(store.presencePath, "release", {
    pid: child.pid,
    fingerprint: null,
  });
  const held = recordClaimPath(store.presencePath, "owed", {
    pid: process.pid,
    fingerprint: await ownPidStartFingerprintAsync(),
  });
  await writeFile(stale, "stale");
  await writeFile(held, "held");

  expect(await store.writePresence("keep", 4)).toBe("written");

  await expect(access(stale)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(access(held)).resolves.toBeUndefined();
});
