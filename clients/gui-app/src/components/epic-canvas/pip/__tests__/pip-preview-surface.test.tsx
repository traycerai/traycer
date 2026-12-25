import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PipPreviewSurface } from "@/components/epic-canvas/pip/pip-preview-surface";
import type { PipPreview } from "@/lib/browser-view/pip/pip-frame-capture";
import { fakeMediaStream as fakeStream } from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";

const jpegPreview: PipPreview = {
  selectionId: "a",
  viewportEpoch: 1,
  src: "blob:pip-frame",
  frameSize: { width: 800, height: 600 },
  logicalViewport: null,
  cursor: null,
};

function previewImage(): HTMLImageElement | null {
  const image = screen.queryByAltText("Browser preview");
  return image instanceof HTMLImageElement ? image : null;
}

function previewVideo(): HTMLVideoElement {
  const video = screen.getByTestId("agent-browser-pip-video");
  if (!(video instanceof HTMLVideoElement)) {
    throw new Error("expected a video element");
  }
  return video;
}

function setVideoDimensions(
  video: HTMLVideoElement,
  width: number,
  height: number,
): void {
  Object.defineProperties(video, {
    videoWidth: { configurable: true, value: width },
    videoHeight: { configurable: true, value: height },
    readyState: {
      configurable: true,
      value: HTMLMediaElement.HAVE_CURRENT_DATA,
    },
  });
}

function advanceVideo(video: HTMLVideoElement): void {
  video.currentTime += 1;
  fireEvent.timeUpdate(video);
}

/** Holds the element's frame callbacks for the test to run. */
function queueFrameCallbacks(
  video: HTMLVideoElement,
): VideoFrameRequestCallback[] {
  const callbacks: VideoFrameRequestCallback[] = [];
  Object.defineProperties(video, {
    requestVideoFrameCallback: {
      configurable: true,
      value: (callback: VideoFrameRequestCallback) => callbacks.push(callback),
    },
    cancelVideoFrameCallback: { configurable: true, value: () => {} },
  });
  return callbacks;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("PipPreviewSurface", () => {
  it("paints the JPEG frame and mounts no video when no track exists", () => {
    render(<PipPreviewSurface preview={jpegPreview} stream={null} />);

    expect(previewImage()?.getAttribute("src")).toBe("blob:pip-frame");
    expect(previewImage()?.hidden).toBe(false);
    expect(screen.queryByTestId("agent-browser-pip-video")).toBeNull();
  });

  it("attaches the shared track and hides the JPEG once it decodes", () => {
    const stream = fakeStream("track-1");
    render(
      <PipPreviewSurface
        preview={{
          ...jpegPreview,
          logicalViewport: { width: 390, height: 844 },
        }}
        stream={stream}
      />,
    );

    const video = previewVideo();
    setVideoDimensions(video, 390, 844);
    expect(video.srcObject).toBe(stream);
    expect(video.dataset.viewportWidth).toBe("800");
    expect(video.dataset.viewportHeight).toBe("600");
    // Mounted to decode, but transparent until it has: the JPEG underneath
    // keeps painting, so there is no black-tile window.
    expect(video.className).toContain("opacity-0");
    expect(previewImage()?.hidden).toBe(false);

    fireEvent.loadedData(video);

    expect(video.className).not.toContain("opacity-0");
    expect(video.dataset.viewportWidth).toBe("390");
    expect(video.dataset.viewportHeight).toBe("844");
    expect(previewImage()?.hidden).toBe(true);
  });

  it("keeps the PiP JPEG cap for an incompatible shared stream and recovers on compatible decodes", () => {
    const preview: PipPreview = {
      ...jpegPreview,
      frameSize: { width: 270, height: 480 },
      logicalViewport: { width: 360, height: 640 },
    };
    render(
      <PipPreviewSurface preview={preview} stream={fakeStream("shared")} />,
    );

    const video = previewVideo();
    const image = previewImage();
    if (image === null) throw new Error("expected the PiP JPEG");

    setVideoDimensions(video, 428, 550);
    fireEvent.loadedData(video);
    expect(image.hidden).toBe(false);
    expect(video.className).toContain("opacity-0");
    expect(video.dataset.viewportWidth).toBe("270");
    expect(video.dataset.viewportHeight).toBe("480");
    expect(image.getAttribute("src")).toBe("blob:pip-frame");

    setVideoDimensions(video, 360, 640);
    advanceVideo(video);
    expect(video.className).not.toContain("opacity-0");
    expect(video.dataset.viewportWidth).toBe("360");
    expect(video.dataset.viewportHeight).toBe("640");
    expect(image.hidden).toBe(true);

    setVideoDimensions(video, 428, 550);
    fireEvent(video, new Event("resize"));
    expect(image.hidden).toBe(false);
    expect(video.className).toContain("opacity-0");
    expect(video.dataset.viewportWidth).toBe("270");
    expect(video.dataset.viewportHeight).toBe("480");

    setVideoDimensions(video, 360, 640);
    advanceVideo(video);
    expect(video.className).not.toContain("opacity-0");
    expect(video.dataset.viewportWidth).toBe("360");
    expect(video.dataset.viewportHeight).toBe("640");
    expect(image.hidden).toBe(true);
  });

  it("rechecks viewport rotation and a replacement stream on the passive PiP surface", () => {
    const portrait: PipPreview = {
      ...jpegPreview,
      frameSize: { width: 270, height: 480 },
      logicalViewport: { width: 360, height: 640 },
    };
    const firstStream = fakeStream("portrait");
    const view = render(
      <PipPreviewSurface preview={portrait} stream={firstStream} />,
    );
    const video = previewVideo();
    const image = previewImage();
    if (image === null) throw new Error("expected the PiP JPEG");
    setVideoDimensions(video, 360, 640);
    fireEvent.loadedData(video);
    expect(image.hidden).toBe(true);

    const landscape: PipPreview = {
      ...portrait,
      logicalViewport: { width: 640, height: 360 },
    };
    view.rerender(
      <PipPreviewSurface preview={landscape} stream={firstStream} />,
    );
    expect(image.hidden).toBe(false);
    expect(video.className).toContain("opacity-0");

    setVideoDimensions(video, 640, 360);
    advanceVideo(video);
    expect(video.className).not.toContain("opacity-0");
    expect(video.dataset.viewportWidth).toBe("640");
    expect(video.dataset.viewportHeight).toBe("360");
    expect(image.hidden).toBe(true);

    const replacement = fakeStream("replacement");
    view.rerender(
      <PipPreviewSurface preview={landscape} stream={replacement} />,
    );
    expect(video.srcObject).toBe(replacement);
    expect(image.hidden).toBe(false);
    setVideoDimensions(video, 640, 360);
    fireEvent.loadedData(video);
    expect(video.className).not.toContain("opacity-0");
    expect(image.hidden).toBe(true);
  });

  it.each(["selection", "epoch"] as const)(
    "retires stale video across a same-size %s change only",
    (change) => {
      const stream = fakeStream("shared");
      const preview = {
        ...jpegPreview,
        logicalViewport: { width: 360, height: 640 },
      };
      const view = render(
        <PipPreviewSurface preview={preview} stream={stream} />,
      );
      const video = previewVideo();
      setVideoDimensions(video, 720, 1280);
      fireEvent.loadedData(video);
      expect(previewImage()?.hidden).toBe(true);
      const next = {
        ...preview,
        src: "blob:latest",
        logicalViewport: { ...preview.logicalViewport },
      };
      view.rerender(<PipPreviewSurface preview={next} stream={stream} />);
      expect(previewImage()?.hidden).toBe(true);
      video.currentTime = 2;
      const changed =
        change === "epoch"
          ? { ...next, viewportEpoch: 2 }
          : { ...next, selectionId: "b" };
      view.rerender(<PipPreviewSurface preview={changed} stream={stream} />);
      fireEvent.loadedData(video);
      fireEvent(video, new Event("resize"));
      fireEvent.timeUpdate(video);
      expect(previewImage()?.hidden).toBe(false);
      expect(previewImage()?.getAttribute("src")).toBe("blob:latest");
      advanceVideo(video);
      expect(previewImage()?.hidden).toBe(true);
    },
  );

  it("waits for the displayed selection's viewport before using an idle decode", () => {
    const stream = fakeStream("shared");
    const view = render(
      <PipPreviewSurface
        preview={{ ...jpegPreview, viewportEpoch: null }}
        stream={stream}
      />,
    );
    const video = previewVideo();
    setVideoDimensions(video, 720, 1280);
    fireEvent.loadedData(video);
    expect(previewImage()?.hidden).toBe(false);
    view.rerender(
      <PipPreviewSurface
        preview={{
          ...jpegPreview,
          logicalViewport: { width: 360, height: 640 },
        }}
        stream={stream}
      />,
    );
    expect(previewImage()?.hidden).toBe(true);
  });

  it("ignores late callbacks from the previous attachment even with a reused stream ID", () => {
    vi.useFakeTimers();
    const preview = {
      ...jpegPreview,
      selectionId: "selected",
      viewportEpoch: 9,
      logicalViewport: { width: 360, height: 640 },
    };
    const view = render(
      <PipPreviewSurface preview={preview} stream={fakeStream("initial")} />,
    );
    const video = previewVideo();
    const callbacks = queueFrameCallbacks(video);
    setVideoDimensions(video, 720, 1280);
    const present = (
      index: number,
      width: number,
      height: number,
      presentationTime: number,
    ): void => {
      const callback = callbacks.at(index);
      if (callback === undefined) throw new Error("expected a frame callback");
      act(() =>
        callback(performance.now(), {
          width,
          height,
          presentationTime,
          expectedDisplayTime: presentationTime + 16,
          mediaTime: 1,
          presentedFrames: index + 1,
        }),
      );
    };
    view.rerender(
      <PipPreviewSurface preview={preview} stream={fakeStream("same")} />,
    );
    const current = fakeStream("same");
    view.rerender(<PipPreviewSurface preview={preview} stream={current} />);
    present(0, 720, 1280, performance.now());
    expect(video.srcObject).toBe(current);
    expect(previewImage()?.hidden).toBe(false);
    present(1, 428, 550, performance.now());
    fireEvent.loadedData(video);
    expect(previewImage()?.hidden).toBe(false);
    present(2, 720, 1280, performance.now());
    expect(previewImage()?.hidden).toBe(true);
    const earlier = performance.now();
    vi.advanceTimersByTime(16);
    view.rerender(
      <PipPreviewSurface
        preview={{ ...preview, viewportEpoch: 10 }}
        stream={current}
      />,
    );
    vi.advanceTimersByTime(16);
    present(3, 720, 1280, earlier);
    expect(previewImage()?.hidden).toBe(false);
    present(4, 720, 1280, performance.now());
    expect(previewImage()?.hidden).toBe(true);
  });

  it("goes by its own counters on timestamped pictures, with no mark to wait for", () => {
    vi.useFakeTimers();
    const preview = {
      ...jpegPreview,
      logicalViewport: { width: 360, height: 640 },
    };
    const view = render(
      <PipPreviewSurface preview={preview} stream={fakeStream("initial")} />,
    );
    const video = previewVideo();
    const callbacks = queueFrameCallbacks(video);
    setVideoDimensions(video, 720, 1280);
    const stream = fakeStream("shared");
    view.rerender(<PipPreviewSurface preview={preview} stream={stream} />);
    const present = (presentedFrames: number): void => {
      const callback = callbacks.at(-1);
      if (callback === undefined) throw new Error("expected a frame callback");
      vi.advanceTimersByTime(16);
      act(() =>
        callback(performance.now(), {
          width: 720,
          height: 1280,
          presentationTime: performance.now(),
          expectedDisplayTime: performance.now() + 16,
          mediaTime: 1,
          presentedFrames,
          rtpTimestamp: presentedFrames * 3_000,
        }),
      );
    };

    present(1);
    expect(previewImage()?.hidden).toBe(true);
    view.rerender(
      <PipPreviewSurface
        preview={{ ...preview, viewportEpoch: 2 }}
        stream={stream}
      />,
    );
    expect(previewImage()?.hidden).toBe(false);
    present(2);

    expect(previewImage()?.hidden).toBe(true);
  });

  it("requires a progressed shared frame when a pending landscape decode crosses selections", () => {
    const stream = fakeStream("shared");
    const selectionA: PipPreview = {
      ...jpegPreview,
      frameSize: { width: 360, height: 640 },
      logicalViewport: { width: 720, height: 1280 },
      selectionId: "selection-a",
      viewportEpoch: 7,
    };
    const view = render(
      <PipPreviewSurface preview={selectionA} stream={stream} />,
    );
    const video = previewVideo();
    const image = previewImage();
    if (image === null) throw new Error("expected the PiP JPEG");

    setVideoDimensions(video, 1280, 720);
    video.currentTime = 1;
    fireEvent.loadedData(video);
    expect(image.hidden).toBe(false);
    expect(video.style.opacity).toBe("0");

    const selectionB: PipPreview = {
      ...selectionA,
      logicalViewport: { width: 1280, height: 720 },
      selectionId: "selection-b",
      viewportEpoch: 8,
    };
    view.rerender(<PipPreviewSurface preview={selectionB} stream={stream} />);
    fireEvent(video, new Event("resize"));
    fireEvent.loadedData(video);
    fireEvent.timeUpdate(video);
    expect(image.hidden).toBe(false);
    expect(video.style.opacity).toBe("0");

    advanceVideo(video);
    expect(video.className).not.toContain("opacity-0");
    expect(image.hidden).toBe(true);
  });
  it("falls back to the JPEG when the track goes away", () => {
    const view = render(
      <PipPreviewSurface
        preview={jpegPreview}
        stream={fakeStream("track-2")}
      />,
    );
    fireEvent.loadedData(previewVideo());
    expect(previewImage()?.hidden).toBe(true);

    view.rerender(<PipPreviewSurface preview={jpegPreview} stream={null} />);

    expect(screen.queryByTestId("agent-browser-pip-video")).toBeNull();
    expect(previewImage()?.hidden).toBe(false);
  });

  it("draws the agent cursor over either plane", () => {
    const preview: PipPreview = {
      ...jpegPreview,
      cursor: {
        type: "move",
        normalizedX: 0.5,
        normalizedY: 0.5,
        label: "Agent",
        id: 1,
      },
    };
    render(<PipPreviewSurface preview={preview} stream={fakeStream("t")} />);

    expect(screen.getByTestId("browser-agent-cursor")).toBeTruthy();
  });

  it("shows the spinner only while neither plane has pixels", () => {
    const view = render(
      <PipPreviewSurface
        preview={{
          ...jpegPreview,
          src: null,
          frameSize: null,
          logicalViewport: null,
          cursor: null,
        }}
        stream={null}
      />,
    );
    expect(screen.getByTestId("agent-browser-pip-loading")).toBeTruthy();

    view.rerender(
      <PipPreviewSurface
        preview={{
          ...jpegPreview,
          src: null,
          frameSize: null,
          logicalViewport: null,
          cursor: null,
        }}
        stream={fakeStream("track-3")}
      />,
    );
    fireEvent.loadedData(previewVideo());

    expect(screen.queryByTestId("agent-browser-pip-loading")).toBeNull();
  });
});
