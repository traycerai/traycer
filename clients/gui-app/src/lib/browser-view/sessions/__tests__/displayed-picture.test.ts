import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BROWSER_TOUCH_PICTURE_LIMIT } from "@traycer/protocol/host/browser/contracts";
import { TouchPictures } from "../displayed-picture";

type BlobRequest = {
  readonly canvas: HTMLCanvasElement;
  readonly callback: BlobCallback;
  readonly quality: number | undefined;
};

const requests: BlobRequest[] = [];
const drawSources: CanvasImageSource[] = [];
let getContextDescriptor: PropertyDescriptor | undefined;
let toBlobDescriptor: PropertyDescriptor | undefined;

function installCanvas(): void {
  getContextDescriptor = Object.getOwnPropertyDescriptor(
    HTMLCanvasElement.prototype,
    "getContext",
  );
  toBlobDescriptor = Object.getOwnPropertyDescriptor(
    HTMLCanvasElement.prototype,
    "toBlob",
  );
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value(this: HTMLCanvasElement) {
      return {
        canvas: this,
        imageSmoothingQuality: "low",
        fillRect: () => undefined,
        drawImage: (source: CanvasImageSource) => drawSources.push(source),
        getImageData: () => ({
          data: new Uint8ClampedArray(50 * 86 * 4),
        }),
        putImageData: () => undefined,
      };
    },
  });
  Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
    configurable: true,
    value(
      this: HTMLCanvasElement,
      callback: BlobCallback,
      _type: string | undefined,
      quality: number | undefined,
    ) {
      requests.push({ canvas: this, callback, quality });
    },
  });
}

function restoreCanvas(): void {
  if (getContextDescriptor) {
    Object.defineProperty(
      HTMLCanvasElement.prototype,
      "getContext",
      getContextDescriptor,
    );
  } else {
    Reflect.deleteProperty(HTMLCanvasElement.prototype, "getContext");
  }
  if (toBlobDescriptor) {
    Object.defineProperty(
      HTMLCanvasElement.prototype,
      "toBlob",
      toBlobDescriptor,
    );
  } else {
    Reflect.deleteProperty(HTMLCanvasElement.prototype, "toBlob");
  }
  getContextDescriptor = undefined;
  toBlobDescriptor = undefined;
}

function videoSource(): HTMLVideoElement {
  const video = document.createElement("video");
  Object.defineProperties(video, {
    videoWidth: { configurable: true, value: 720 },
    videoHeight: { configurable: true, value: 1280 },
  });
  return video;
}

function complete(requestIndex: number, blob: Blob): void {
  requests[requestIndex].callback(blob);
}

function jpeg(size: number): Blob {
  return new Blob([new Uint8Array(size)], { type: "image/jpeg" });
}

function completeTwoPictures(): void {
  complete(0, jpeg(100));
  complete(1, jpeg(100));
  complete(2, jpeg(100));
  complete(3, jpeg(100));
}

describe("TouchPictures frozen admission", () => {
  beforeEach(() => {
    requests.length = 0;
    drawSources.length = 0;
    vi.stubGlobal(
      "ImageData",
      class {
        readonly data: Uint8ClampedArray;
        readonly width: number;
        readonly height: number;

        constructor(data: Uint8ClampedArray, width: number, height: number) {
          this.data = data;
          this.width = width;
          this.height = height;
        }
      },
    );
    installCanvas();
  });

  afterEach(() => {
    restoreCanvas();
    vi.restoreAllMocks();
  });

  it("holds two encodes through a delayed grant and admits the frozen start", async () => {
    const pictures = new TouchPictures();
    const source = videoSource();
    let finishSent: (() => void) | undefined;
    const sent = new Promise<void>((resolve) => {
      finishSent = resolve;
    });
    const published: Array<{ armEpoch: number; startSeq: number }> = [];
    const first = pictures.freeze(source, 0.5, 240, (token) => {
      published.push(token);
      if (published.length === 2) finishSent?.();
      return true;
    });
    const second = pictures.freeze(source, 0.6, 240, (token) => {
      published.push(token);
      if (published.length === 2) finishSent?.();
      return true;
    });
    const third = pictures.freeze(source, 0.7, 240, () => true);

    if (first === null) throw new Error("the first frozen start needs a slot");
    if (second === null)
      throw new Error("the second frozen start needs a slot");
    expect(third).toBeNull();
    expect(requests).toHaveLength(4);

    first.admit(2, 11);
    second.admit(2, 12);
    completeTwoPictures();

    await sent;
    expect(published).toEqual([
      { armEpoch: 2, startSeq: 11 },
      { armEpoch: 2, startSeq: 12 },
    ]);
    expect(drawSources.filter((drawn) => drawn === source)).toHaveLength(4);
  });

  it("cancels encoding before reading either blob", async () => {
    const pictures = new TouchPictures();
    const frozen = pictures.freeze(videoSource(), 0.5, 240, () => true);
    if (!frozen) throw new Error("expected a frozen start");
    const arrayBuffer = vi.spyOn(Blob.prototype, "arrayBuffer");
    frozen.cancel();
    complete(0, jpeg(100));
    complete(1, jpeg(100));

    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(arrayBuffer).not.toHaveBeenCalled();
  });

  it("clears an encoded picture while arrayBuffer is pending and wipes it without publishing", async () => {
    const pictures = new TouchPictures();
    const source = videoSource();
    const publish = vi.fn(() => true);
    const frozen = pictures.freeze(source, 0.5, 240, publish);
    if (!frozen) throw new Error("expected a frozen start");
    const backing = new Uint8Array([31, 47]).buffer;
    const arrayBuffer = vi
      .spyOn(Blob.prototype, "arrayBuffer")
      .mockResolvedValue(backing);
    complete(0, jpeg(100));
    complete(1, jpeg(100));

    await vi.waitFor(() => expect(arrayBuffer).toHaveBeenCalledTimes(1));
    frozen.cancel();
    expect([...new Uint8Array(backing)]).toEqual([0, 0]);
    frozen.admit(3, 13);
    expect(publish).not.toHaveBeenCalled();
  });

  it("rejects a dense picture above the 40,000-byte cap without another encode", async () => {
    const pictures = new TouchPictures();
    const source = videoSource();
    const publish = vi.fn(() => true);
    const frozen = pictures.freeze(source, 0.5, 240, publish);
    if (!frozen) throw new Error("expected a frozen start");
    expect(requests.map((request) => request.quality)).toEqual([0.6, 0.6]);

    const arrayBuffer = vi.spyOn(Blob.prototype, "arrayBuffer");
    complete(0, jpeg(BROWSER_TOUCH_PICTURE_LIMIT - 2_000));
    complete(1, jpeg(4_000));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(requests).toHaveLength(2);
    expect(drawSources.filter((drawn) => drawn === source)).toHaveLength(2);
    frozen.admit(2, 21);
    expect(publish).not.toHaveBeenCalled();
  });
});
