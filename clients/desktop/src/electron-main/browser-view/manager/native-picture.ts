import type { BrowserSessionsServerFrame } from "@traycer/protocol/host/browser/contracts";
import {
  browserTouchStrip,
  matchesMiniature,
  matchesTouchStrip,
} from "@traycer/protocol/host/browser/picture-comparison";
import type { NativeImage } from "electron";
import type { BrowserViewCapturedImage } from "../browser-view-port";

export type NativePictureCheck = Extract<
  BrowserSessionsServerFrame,
  { kind: "checkNativePicture" }
>;

// Only canvas JPEGs of the two negotiated sizes are decoded. Check the
// dimensions before giving an untrusted compressed image to the decoder.
function sized(bytes: Buffer, width: number, height: number): boolean {
  if (
    bytes.length < 12 ||
    bytes[0] !== 255 ||
    bytes[1] !== 216 ||
    bytes.at(-2) !== 255 ||
    bytes.at(-1) !== 217
  )
    return false;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset++] !== 255) return false;
    const marker = bytes[offset++];
    const size = bytes.readUInt16BE(offset);
    if (size < 2 || offset + size > bytes.length) return false;
    if (marker === 192 || marker === 194)
      return (
        size >= 8 &&
        bytes.readUInt16BE(offset + 3) === height &&
        bytes.readUInt16BE(offset + 5) === width
      );
    if (
      !(marker >= 224 && marker <= 239) &&
      marker !== 219 &&
      marker !== 196 &&
      marker !== 254
    )
      return false;
    offset += size;
  }
  return false;
}

function rgba(
  image: NativeImage,
  w: number,
  h: number,
  gray: boolean,
): Buffer | null {
  if (image.isEmpty()) return null;
  const bytes = image.toBitmap({ scaleFactor: 1 });
  if (bytes.length !== w * h * 4) return null;
  for (let i = 0; i < bytes.length; i += 4) {
    const b = bytes[i],
      g = bytes[i + 1],
      r = bytes[i + 2];
    if (gray) {
      bytes[i] =
        bytes[i + 1] =
        bytes[i + 2] =
          Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    } else {
      bytes[i] = r;
      bytes[i + 2] = b;
    }
  }
  return bytes;
}

export async function compareNativePicture(
  proof: NativePictureCheck["proof"],
  capture: () => Promise<BrowserViewCapturedImage>,
  signal: AbortSignal,
): Promise<boolean> {
  const bytes = Buffer.from(
    proof.kind === "touch" ? proof.bytes : proof.miniature,
    "base64",
  );
  if (bytes.length > 40000) return false;
  const split = proof.kind === "touch" ? proof.stripBytes : 0;
  const mini = bytes.subarray(split);
  const strip = bytes.subarray(0, split);
  if (
    !sized(mini, 50, 86) ||
    (proof.kind === "touch" && !sized(strip, 400, 200))
  )
    return false;
  const { nativeImage } = await import("electron");
  if (signal.aborted) return false;
  const ended = Promise.withResolvers<null>();
  const stop = () => ended.resolve(null);
  signal.addEventListener("abort", stop, { once: true });
  const image = await Promise.race([ended.promise, capture()]).finally(() =>
    signal.removeEventListener("abort", stop),
  );
  if (!image || signal.aborted || image.isEmpty() || !image.resize)
    return false;
  const current = rgba(
    image.resize({ width: 50, height: 86, quality: "best" }),
    50,
    86,
    proof.kind === "touch",
  );
  const sample = rgba(nativeImage.createFromBuffer(mini), 50, 86, false);
  if (!sample || !current) return false;
  if (proof.kind === "typing") {
    let delta = 0;
    for (let i = 0; i < current.length; i += 4) {
      for (let c = 0; c < 3; c++)
        delta += Math.abs(current[i + c] - sample[i + c]);
    }
    return delta <= 19 * 3 * 50 * 86;
  }
  if (!matchesMiniature(sample, current)) return false;
  const cut = browserTouchStrip(proof.y, proof.displayHeight);
  const { width, height } = image.getSize();
  const y = Math.round(height * cut.top);
  const band = image.crop({
    x: 0,
    y,
    width,
    height: Math.min(height - y, Math.round(height * cut.height)),
  });
  if (!band.resize) return false;
  const local = rgba(
    band.resize({ width: 400, height: cut.rows, quality: "best" }),
    400,
    cut.rows,
    false,
  );
  const seen = rgba(nativeImage.createFromBuffer(strip), 400, 200, false);
  if (!local || !seen) return false;
  if (cut.rows === 200) return matchesTouchStrip(seen, local);
  const padded = new Uint8Array(400 * 200 * 4);
  padded.set(local);
  seen.fill(0, local.length);
  return matchesTouchStrip(seen, padded);
}
