import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { posixHostAncestry } from "../host-process-tree";
import * as pidMetadataModule from "../pid-metadata";

const reads = vi.hoisted(() => [] as number[]);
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
      reads.push(pid);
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

describe("posixHostAncestry", () => {
  let originalPlatform: PropertyDescriptor | undefined;
  let originalPid: PropertyDescriptor | undefined;

  beforeEach(() => {
    reads.length = 0;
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

    await expect(posixHostAncestry("production")).resolves.toBe("indirect");
  });

  it("distinguishes the host as the direct parent", async () => {
    processParents.set(300, 100);
    await expect(posixHostAncestry("production")).resolves.toBe("direct");
  });

  it("fails open for stale host metadata and unreadable or malformed parent records", async () => {
    processParents.set(300, 200);
    processParents.set(200, 100);
    vi.mocked(
      pidMetadataModule.publishedHostProcessGoneAsync,
    ).mockResolvedValue(true);
    await expect(posixHostAncestry("production")).resolves.toBeNull();

    vi.mocked(
      pidMetadataModule.publishedHostProcessGoneAsync,
    ).mockResolvedValue(false);
    processParents.set(300, new Error("permission denied"));
    await expect(posixHostAncestry("production")).resolves.toBeNull();
    processParents.set(300, "malformed stat");
    await expect(posixHostAncestry("production")).resolves.toBeNull();
  });

  it("stops before a host 65 parents up", async () => {
    for (let pid = 300; pid > 236; pid -= 1) processParents.set(pid, pid - 1);
    processParents.set(236, 100);
    await expect(posixHostAncestry("production")).resolves.toBeNull();
    expect(reads).toHaveLength(64);
  });

  it("stops at a cycle without reading the same process twice", async () => {
    processParents.set(300, 200);
    processParents.set(200, 300);
    await expect(posixHostAncestry("production")).resolves.toBeNull();
    expect(reads).toEqual([300, 200]);
  });

  it("never follows a parent link above pid 1", async () => {
    processParents.set(300, 1);
    processParents.set(1, 100);
    await expect(posixHostAncestry("production")).resolves.toBeNull();
  });
});
