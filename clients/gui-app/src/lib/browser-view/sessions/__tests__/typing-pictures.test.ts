import { afterEach, describe, expect, it, vi } from "vitest";
import { TypingPictures } from "../displayed-picture";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function videoFixture() {
  vi.useFakeTimers();
  const video = document.createElement("video");
  const callbacks = new Map<number, () => void>();
  let ticket = 0;
  Object.defineProperties(video, {
    videoWidth: { value: 400 },
    videoHeight: { value: 688 },
    readyState: { value: 2, configurable: true },
    requestVideoFrameCallback: {
      value: (callback: () => void) => {
        callbacks.set(++ticket, callback);
        return ticket;
      },
    },
    cancelVideoFrameCallback: { value: (id: number) => callbacks.delete(id) },
  });

  // Keep the backing stores so an abandoned sample can be checked after replacement.
  let pixel = [255, 0, 0, 255];
  const samples: Uint8ClampedArray[] = [];
  const canvas = document.createElement("canvas");
  let encodedShade = 0;
  const context: Partial<CanvasRenderingContext2D> = {
    canvas,
    drawImage: vi.fn(),
    getImageData: (_x, _y, width, height) => {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let i = 0; i < data.length; i += 4) data.set(pixel, i);
      samples.push(data);
      return { data, width, height, colorSpace: "srgb" };
    },
    putImageData: (image: ImageData) => {
      encodedShade = image.data[0];
    },
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as CanvasRenderingContext2D,
  );
  vi.stubGlobal(
    "ImageData",
    class {
      constructor(readonly data: Uint8ClampedArray) {}
    },
  );
  const encodes: Array<() => void> = [];
  vi.spyOn(canvas, "toBlob").mockImplementation((done, type) => {
    const bytes = Uint8Array.of(encodedShade);
    const blob = new Blob([bytes], { type });
    Object.defineProperty(blob, "arrayBuffer", {
      value: () => Promise.resolve(bytes.buffer),
    });
    encodes.push(() => done(blob));
  });
  const pictures = new TypingPictures();
  return {
    video,
    pictures,
    samples,
    freeze: () => pictures.freeze(video, 3, 8),
    present(next: number[]) {
      pixel = next;
      const due = [...callbacks.values()];
      callbacks.clear();
      for (const callback of due) callback();
    },
    finishEncoding() {
      const complete = encodes.shift();
      if (!complete) throw new Error("expected a pending encode");
      complete();
    },
  };
}

describe("typing pictures", () => {
  it("reuses a segment until a newly presented frame changes the pixels", async () => {
    const f = videoFixture();
    expect(f.freeze()).toBe(1);
    expect(f.freeze()).toBe(1);
    expect(f.samples).toHaveLength(1);
    f.present([255, 0, 0, 255]);
    expect(f.freeze()).toBe(1);
    // Both colours round to the same luminance, but identify different pictures.
    f.present([0, 76, 0, 255]);
    expect(f.freeze()).toBe(2);
    expect(f.samples[0].every((byte) => byte === 0)).toBe(true);
    await expect(f.pictures.answer(3, 8, 1)).resolves.toBeNull();
    const answer = f.pictures.answer(3, 8, 2);
    f.finishEncoding();
    await expect(answer).resolves.toEqual(Uint8Array.of(0));
    f.pictures.clear();
  });

  it("does not give the frozen frame to another arm, negotiation or segment", async () => {
    const f = videoFixture();
    expect(f.freeze()).toBe(1);
    await expect(f.pictures.answer(4, 8, 1)).resolves.toBeNull();
    await expect(f.pictures.answer(3, 9, 1)).resolves.toBeNull();
    await expect(f.pictures.answer(3, 8, 2)).resolves.toBeNull();
    f.present([0, 76, 0, 255]);
    const answer = f.pictures.answer(3, 8, 1);
    f.finishEncoding();
    await expect(answer).resolves.toEqual(Uint8Array.of(255));
    f.pictures.clear();
  });

  it("starts a new segment after a pause even on a static frame", async () => {
    const f = videoFixture();
    expect(f.freeze()).toBe(1);
    vi.advanceTimersByTime(399);
    expect(f.freeze()).toBe(1);
    vi.advanceTimersByTime(400);
    expect(f.freeze()).toBe(2);
    await expect(f.pictures.answer(3, 8, 1)).resolves.toBeNull();
    f.pictures.clear();
  });

  it.each(["clear", "replace"])(
    "discards an in-flight encode on %s",
    async (operation) => {
      const f = videoFixture();
      expect(f.freeze()).toBe(1);
      const answer = f.pictures.answer(3, 8, 1);
      if (operation === "clear") f.pictures.clear();
      else {
        f.present([0, 76, 0, 255]);
        expect(f.freeze()).toBe(2);
      }
      expect(f.samples[0].every((byte) => byte === 0)).toBe(true);
      f.finishEncoding();
      await expect(answer).resolves.toBeNull();
      await expect(f.pictures.answer(3, 8, 1)).resolves.toBeNull();
      f.pictures.clear();
    },
  );

  it("drops the answer if the element switches streams during encoding", async () => {
    const f = videoFixture();
    expect(f.freeze()).toBe(1);
    const answer = f.pictures.answer(3, 8, 1);
    Object.defineProperty(f.video, "srcObject", { value: new Blob() });
    f.finishEncoding();
    await expect(answer).resolves.toBeNull();
    expect(f.freeze()).toBe(2);
    f.pictures.clear();
  });

  it("erases an unanswered sample when its lifetime ends", async () => {
    const f = videoFixture();
    expect(f.freeze()).toBe(1);
    vi.advanceTimersByTime(1250);
    expect(f.samples[0].every((byte) => byte === 0)).toBe(true);
    await expect(f.pictures.answer(3, 8, 1)).resolves.toBeNull();
  });

  it("does not sample a video with no current image", () => {
    const f = videoFixture();
    Object.defineProperty(f.video, "readyState", { value: 1 });
    expect(f.freeze()).toBeNull();
    expect(f.samples).toHaveLength(0);
    f.pictures.clear();
  });
});
