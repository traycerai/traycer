import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  readCliAuthMode,
  readCliAuthModeSync,
  writeManagedCliAuthMode,
} from "../managed-cli-auth";

it.each([
  { reader: "host", read: readCliAuthMode },
  { reader: "CLI", read: readCliAuthModeSync },
])("classifies the managed marker on the $reader path", async ({ read }) => {
  const root = await mkdtemp(join(tmpdir(), "cli-auth-marker-"));
  try {
    const hostDir = join(root, "host");
    expect(await read(hostDir)).toBe("interactive");
    await writeFile(hostDir, "");
    expect(await read(hostDir)).toBe("interactive");
    await rm(hostDir);
    await mkdir(hostDir);
    const marker = join(hostDir, "cli-auth-mode");
    expect(await read(hostDir)).toBe("interactive");
    await writeFile(marker, "managed");
    expect(await read(hostDir)).toBe("interactive");
    await writeFile(marker, "managed\n");
    expect(await read(hostDir)).toBe("managed");
    await rm(marker);
    await mkdir(marker);
    expect(await read(hostDir)).toBe("unreadable");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  { reader: "host", read: readCliAuthMode },
  { reader: "CLI", read: readCliAuthModeSync },
])(
  "writes the marker the $reader path reads as managed, replacing any earlier one and leaving no staged file",
  async ({ read }) => {
    const root = await mkdtemp(join(tmpdir(), "cli-auth-marker-write-"));
    try {
      await writeFile(join(root, "cli-auth-mode"), "interactive\n");
      expect(await read(root)).toBe("interactive");

      await writeManagedCliAuthMode(root);

      expect(await readFile(join(root, "cli-auth-mode"), "utf8")).toBe(
        "managed\n",
      );
      expect(await read(root)).toBe("managed");
      expect(await readdir(root)).toEqual(["cli-auth-mode"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("fails the write when the marker's place is a directory, so a caller can fail its boot", async () => {
  const root = await mkdtemp(join(tmpdir(), "cli-auth-marker-write-"));
  try {
    await mkdir(join(root, "cli-auth-mode"));

    await expect(writeManagedCliAuthMode(root)).rejects.toMatchObject({
      code: "EISDIR",
    });
    expect(await readCliAuthMode(root)).toBe("unreadable");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
