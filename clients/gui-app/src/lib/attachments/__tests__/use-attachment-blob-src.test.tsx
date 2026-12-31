import type { ReactNode } from "react";
import {
  act,
  cleanup,
  renderHook,
  type RenderHookResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  IMAGE_UNAVAILABLE_GRACE_MS,
  resetArtifactAttachmentHostSupport,
  resetEpicImageFetcherIdentity,
  useAttachmentBlobSrc,
  type AttachmentBlobSrcState,
} from "@/lib/attachments/use-attachment-blob-src";
import {
  ArtifactAttachmentScopeContext,
  type ArtifactAttachmentReadClient,
} from "@/lib/attachments/artifact-attachment-scope-context";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import { imageBlobCache } from "@/lib/attachments/image-blob-cache";
import { IMAGE_FETCH_RETRY_BASE_MS } from "@/lib/attachments/use-image-blob-url";
import { ARTIFACT_OBJECT_DOWNLOADING_POLL_LANE } from "@/lib/host-rpc-policy/host-method-policy-table";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  DOWNLOADING_ANSWER,
  FOUND_ANSWER,
  MISSING_ANSWER,
  scopeWith,
  wrapperFor,
} from "./artifact-attachment-fixtures";

const UNREACHABLE = new HostTransportFailureError({
  code: "RPC_ERROR",
  message: "The computer is offline.",
  requestId: "request-1",
  method: "epic.fetchArtifactAttachment",
  fatalDetails: null,
});

const mocks = vi.hoisted(() => ({
  hasOpenEpic: true,
  snapshotLoaded: false,
  // One object for the file: the image fetcher is memoized on its identity.
  lanesHandle: {
    epicId: "epic-1",
    store: {
      getState: () => ({
        installedArm: "lanes",
        snapshotLoaded: mocks.snapshotLoaded,
      }),
      subscribe: () => () => undefined,
    },
  },
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => (mocks.hasOpenEpic ? mocks.lanesHandle : null),
}));

afterEach(() => {
  mocks.hasOpenEpic = true;
  mocks.snapshotLoaded = false;
});

function renderArtifactImage(
  hash: string,
  requestWithSignal: ArtifactAttachmentReadClient["requestWithSignal"],
): RenderHookResult<AttachmentBlobSrcState, unknown> {
  return renderHook(() => useAttachmentBlobSrc(hash, "image/png", null), {
    wrapper: wrapperFor(scopeWith(requestWithSignal)),
  });
}

describe("useAttachmentBlobSrc - an image the host is still downloading", () => {
  const originalCreate = Object.getOwnPropertyDescriptor(
    URL,
    "createObjectURL",
  );
  const originalRevoke = Object.getOwnPropertyDescriptor(
    URL,
    "revokeObjectURL",
  );

  beforeEach(() => {
    vi.useFakeTimers();
    resetArtifactAttachmentHostSupport();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: () => "blob:artifact-image",
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: () => undefined,
    });
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    imageBlobCache.clear();
    resetEpicImageFetcherIdentity();
    vi.useRealTimers();
    if (originalCreate === undefined) {
      Reflect.deleteProperty(URL, "createObjectURL");
    } else {
      Object.defineProperty(URL, "createObjectURL", originalCreate);
    }
    if (originalRevoke === undefined) {
      Reflect.deleteProperty(URL, "revokeObjectURL");
    } else {
      Object.defineProperty(URL, "revokeObjectURL", originalRevoke);
    }
  });

  it("keeps progress for the same attachment scoped to the viewer who started the download", async () => {
    const firstViewerPoll = Promise.withResolvers<typeof MISSING_ANSWER>();
    const request = vi
      .fn<ArtifactAttachmentReadClient["requestWithSignal"]>()
      .mockResolvedValueOnce(DOWNLOADING_ANSWER)
      .mockReturnValueOnce(firstViewerPoll.promise)
      .mockResolvedValue(MISSING_ANSWER);
    function signIn(userId: string): void {
      useAuthStore
        .getState()
        .setSignedIn(
          { userId, userName: userId, email: `${userId}@example.test` },
          { userId, username: userId },
          [],
        );
    }

    signIn("first-viewer");
    const { result } = renderArtifactImage("b".repeat(64), request);
    try {
      await act(() =>
        vi.advanceTimersByTimeAsync(IMAGE_UNAVAILABLE_GRACE_MS + 1),
      );
      expect(request).toHaveBeenCalledTimes(2);
      expect(result.current).toEqual({ status: "loading", src: null });

      act(() => signIn("second-viewer"));
      await act(() =>
        vi.advanceTimersByTimeAsync(IMAGE_UNAVAILABLE_GRACE_MS + 1),
      );
      expect(request.mock.calls.length).toBeGreaterThan(2);
      expect(result.current).toEqual({ status: "unavailable", src: null });
    } finally {
      await act(async () => {
        firstViewerPoll.resolve(MISSING_ANSWER);
        await firstViewerPoll.promise;
      });
    }
  });

  it.each([
    { when: "within the grace window", firstAnswerMs: 700 },
    { when: "after the grace window", firstAnswerMs: 12_500 },
  ])(
    "stays loading past the grace window and shows the bytes when they land, one request at a time, first answered $when",
    async ({ firstAnswerMs }) => {
      // Longer than the first wait between requests, so a second polling loop for
      // the same image would overlap the first.
      const laterAnswerMs = 700;
      let answerMs = firstAnswerMs;
      const bytesLandAt = Date.now() + 20_000;
      let inFlight = 0;
      let mostInFlight = 0;
      const requestWithSignal: ArtifactAttachmentReadClient["requestWithSignal"] =
        async () => {
          inFlight += 1;
          mostInFlight = Math.max(mostInFlight, inFlight);
          const delayMs = answerMs;
          answerMs = laterAnswerMs;
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          inFlight -= 1;
          return Date.now() < bytesLandAt ? DOWNLOADING_ANSWER : FOUND_ANSWER;
        };
      const { result } = renderArtifactImage("a".repeat(64), requestWithSignal);

      await act(() =>
        vi.advanceTimersByTimeAsync(IMAGE_UNAVAILABLE_GRACE_MS + 1_000),
      );
      expect(result.current).toEqual({ status: "loading", src: null });

      await act(() => vi.advanceTimersByTimeAsync(12_000));
      expect(result.current).toEqual({
        status: "ready",
        src: "blob:artifact-image",
        mediaType: "image/png",
      });
      expect(mostInFlight).toBe(1);
    },
  );

  it.each<[string, () => Promise<never>]>([
    ["runs", () => new Promise(() => undefined)],
    ["can't reach the host", () => Promise.reject(UNREACHABLE)],
  ])("reads as loading for as long as the read %s", async (_name, answer) => {
    const { result } = renderArtifactImage("6".repeat(64), answer);
    await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
    expect(result.current).toEqual({ status: "loading", src: null });
  });

  it("shows the image by itself once the host can be reached again", async () => {
    const request = vi
      .fn<ArtifactAttachmentReadClient["requestWithSignal"]>()
      .mockRejectedValue(UNREACHABLE);
    const { result } = renderArtifactImage("7".repeat(64), request);
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    request.mockResolvedValue(FOUND_ANSWER);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(result.current.status).toBe("ready");
  });

  it("says that the computer is offline until that computer answers", async () => {
    const message =
      "The computer is offline. This image loads when it's back online.";
    const request = vi
      .fn<ArtifactAttachmentReadClient["requestWithSignal"]>()
      .mockRejectedValue(UNREACHABLE);
    const { result } = renderHook(
      () => useAttachmentBlobSrc("8".repeat(64), "image/png", null),
      {
        wrapper: wrapperFor({ ...scopeWith(request), imageWaitsFor: message }),
      },
    );
    expect(result.current).toEqual({
      status: "computer-offline",
      src: null,
      message,
    });
    request.mockResolvedValue(MISSING_ANSWER);
    await act(() =>
      vi.advanceTimersByTimeAsync(IMAGE_UNAVAILABLE_GRACE_MS + 1_000),
    );
    expect(result.current).toEqual({ status: "unavailable", src: null });
  });

  it("gives a later mount its grace window once the download is over", async () => {
    const hash = "b".repeat(64);
    const downloadsThenFinds = vi
      .fn<ArtifactAttachmentReadClient["requestWithSignal"]>()
      .mockResolvedValueOnce(DOWNLOADING_ANSWER)
      .mockResolvedValue(FOUND_ANSWER);
    const first = renderArtifactImage(hash, downloadsThenFinds);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(first.result.current.status).toBe("ready");
    first.unmount();
    imageBlobCache.clear();

    const missing = vi
      .fn<ArtifactAttachmentReadClient["requestWithSignal"]>()
      .mockResolvedValue(MISSING_ANSWER);
    const second = renderArtifactImage(hash, missing);
    await act(() =>
      vi.advanceTimersByTimeAsync(IMAGE_UNAVAILABLE_GRACE_MS - 1_000),
    );
    expect(second.result.current.status).toBe("loading");
    await act(() => vi.advanceTimersByTimeAsync(1_000));

    expect(second.result.current).toEqual({
      status: "unavailable",
      src: null,
    });
  });

  it.each([
    { when: "at once", firstAnswerMs: 0 },
    { when: "after the grace window", firstAnswerMs: 12_500 },
  ])(
    "gives a fresh grace window when the host stops downloading without the bytes, first answered $when",
    async ({ firstAnswerMs }) => {
      const downloadEndsAfterMs = 14_000;
      const missingAfterMs = 16_000;
      const downloadStartedAt = Date.now();
      let answerMs = firstAnswerMs;
      let saidMissing = false;
      let leftUnanswered = 0;
      const requestWithSignal: ArtifactAttachmentReadClient["requestWithSignal"] =
        async () => {
          const delayMs = answerMs;
          answerMs = 0;
          // A zero-length timer would still push the answer to a later tick.
          if (delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
          const elapsedMs = Date.now() - downloadStartedAt;
          if (elapsedMs < downloadEndsAfterMs) return DOWNLOADING_ANSWER;
          if (saidMissing) {
            leftUnanswered += 1;
            return new Promise(() => undefined);
          }
          saidMissing = true;
          await new Promise((resolve) =>
            setTimeout(resolve, missingAfterMs - elapsedMs),
          );
          return MISSING_ANSWER;
        };
      const { result } = renderArtifactImage("c".repeat(64), requestWithSignal);
      // Its own step: the first downloading answer has to render before the
      // clock moves on.
      await act(() => vi.advanceTimersByTimeAsync(firstAnswerMs + 1_000));
      await act(() =>
        vi.advanceTimersByTimeAsync(missingAfterMs - firstAnswerMs - 1_000),
      );

      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(result.current).toEqual({ status: "loading", src: null });
      // The retry is parked on the host, so only the grace window can end this.
      expect(leftUnanswered).toBe(1);

      await act(() =>
        vi.advanceTimersByTimeAsync(IMAGE_UNAVAILABLE_GRACE_MS - 1_001),
      );
      expect(result.current).toEqual({ status: "loading", src: null });
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(result.current).toEqual({ status: "unavailable", src: null });
      expect(leftUnanswered).toBe(1);
    },
  );

  it("recovers in place after four downloads end without the bytes", async () => {
    let asked = 0;
    const requestWithSignal = vi.fn<
      ArtifactAttachmentReadClient["requestWithSignal"]
    >(() => {
      asked += 1;
      if (asked === 9) return Promise.resolve(FOUND_ANSWER);
      // Odd requests start a download, even ones end it empty-handed.
      return Promise.resolve(
        asked % 2 === 1 ? DOWNLOADING_ANSWER : MISSING_ANSWER,
      );
    });
    const { result } = renderArtifactImage("d".repeat(64), requestWithSignal);

    const fifthAttemptMs =
      4 * ARTIFACT_OBJECT_DOWNLOADING_POLL_LANE.initialDelayMs +
      15 * IMAGE_FETCH_RETRY_BASE_MS;
    await act(() => vi.advanceTimersByTimeAsync(fifthAttemptMs - 1));
    expect(requestWithSignal).toHaveBeenCalledTimes(8);
    expect(result.current).toEqual({ status: "loading", src: null });

    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(requestWithSignal).toHaveBeenCalledTimes(9);
    expect(result.current).toEqual({
      status: "ready",
      src: "blob:artifact-image",
      mediaType: "image/png",
    });
  });

  it("adds exactly one request at each scheduled poll while the image renders the download", async () => {
    const requestWithSignal = vi
      .fn<ArtifactAttachmentReadClient["requestWithSignal"]>()
      .mockResolvedValueOnce(DOWNLOADING_ANSWER)
      .mockResolvedValueOnce(DOWNLOADING_ANSWER)
      .mockResolvedValue(FOUND_ANSWER);
    const firstWaitMs = ARTIFACT_OBJECT_DOWNLOADING_POLL_LANE.initialDelayMs;
    const { result } = renderArtifactImage("e".repeat(64), requestWithSignal);

    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(requestWithSignal).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(firstWaitMs - 1));
    expect(requestWithSignal).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(requestWithSignal).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(firstWaitMs * 2 - 1));
    expect(requestWithSignal).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(requestWithSignal).toHaveBeenCalledTimes(3);
    expect(result.current.status).toBe("ready");
  });

  it("stops polling at missing and leaves the next request to the retry ladder", async () => {
    const requestWithSignal = vi
      .fn<ArtifactAttachmentReadClient["requestWithSignal"]>(
        () => new Promise(() => undefined),
      )
      .mockResolvedValueOnce(DOWNLOADING_ANSWER)
      .mockResolvedValueOnce(MISSING_ANSWER);
    renderArtifactImage("f".repeat(64), requestWithSignal);

    await act(() => vi.advanceTimersByTimeAsync(0));
    // The one poll, which is answered `missing`.
    await act(() =>
      vi.advanceTimersByTimeAsync(
        ARTIFACT_OBJECT_DOWNLOADING_POLL_LANE.initialDelayMs,
      ),
    );
    expect(requestWithSignal).toHaveBeenCalledTimes(2);

    await act(() => vi.advanceTimersByTimeAsync(IMAGE_FETCH_RETRY_BASE_MS - 1));
    expect(requestWithSignal).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(requestWithSignal).toHaveBeenCalledTimes(3);
  });

  it("reads loading again when an upgraded host starts downloading an unavailable image", async () => {
    const hash = "9".repeat(64);
    const oldHost = vi
      .fn<ArtifactAttachmentReadClient["requestWithSignal"]>()
      .mockResolvedValue(MISSING_ANSWER);
    let scope = { ...scopeWith(oldHost), hostVersion: "1.0.0" };
    // The scope changes under a view that stays mounted.
    const { result, rerender } = renderHook(
      () => useAttachmentBlobSrc(hash, "image/png", null),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <ArtifactAttachmentScopeContext.Provider value={scope}>
            {children}
          </ArtifactAttachmentScopeContext.Provider>
        ),
      },
    );
    await act(() =>
      vi.advanceTimersByTimeAsync(IMAGE_UNAVAILABLE_GRACE_MS - 1),
    );
    expect(result.current).toEqual({ status: "loading", src: null });
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(result.current).toEqual({ status: "unavailable", src: null });

    const bytesLandAt = Date.now() + 3_000;
    const upgradedHost: ArtifactAttachmentReadClient["requestWithSignal"] =
      () =>
        Promise.resolve(
          Date.now() < bytesLandAt ? DOWNLOADING_ANSWER : FOUND_ANSWER,
        );
    scope = { ...scopeWith(upgradedHost), hostVersion: "1.1.0" };
    rerender();

    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(result.current).toEqual({ status: "loading", src: null });

    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(result.current).toEqual({
      status: "ready",
      src: "blob:artifact-image",
      mediaType: "image/png",
    });
  });

  it("gives an image a new grace window when a view returns to it", async () => {
    const left = "7".repeat(64);
    const visited = "8".repeat(64);
    const requestWithSignal: ArtifactAttachmentReadClient["requestWithSignal"] =
      (_method, params) => {
        if (params.hash === visited) return Promise.resolve(FOUND_ANSWER);
        return Promise.resolve(MISSING_ANSWER);
      };
    const { result, rerender } = renderHook(
      ({ hash }: { hash: string }) =>
        useAttachmentBlobSrc(hash, "image/png", null),
      {
        initialProps: { hash: left },
        wrapper: wrapperFor(scopeWith(requestWithSignal)),
      },
    );
    // The whole window, so the view records it as run out.
    await act(() => vi.advanceTimersByTimeAsync(IMAGE_UNAVAILABLE_GRACE_MS));
    expect(result.current).toEqual({ status: "unavailable", src: null });

    rerender({ hash: visited });
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(result.current.status).toBe("ready");

    // Back well inside the visited image's window, so nothing replaced the
    // record the first image left.
    rerender({ hash: left });
    expect(result.current).toEqual({ status: "loading", src: null });
    await act(() =>
      vi.advanceTimersByTimeAsync(IMAGE_UNAVAILABLE_GRACE_MS - 1),
    );
    expect(result.current).toEqual({ status: "loading", src: null });
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(result.current).toEqual({ status: "unavailable", src: null });
  });
});
