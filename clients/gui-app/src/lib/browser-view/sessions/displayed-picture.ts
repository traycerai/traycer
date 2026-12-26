import { BROWSER_TOUCH_PICTURE_LIMIT } from "@traycer/protocol/host/browser/contracts";
import { browserTouchStrip } from "@traycer/protocol/host/browser/picture-comparison";

type VisiblePicture = HTMLVideoElement | HTMLImageElement;
type Sample = { readonly bytes: Uint8Array; readonly stripBytes: number };

function surface(
  width: number,
  height: number,
): CanvasRenderingContext2D | null {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (context) context.imageSmoothingQuality = "high";
  return context;
}

function encode(c: CanvasRenderingContext2D): Promise<Blob | null> {
  // toBlob takes its snapshot synchronously. Never retain the surface while
  // waiting for the encoder or a slow transport.
  try {
    return new Promise((resolve) =>
      c.canvas.toBlob(
        (blob) => resolve(blob?.type === "image/jpeg" ? blob : null),
        "image/jpeg",
        0.6,
      ),
    );
  } finally {
    c.canvas.width = 0;
  }
}

export function readMiniature(
  source: VisiblePicture | HTMLCanvasElement,
): Uint8Array | null {
  const d = readColourMiniature(source);
  if (!d) return null;
  for (let i = 0; i < d.length; i += 4) {
    const light = Math.round(
      0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2],
    );
    d[i] = light;
    d[i + 1] = light;
    d[i + 2] = light;
  }
  return d;
}

export function readColourMiniature(
  source: VisiblePicture | HTMLCanvasElement,
): Uint8Array | null {
  const mini = surface(50, 86);
  if (!mini) return null;
  try {
    mini.drawImage(source, 0, 0, 50, 86);
    const pixels = mini.getImageData(0, 0, 50, 86);
    const d = pixels.data;
    return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
  } catch {
    return null;
  } finally {
    mini.canvas.width = 0;
  }
}

export async function encodeMiniature(
  sample: Uint8Array,
): Promise<Blob | null> {
  if (sample.length !== 50 * 86 * 4) return null;
  const mini = surface(50, 86);
  if (!mini) return null;
  try {
    const image = new ImageData(new Uint8ClampedArray(sample), 50, 86);
    mini.putImageData(image, 0, 0);
    image.data.fill(0);
    return await encode(mini);
  } catch {
    mini.canvas.width = 0;
    return null;
  }
}

/** Both draws finish in the pointer event, even if the original start has
 * to wait for an arm grant. A later frame cannot answer for this one. */
async function freezeTouchPicture(
  source: VisiblePicture,
  y: number,
  displayHeight: number,
  cancelled: () => boolean,
): Promise<Sample | null> {
  const w = "videoWidth" in source ? source.videoWidth : source.naturalWidth;
  const h = "videoHeight" in source ? source.videoHeight : source.naturalHeight;
  if (!w || !h || !(displayHeight > 0) || displayHeight > 32768) return null;
  const crop = browserTouchStrip(y, displayHeight);
  const strip = surface(400, 200);
  if (!strip) return null;
  try {
    strip.fillRect(0, crop.rows, 400, 200 - crop.rows);
    strip.drawImage(
      source,
      0,
      crop.top * h,
      w,
      crop.height * h,
      0,
      0,
      400,
      crop.rows,
    );
    const overview = readMiniature(source);
    if (!overview) {
      strip.canvas.width = 0;
      return null;
    }
    const encoding = encodeMiniature(overview);
    overview.fill(0);
    const [picture, mini] = await Promise.all([encode(strip), encoding]);
    if (
      cancelled() ||
      !picture ||
      !mini ||
      picture.size + mini.size > BROWSER_TOUCH_PICTURE_LIMIT
    )
      return null;
    const bytes = new Uint8Array(await new Blob([picture, mini]).arrayBuffer());
    return { bytes, stripBytes: picture.size };
  } catch {
    strip.canvas.width = 0;
    return null;
  }
}

export type FrozenTouch = {
  readonly admit: (armEpoch: number, startSeq: number) => void;
  readonly cancel: () => void;
};
type Admission = { armEpoch: number; startSeq: number };

/** A slot covers both encoding and waiting for admission. Canvas encoders
 * cannot be cancelled, so even a retired job occupies its slot until it
 * hands back its result. */
export class TouchPictures {
  private readonly jobs = new Set<() => void>();

  clear(): void {
    for (const cancel of this.jobs) cancel();
  }

  freeze(
    source: VisiblePicture,
    y: number,
    displayHeight: number,
    publish: (token: Admission, picture: Sample) => boolean,
  ): FrozenTouch | null {
    if (this.jobs.size >= 2) return null;
    const at = performance.now();
    let token: Admission | null = null;
    let picture: Sample | null = null;
    let retired = false;
    let encoding = true;
    const cancel = () => {
      retired = true;
      clearTimeout(timer);
      picture?.bytes.fill(0);
      picture = null;
      if (!encoding) this.jobs.delete(cancel);
    };
    const timer = setTimeout(cancel, 600);
    this.jobs.add(cancel);
    const send = () => {
      if (!token || !picture || retired) return;
      try {
        if (performance.now() - at < 600 && publish(token, picture))
          picture = null;
      } finally {
        cancel();
      }
    };
    void freezeTouchPicture(source, y, displayHeight, () => retired)
      .then((sample) => {
        encoding = false;
        picture = sample;
        if (retired || !sample) cancel();
        else send();
      })
      .catch(() => {
        encoding = false;
        cancel();
      });
    return {
      cancel,
      admit: (armEpoch, startSeq) => {
        if (retired || token) return;
        token = { armEpoch, startSeq };
        send();
      },
    };
  }
}

function canSampleVideo(source: HTMLVideoElement): boolean {
  return (
    source.readyState >= 2 && source.videoWidth > 0 && source.videoHeight > 0
  );
}

type TypingSample = {
  readonly source: HTMLVideoElement;
  readonly media: HTMLVideoElement["srcObject"];
  readonly armEpoch: number;
  readonly negotiationId: number;
  readonly segment: number;
  readonly pixels: Uint8Array;
  last: number;
  dirty: boolean;
  callback: number | null;
};

function sameDisplayedPage(a: Uint8Array, b: Uint8Array): boolean {
  let difference = 0;
  for (let i = 0; i < a.length; i += 4) {
    for (let channel = i; channel < i + 3; channel++)
      difference += Math.abs(a[channel] - b[channel]);
  }
  return difference <= 2 * 50 * 86 * 3;
}

/** A request can only consume pixels frozen at the original key. A newer
 * segment displaces the old one even when its encoder is still running. */
export class TypingPictures {
  private sample: TypingSample | null = null;
  private serial = 0;
  private expiry: number | null = null;

  clear(): void {
    const held = this.sample;
    this.sample = null;
    if (this.expiry !== null) window.clearTimeout(this.expiry);
    this.expiry = null;
    if (!held) return;
    held.pixels.fill(0);
    if (held.callback !== null)
      held.source.cancelVideoFrameCallback(held.callback);
  }

  freeze(
    source: HTMLVideoElement,
    armEpoch: number,
    negotiationId: number,
  ): number | null {
    const now = performance.now();
    let held = this.sample;
    if (
      held &&
      (held.source !== source ||
        held.media !== source.srcObject ||
        held.armEpoch !== armEpoch ||
        held.negotiationId !== negotiationId ||
        now - held.last >= 400)
    ) {
      this.clear();
      held = null;
    }
    if (!canSampleVideo(source)) {
      this.clear();
      return null;
    }
    if (!held || held.dirty) {
      const pixels = readColourMiniature(source);
      if (!pixels) {
        this.clear();
        return null;
      }
      if (held && sameDisplayedPage(held.pixels, pixels)) pixels.fill(0);
      else {
        this.clear();
        held = {
          source,
          media: source.srcObject,
          armEpoch,
          negotiationId,
          segment: ++this.serial,
          pixels,
          last: now,
          dirty: true,
          callback: null,
        };
        this.sample = held;
      }
      if (typeof source.requestVideoFrameCallback === "function") {
        const watched = held;
        watched.dirty = false;
        watched.callback = source.requestVideoFrameCallback(() => {
          watched.callback = null;
          watched.dirty = true;
        });
      }
    }
    held.last = now;
    if (this.expiry !== null) window.clearTimeout(this.expiry);
    this.expiry = window.setTimeout(() => this.clear(), 1250);
    return held.segment;
  }

  async answer(
    armEpoch: number,
    negotiationId: number,
    segment: number,
  ): Promise<Uint8Array | null> {
    const held = this.sample;
    if (
      !held ||
      held.armEpoch !== armEpoch ||
      held.negotiationId !== negotiationId ||
      held.segment !== segment
    )
      return null;
    const image = await encodeMiniature(held.pixels);
    if (
      !image ||
      image.size > BROWSER_TOUCH_PICTURE_LIMIT ||
      this.sample !== held
    )
      return null;
    const bytes = new Uint8Array(await image.arrayBuffer());
    if (this.sample === held && held.media === held.source.srcObject)
      return bytes;
    bytes.fill(0);
    return null;
  }
}
