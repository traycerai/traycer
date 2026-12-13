import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { insideHostTree } from "../host-process-tree";
import * as pidMetadataModule from "../pid-metadata";
import { serviceLabelFor } from "../../service/label";
import {
  windowsHostIsAncestor,
  type WindowsProcessTableRow,
} from "../../service/platforms/windows";
import type { ProcessRunner } from "../../service/platforms/windows";

const processParents = vi.hoisted(
  () => new Map<number, number | Error | string>(),
);

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: vi.fn(async (path: string | URL) => {
      const match = /^\/proc\/(\d+)\/stat$/u.exec(String(path));
      const pid = match === null ? -1 : Number(match[1]);
      const parent = processParents.get(pid);
      if (parent instanceof Error) throw parent;
      if (parent === undefined) throw new Error("missing process stat");
      if (typeof parent === "string") return parent;
      return `${pid} (worker ) with close paren) S ${parent} 0 0 0`;
    }),
  };
});

vi.mock("../pid-metadata", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../pid-metadata")>();
  return {
    ...actual,
    readHostPidMetadata: vi.fn(),
    publishedHostProcessGoneAsync: vi.fn(),
  };
});

describe("insideHostTree", () => {
  let originalPlatform: PropertyDescriptor | undefined;
  let originalPid: PropertyDescriptor | undefined;

  beforeEach(() => {
    processParents.clear();
    originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
    originalPid = Object.getOwnPropertyDescriptor(process, "pid");
    Object.defineProperty(process, "platform", {
      ...originalPlatform,
      value: "linux",
    });
    Object.defineProperty(process, "pid", { ...originalPid, value: 300 });
    vi.mocked(pidMetadataModule.readHostPidMetadata).mockResolvedValue({
      pid: 100,
      processStartIdentity: null,
      hostId: "host",
      version: "1.0.0",
      startedAt: "2026-01-01T00:00:00.000Z",
      websocketUrl: "ws://localhost",
      processStartIdentityRead: "absent",
      layer0: null,
      layer0Slot: null,
    });
    vi.mocked(
      pidMetadataModule.publishedHostProcessGoneAsync,
    ).mockResolvedValue(false);
  });

  afterEach(() => {
    if (originalPlatform !== undefined)
      Object.defineProperty(process, "platform", originalPlatform);
    if (originalPid !== undefined)
      Object.defineProperty(process, "pid", originalPid);
    vi.restoreAllMocks();
  });

  it("finds the live host through Linux stat fields even when comm contains ')'", async () => {
    processParents.set(300, 200);
    processParents.set(200, 100);

    await expect(insideHostTree("production")).resolves.toBe(true);
  });

  it("fails open for stale host metadata and unreadable or malformed parent records", async () => {
    processParents.set(300, 200);
    processParents.set(200, 100);
    vi.mocked(
      pidMetadataModule.publishedHostProcessGoneAsync,
    ).mockResolvedValue(true);
    await expect(insideHostTree("production")).resolves.toBe(false);

    vi.mocked(
      pidMetadataModule.publishedHostProcessGoneAsync,
    ).mockResolvedValue(false);
    processParents.set(300, new Error("permission denied"));
    await expect(insideHostTree("production")).resolves.toBe(false);
    processParents.set(300, "malformed stat");
    await expect(insideHostTree("production")).resolves.toBe(false);
  });

  it("bounds the ancestry walk and stops at cycles and pid 1", async () => {
    for (let pid = 300; pid > 230; pid -= 1) processParents.set(pid, pid - 1);
    await expect(insideHostTree("production")).resolves.toBe(false);

    processParents.clear();
    processParents.set(300, 200);
    processParents.set(200, 300);
    await expect(insideHostTree("production")).resolves.toBe(false);

    processParents.clear();
    processParents.set(300, 1);
    await expect(insideHostTree("production")).resolves.toBe(false);
  });
});

describe("windowsHostIsAncestor", () => {
  let originalPlatform: PropertyDescriptor | undefined;
  let originalPid: PropertyDescriptor | undefined;

  beforeEach(() => {
    originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
    originalPid = Object.getOwnPropertyDescriptor(process, "pid");
    Object.defineProperty(process, "platform", {
      ...originalPlatform,
      value: "win32",
    });
    Object.defineProperty(process, "pid", { ...originalPid, value: 300 });
  });

  afterEach(() => {
    if (originalPlatform !== undefined)
      Object.defineProperty(process, "platform", originalPlatform);
    if (originalPid !== undefined)
      Object.defineProperty(process, "pid", originalPid);
    vi.restoreAllMocks();
  });

  it("uses the validated Windows ancestor set from a fake process scan", async () => {
    const rows: WindowsProcessTableRow[] = [
      {
        processId: 100,
        parentProcessId: 1,
        claimedParentProcessId: 1,
        created: 1,
        slot: true,
      },
      {
        processId: 200,
        parentProcessId: 100,
        claimedParentProcessId: 100,
        created: 2,
        slot: false,
      },
      {
        processId: 300,
        parentProcessId: 200,
        claimedParentProcessId: 200,
        created: 3,
        slot: false,
      },
    ];
    const run: ProcessRunner = async () => ({
      stdout: JSON.stringify(
        rows.map((row) => ({
          ProcessId: row.processId,
          ParentProcessId: row.parentProcessId,
          ClaimedParentProcessId: row.claimedParentProcessId,
          Created: row.created,
          CallerStartIdentity: null,
          Slot: row.slot,
        })),
      ),
      stderr: "",
      exitCode: 0,
    });

    await expect(
      windowsHostIsAncestor(serviceLabelFor("production"), 100, 64, run),
    ).resolves.toBe(true);
  });
});
