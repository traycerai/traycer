import { describe, expect, it, vi } from "vitest";
import type { OpenEpicStoreHandle } from "../../../store";
import {
  isUncoveredBodyCarry,
  type BodyCarryCapture,
} from "../body-carry-coverage";
import { captureBodyProgress } from "../capture-body-progress";
import type {
  CapturedBodyCarryManifest,
  RendererBodyCutRef,
} from "../renderer-body-cut";

const artifactId = "artifact";
const target = {
  attachment: "destination-attachment",
  docGuid: "destination-doc",
  hold: "destination-hold",
};

function capturedItem(id: string): BodyCarryCapture {
  return {
    artifactId,
    cutId: id,
    source: {
      sourceDocGuid: id,
      includedLocalSequence: 1,
      baseUpdate: new Uint8Array([0, 0]),
      localUpdate: new Uint8Array([1, 0]),
    },
  };
}

function origin(binding: string, manifest: CapturedBodyCarryManifest) {
  const pinBodyCarry = vi.fn<NonNullable<OpenEpicStoreHandle["pinBodyCarry"]>>(
    () => ({
      binding,
      manifest: Promise.resolve(manifest),
      isBindingCurrent: () => true,
      isCurrent: () => true,
    }),
  );
  return {
    handle: { pinBodyCarry },
    pinBodyCarry,
  };
}

describe("captureBodyProgress", () => {
  it("captures the worker-only origin with the renderer-owned origin and tracks their exact coverage", async () => {
    const cut: RendererBodyCutRef = {
      artifactId,
      binding: "renderer-binding",
      cutId: "renderer-cut",
      attachment: "renderer-attachment",
      sequence: 1,
      capture: () => null,
      isOwed: () => true,
      state: () => "recoverable",
      workerAttachment: () => null,
      retire: vi.fn(),
    };
    const workerOnly = capturedItem("worker-only");
    const rendererItem = {
      ...capturedItem("renderer-cut"),
      rendererCuts: [cut],
    };
    const worker = origin("worker-binding", {
      bodies: [workerOnly],
      bodyComplete: true,
      complete: true,
    });
    const renderer = origin("renderer-binding", {
      bodies: [rendererItem],
      bodyComplete: true,
      complete: true,
    });
    const signal = new AbortController().signal;
    const onCovered = vi.fn();
    const input = {
      artifactId,
      binding: "destination-binding",
      target,
      cuts: [cut],
      signal,
      onCovered,
      getOrigin: () => renderer.handle,
      retainedSources: [worker.handle, renderer.handle],
      retireCoveredSource: vi.fn(),
    };

    const captured = await captureBodyProgress(input);
    expect(captured.kind).toBe("captured");
    if (captured.kind !== "captured")
      throw new Error("Expected scoped captures");
    expect(worker.pinBodyCarry).toHaveBeenCalledExactlyOnceWith(signal, {
      artifactId,
      cuts: undefined,
    });
    expect(renderer.pinBodyCarry).toHaveBeenCalledExactlyOnceWith(signal, {
      artifactId,
      cuts: [cut],
    });
    expect(captured.placements.map(({ source }) => source)).toEqual([
      workerOnly.source,
      rendererItem.source,
    ]);

    captured.placements[1].covered();
    captured.covered();
    expect(onCovered).toHaveBeenCalledExactlyOnceWith([cut]);
    expect(
      isUncoveredBodyCarry(worker.handle, "worker-binding", workerOnly),
    ).toBe(true);

    const remaining = await captureBodyProgress({ ...input, cuts: [] });
    expect(remaining.kind).toBe("captured");
    if (remaining.kind !== "captured")
      throw new Error("Expected worker custody");
    expect(remaining.placements.map(({ source }) => source)).toEqual([
      workerOnly.source,
    ]);
    remaining.placements[0].covered();
    remaining.covered();
    expect(
      isUncoveredBodyCarry(worker.handle, "worker-binding", workerOnly),
    ).toBe(false);
    expect(onCovered).toHaveBeenCalledTimes(1);
  });
});
