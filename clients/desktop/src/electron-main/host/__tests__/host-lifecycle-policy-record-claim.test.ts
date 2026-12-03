import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  parseDesktopPresenceText,
  serializeDesktopPresence,
} from "@traycer/protocol/config/desktop-presence";
import type { RegularFileNoFollowRead } from "@traycer/protocol/config/host-update-attempt-fs";
import { readRecordProvingAbsence } from "@traycer/protocol/config/record-claim";
import { formatDarwinProcessStartIdentity } from "@traycer/protocol/host/lifecycle/process-start-identity";
import {
  __setAsyncProcessLivenessReaderForTest,
  __setAsyncProcessStartIdentityReaderForTest,
} from "../process-identity";

const renameWindow = vi.hoisted(() => ({
  target: null as string | null,
  replacement: "",
  intercepted: false,
  proof: null as RegularFileNoFollowRead | null,
  takenAtLink: null as string | null,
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
    link: async (existingPath: string, newPath: string) => {
      const taken = renameWindow.takenAtLink;
      if (newPath === renameWindow.target && taken !== null) {
        await actual.writeFile(newPath, taken);
      }
      return actual.link(existingPath, newPath);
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
  renameWindow.takenAtLink = null;
  __setAsyncProcessLivenessReaderForTest(null);
  __setAsyncProcessStartIdentityReaderForTest(null);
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

it("keeps a successor that may still run under its claim when a record takes the name at the put-back", async () => {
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
  const successorPid = process.pid + 1;
  __setAsyncProcessLivenessReaderForTest((pid) =>
    Promise.resolve(pid === successorPid ? "alive" : "dead"),
  );
  __setAsyncProcessStartIdentityReaderForTest((pid) =>
    Promise.resolve(pid === successorPid ? IDENTITY : null),
  );
  const successorText = serializeDesktopPresence({
    v: 1,
    pid: successorPid,
    processStartIdentity: IDENTITY,
    onExit: "stop",
    policyRev: 2,
    writtenAt: "2026-09-24T09:01:00.000Z",
  });
  const takenText = serializeDesktopPresence({
    v: 1,
    pid: process.pid + 2,
    processStartIdentity: IDENTITY,
    onExit: "keep",
    policyRev: 1,
    writtenAt: "2026-09-24T08:00:00.000Z",
  });
  renameWindow.target = store.presencePath;
  renameWindow.replacement = successorText;
  renameWindow.takenAtLink = takenText;

  await store.removeOwnPresence();

  expect(await readFile(store.presencePath, "utf8")).toBe(takenText);
  const claims = (await readdir(root)).filter((entry) =>
    entry.startsWith("desktop-presence.json."),
  );
  expect(claims).toHaveLength(1);
  expect(await readFile(join(root, claims[0] ?? ""), "utf8")).toBe(
    successorText,
  );
});
