import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  describeDiskFull,
  hostPackageRoomBytes,
  requireDiskRoom,
} from "../disk-room";

const volume = vi.hoisted(() => ({ statfs: vi.fn() }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, statfs: volume.statfs };
});

function freeBytes(bytes: number): void {
  volume.statfs.mockResolvedValue({ bavail: bytes, bsize: 1 });
}

function errnoError(code: string): Error {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

beforeEach(() => {
  volume.statfs.mockReset();
});

describe("hostPackageRoomBytes", () => {
  it("is the rest of the download, the unpacked package and the spare room", () => {
    // 100 to download, 400 unpacked, a quarter of those 500 to spare.
    expect(hostPackageRoomBytes(100, 0)).toBe(625);
  });

  it("is lower by what is downloaded already", () => {
    expect(hostPackageRoomBytes(100, 40)).toBe(585);
    expect(hostPackageRoomBytes(100, 100)).toBe(525);
  });
});

describe("requireDiskRoom", () => {
  it.each([
    { missing: 1, megabytes: 10 },
    { missing: 310_000_001, megabytes: 320 },
    { missing: 320_000_000, megabytes: 320 },
    { missing: 320_000_001, megabytes: 330 },
  ])(
    "asks for $megabytes MB where $missing bytes are missing",
    async ({ missing, megabytes }) => {
      freeBytes(1_000);

      await expect(
        requireDiskRoom("/volume", 1_000 + missing),
      ).rejects.toMatchObject({
        code: "E_HOST_DISK_FULL",
        message: `Not enough disk space. Free up at least ${String(megabytes)} MB.`,
      });
    },
  );

  it("passes where exactly the needed room is free", async () => {
    freeBytes(1_000);

    await expect(requireDiskRoom("/volume", 1_000)).resolves.toBeUndefined();
  });

  it("refuses nothing where the free space cannot be read", async () => {
    volume.statfs.mockRejectedValue(errnoError("ENOSYS"));

    await expect(
      requireDiskRoom("/volume", 1_000_000_000),
    ).resolves.toBeUndefined();
  });
});

describe("describeDiskFull", () => {
  it.each(["ENOSPC", "EDQUOT"])("turns %s into the refusal", async (code) => {
    freeBytes(0);

    await expect(
      describeDiskFull(errnoError(code), "/volume", 320_000_000),
    ).resolves.toMatchObject({
      code: "E_HOST_DISK_FULL",
      message: "Not enough disk space. Free up at least 320 MB.",
    });
  });

  it.each([
    ["linux", -122, -69],
    ["darwin", -69, -122],
  ] as const)(
    "recognizes only the local quota errno on %s",
    async (platform, quota, other) => {
      const original = process.platform;
      Object.defineProperty(process, "platform", { value: platform });
      try {
        freeBytes(0);
        for (const error of [
          Object.assign(new Error("write"), { errno: quota }),
          errnoError(`Unknown system error ${String(quota)}`),
        ]) {
          await expect(
            describeDiskFull(error, "/volume", 1),
          ).resolves.toMatchObject({
            code: "E_HOST_DISK_FULL",
          });
        }
        const named = Object.assign(errnoError("EIO"), { errno: quota });
        await expect(describeDiskFull(named, "/volume", 1)).resolves.toBe(
          named,
        );
        const unrelated = Object.assign(
          errnoError(`Unknown system error ${String(other)}`),
          { errno: other },
        );
        await expect(describeDiskFull(unrelated, "/volume", 1)).resolves.toBe(
          unrelated,
        );
      } finally {
        Object.defineProperty(process, "platform", { value: original });
      }
    },
  );

  it("returns any other error as it is", async () => {
    const refused = errnoError("EACCES");

    await expect(describeDiskFull(refused, "/volume", 1)).resolves.toBe(
      refused,
    );
  });
});
