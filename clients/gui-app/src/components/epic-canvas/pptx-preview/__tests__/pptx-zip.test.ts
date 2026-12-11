/**
 * `openPptxArchive`'s safety contract (pptx-zip.ts): real ZIP packages built
 * with `zipSync` round-trip, anything that is not a ZIP is refused cleanly,
 * and every cap is enforced against the REAL inflated byte count - a forged
 * Central Directory size cannot smuggle a zip bomb past the preview.
 */
import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import {
  MAX_PPTX_ENTRIES,
  MAX_PPTX_FILE_BYTES,
  MAX_PPTX_MEDIA_PART_BYTES,
  MAX_PPTX_XML_PART_BYTES,
  normalizeArchivePath,
  openPptxArchive,
  resolveArchiveTarget,
} from "../pptx-zip";

const MIB = 1024 * 1024;
const CD_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;

const notCancelled = (): boolean => false;

/** Rewrites one field of `path`'s Central Directory record in place. */
function patchCentralDirectory(
  zip: Uint8Array,
  path: string,
  patch: (view: DataView, recordOffset: number) => void,
): void {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = zip.byteLength - 22;
  while (view.getUint32(eocd, true) !== EOCD_SIGNATURE) eocd -= 1;
  const entryCount = view.getUint16(eocd + 10, true);
  let cursor = view.getUint32(eocd + 16, true);
  for (let index = 0; index < entryCount; index++) {
    if (view.getUint32(cursor, true) !== CD_SIGNATURE) break;
    const nameLength = view.getUint16(cursor + 28, true);
    const name = new TextDecoder().decode(
      zip.subarray(cursor + 46, cursor + 46 + nameLength),
    );
    if (name === path) {
      patch(view, cursor);
      return;
    }
    cursor +=
      46 +
      nameLength +
      view.getUint16(cursor + 30, true) +
      view.getUint16(cursor + 32, true);
  }
  throw new Error(`central directory has no entry ${path}`);
}

function forgeUncompressedSize(zip: Uint8Array, path: string): void {
  patchCentralDirectory(zip, path, (view, offset) => {
    view.setUint32(offset + 24, 10, true);
  });
}

describe("openPptxArchive", () => {
  it("round-trips deflated and stored XML and binary entries", async () => {
    const binary = Uint8Array.from([0, 1, 2, 250, 251, 252]);
    const archive = openPptxArchive(
      zipSync({
        "ppt/presentation.xml": strToU8(
          "<p:presentation>héllo</p:presentation>",
        ),
        "ppt/stored.xml": [strToU8("<stored/>"), { level: 0 }],
        "ppt/media/image1.bin": binary,
      }),
    );

    expect(archive.has("ppt/presentation.xml")).toBe(true);
    expect(archive.has("ppt/missing.xml")).toBe(false);
    expect(await archive.readText("ppt/presentation.xml", notCancelled)).toBe(
      "<p:presentation>héllo</p:presentation>",
    );
    expect(await archive.readText("ppt/stored.xml", notCancelled)).toBe(
      "<stored/>",
    );
    expect(
      await archive.readMediaBytes("ppt/media/image1.bin", notCancelled),
    ).toEqual(binary);
    expect(await archive.readText("ppt/missing.xml", notCancelled)).toBeNull();
  });

  it("falls back to streaming the local headers when the Central Directory is unusable", async () => {
    const zip = zipSync({ "ppt/a.xml": strToU8("<a/>") });
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    // ZIP64's 0xffff entry-count sentinel makes the reader stop trusting the CD.
    view.setUint16(zip.byteLength - 22 + 10, 0xffff, true);

    const archive = openPptxArchive(zip);

    expect(await archive.readText("ppt/a.xml", notCancelled)).toBe("<a/>");
    expect(await archive.readText("ppt/b.xml", notCancelled)).toBeNull();
  });

  it.each([
    [
      "a legacy .ppt CFB container",
      [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0],
    ],
    [
      "arbitrary non-ZIP bytes",
      [0x68, 0x65, 0x6c, 0x6c, 0x6f, 0x20, 0x70, 0x70, 0x74, 0x78],
    ],
  ])("rejects %s", (_label, bytes) => {
    expect(() => openPptxArchive(Uint8Array.from(bytes))).toThrow(
      "Presentation is not a valid .pptx ZIP package",
    );
  });

  it.each([
    ["an empty file", 0],
    ["a file over the compressed size cap", MAX_PPTX_FILE_BYTES + 1],
  ])("rejects %s", (_label, size) => {
    expect(() => openPptxArchive(new Uint8Array(size))).toThrow(
      "Presentation file size is outside preview limits",
    );
  });

  it("rejects a package with more entries than the entry cap", () => {
    const files: Record<string, Uint8Array> = {};
    for (let index = 0; index <= MAX_PPTX_ENTRIES; index++) {
      files[`ppt/e${index}.xml`] = new Uint8Array(0);
    }

    expect(() => openPptxArchive(zipSync(files))).toThrow(
      "Presentation exceeds the maximum entry count",
    );
  });

  it("refuses to read an entry whose encryption flag is set", async () => {
    const zip = zipSync({ "ppt/secret.xml": strToU8("<secret/>") });
    patchCentralDirectory(zip, "ppt/secret.xml", (view, offset) => {
      view.setUint16(offset + 8, view.getUint16(offset + 8, true) | 0x01, true);
    });

    await expect(
      openPptxArchive(zip).readText("ppt/secret.xml", notCancelled),
    ).rejects.toThrow("Encrypted presentations cannot be previewed");
  });

  it("never exposes an entry whose name climbs out of the archive", async () => {
    const archive = openPptxArchive(
      zipSync({
        "../escape.xml": strToU8("<escape/>"),
        "ppt/../up.xml": strToU8("<up/>"),
        "ppt/ok.xml": strToU8("<ok/>"),
      }),
    );

    expect(archive.has("../escape.xml")).toBe(false);
    expect(archive.has("ppt/../up.xml")).toBe(false);
    expect(await archive.readText("../escape.xml", notCancelled)).toBeNull();
    expect(await archive.readText("ppt/ok.xml", notCancelled)).toBe("<ok/>");
  });

  describe("expansion caps", () => {
    it("rejects a part whose declared size is over the XML part cap without inflating it", async () => {
      const archive = openPptxArchive(
        zipSync({
          "ppt/big.xml": new Uint8Array(MAX_PPTX_XML_PART_BYTES + 1),
        }),
      );

      await expect(
        archive.readText("ppt/big.xml", notCancelled),
      ).rejects.toThrow("Presentation part exceeds the safe preview limit");
    });

    it("rejects a forged Central Directory size by counting the real inflated bytes", async () => {
      const zip = zipSync({
        "ppt/bomb.xml": new Uint8Array(MAX_PPTX_XML_PART_BYTES + 1),
      });
      forgeUncompressedSize(zip, "ppt/bomb.xml");

      await expect(
        openPptxArchive(zip).readText("ppt/bomb.xml", notCancelled),
      ).rejects.toThrow("Presentation expands beyond the safe preview limit");
    });

    it("applies the media part cap to real bytes, and still serves a part exactly at the cap", async () => {
      const atCap = zipSync({
        "ppt/media/ok.bin": new Uint8Array(MAX_PPTX_MEDIA_PART_BYTES),
      });
      const overCap = zipSync({
        "ppt/media/bomb.bin": new Uint8Array(MAX_PPTX_MEDIA_PART_BYTES + 1),
      });
      forgeUncompressedSize(overCap, "ppt/media/bomb.bin");

      const served = await openPptxArchive(atCap).readMediaBytes(
        "ppt/media/ok.bin",
        notCancelled,
      );
      expect(served?.byteLength).toBe(MAX_PPTX_MEDIA_PART_BYTES);
      await expect(
        openPptxArchive(overCap).readMediaBytes(
          "ppt/media/bomb.bin",
          notCancelled,
        ),
      ).rejects.toThrow("Presentation expands beyond the safe preview limit");
    });

    it("stops reading once the archive-wide expanded budget is spent, even for a forged size", async () => {
      // 3 x 16 MiB + 15 MiB = 63 MiB of the 64 MiB budget; the last part
      // claims 10 bytes but really inflates to 8 MiB.
      const zip = zipSync({
        "ppt/media/a.bin": new Uint8Array(16 * MIB),
        "ppt/media/b.bin": new Uint8Array(16 * MIB),
        "ppt/media/c.bin": new Uint8Array(16 * MIB),
        "ppt/media/d.bin": new Uint8Array(15 * MIB),
        "ppt/media/forged.bin": new Uint8Array(8 * MIB),
      });
      forgeUncompressedSize(zip, "ppt/media/forged.bin");
      const archive = openPptxArchive(zip);

      for (const name of ["a", "b", "c", "d"]) {
        const bytes = await archive.readMediaBytes(
          `ppt/media/${name}.bin`,
          notCancelled,
        );
        expect(bytes).not.toBeNull();
      }
      await expect(
        archive.readMediaBytes("ppt/media/forged.bin", notCancelled),
      ).rejects.toThrow("Presentation expands beyond the safe preview limit");
    });
  });
});

describe("archive paths", () => {
  it.each([
    ["ppt/slides/slide1.xml", "ppt/slides/slide1.xml"],
    ["ppt\\slides\\slide1.xml", "ppt/slides/slide1.xml"],
    ["./ppt//slides/slide1.xml", "ppt/slides/slide1.xml"],
    ["/ppt/slides/slide1.xml", "ppt/slides/slide1.xml"],
    ["../outside.xml", null],
    ["ppt/../../outside.xml", null],
    ["", null],
    ["/", null],
  ])("normalizes %j to %j", (raw, expected) => {
    expect(normalizeArchivePath(raw)).toBe(expected);
  });

  it.each([
    ["ppt/slides/slide1.xml", "../media/image1.png", "ppt/media/image1.png"],
    ["ppt/slides/slide1.xml", "slide2.xml", "ppt/slides/slide2.xml"],
    ["ppt/slides/slide1.xml", "/ppt/media/image1.png", "ppt/media/image1.png"],
    ["ppt/slides/slide1.xml", "../../../etc/passwd", null],
    ["ppt/slides/slide1.xml", "/../etc/passwd", null],
  ])("resolves %s + %s to %j", (base, target, expected) => {
    expect(resolveArchiveTarget(base, target)).toBe(expected);
  });
});
