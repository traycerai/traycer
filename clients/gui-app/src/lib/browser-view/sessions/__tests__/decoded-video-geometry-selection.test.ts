import { describe, expect, it, vi } from "vitest";
import { fakeMediaStream } from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import { decodedVideoGeometry } from "@/lib/browser-view/sessions/decoded-video-geometry";

describe("decodedVideoGeometry on a change of selection", () => {
  it("waits for the named picture again, though it had been reached", () => {
    const media = fakeMediaStream("track");
    const video = document.createElement("video");
    Object.defineProperties(video, {
      srcObject: { value: media },
      videoWidth: { value: 800 },
      videoHeight: { value: 600 },
      requestVideoFrameCallback: { value: () => 1 },
    });
    const onUsable = vi.fn();
    const geometry = decodedVideoGeometry({
      video,
      media,
      plane: null,
      viewport: () => ({ width: 800, height: 600 }),
      pagePicture: () => ({ by: "named", rtpTimestamp: 2_000 }),
      drawn: () => true,
      onHeld: () => undefined,
      onUsable,
      onMismatch: () => undefined,
    });
    const present = (presentedFrames: number, rtpTimestamp: number): void => {
      const shownAt = performance.now() + presentedFrames;
      geometry.frame({
        width: 800,
        height: 600,
        presentedFrames,
        presentationTime: shownAt,
        expectedDisplayTime: shownAt,
        mediaTime: presentedFrames,
        rtpTimestamp,
      });
    };
    present(1, 2_000);
    expect(onUsable).toHaveBeenCalledTimes(1);

    geometry.changeSelection();
    present(2, 1_000);
    expect(onUsable).toHaveBeenCalledTimes(1);
    present(3, 2_000);

    expect(onUsable).toHaveBeenCalledTimes(2);
  });
});
