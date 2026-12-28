// Register the peer and host mocks before loading the tile.
import {
  peekNode,
  liveStream,
  jpegFrame,
  renderTile,
  installQueuedVideoFrameCallbacks,
  TEST_VIDEO_FRAME_METADATA,
  emitLogicalViewport,
  paintJpeg,
  emitCaptureMode,
  emitRttProbe,
  offer,
  screencastControls,
  armTile,
  clickTile,
  wheelTile,
  fakeChannel,
  openInputChannelPair,
  pointerFrames,
  giveSurfaceABox,
  markImageComplete,
  paintImage,
  paintedPictureVisible,
  attachTrack,
  decodeFrame,
  presentQueuedVideoFrame,
  presentQueuedVideoCallback,
  screencastImage,
  markDecodedSize,
  resetVideoPlane,
  restoreVideoPlane,
  peers,
  hookState,
} from "./browser-peek-tile-video-fixture";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { renderPeekTile } from "@/components/browser-tile/__tests__/browser-peek-tile-render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CURRENT_SCREENCAST_LINE,
  type FakeStreamSession,
  clearScreencastOwner,
  fakeMediaStream,
  ScreencastLineStreamClient,
} from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import { BrowserPeekTile } from "@/components/browser-tile/browser-peek-tile";
import {
  BROWSER_SCREENCAST_PINCH_SPAN_MINOR,
  BROWSER_SCREENCAST_RELAY_HANDOFF_MINOR,
  browserScreencastV26,
  type BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";

type TextFieldFrame = Extract<
  BrowserScreencastServerFrame,
  { kind: "textField" }
>;

function serveRelayHandoffFrames(): void {
  hookState.streamClient = new ScreencastLineStreamClient(true, {
    major: 2,
    minor: BROWSER_SCREENCAST_RELAY_HANDOFF_MINOR,
  });
}

describe("BrowserPeekTile video plane", () => {
  beforeEach(resetVideoPlane);
  afterEach(restoreVideoPlane);

  describe("input routing", () => {
    // What a person can do. "all": page input and the toolbar. "nav": the
    // toolbar only, since navigation needs no picture coordinates. "none".
    // Columns: open mux with both channels, open mux without them, held mux
    // with both channels, held mux without them.
    const TABLE = [
      ["decoded video", "none", "all", "all", "none", "none"],
      ["decoded video", "hover pre-arm", "all", "all", "all", "none"],
      ["decoded video", "engaged", "all", "all", "all", "none"],
      ["valid cover", "none", "all", "all", "none", "none"],
      ["valid cover", "hover pre-arm", "all", "all", "all", "none"],
      ["valid cover", "engaged", "all", "all", "all", "none"],
      ["same-epoch pushState", "none", "all", "all", "none", "none"],
      ["same-epoch pushState", "hover pre-arm", "all", "all", "all", "none"],
      ["same-epoch pushState", "engaged", "all", "all", "all", "none"],
      ["stale cover", "none", "nav", "nav", "none", "none"],
      ["stale cover", "hover pre-arm", "nav", "nav", "nav", "none"],
      ["stale cover", "engaged", "nav", "nav", "nav", "none"],
      ["fallback before JPEG paint", "none", "nav", "nav", "none", "none"],
      [
        "fallback before JPEG paint",
        "hover pre-arm",
        "nav",
        "nav",
        "none",
        "none",
      ],
      ["fallback before JPEG paint", "engaged", "nav", "nav", "none", "none"],
    ] as const;
    type Picture = (typeof TABLE)[number][0];
    const ROWS = TABLE.flatMap(
      ([picture, grant, openBoth, openMissing, heldBoth, heldMissing]) => [
        { picture, grant, mux: "open", channels: "open", outcome: openBoth },
        {
          picture,
          grant,
          mux: "open",
          channels: "missing",
          outcome: openMissing,
        },
        { picture, grant, mux: "held", channels: "open", outcome: heldBoth },
        {
          picture,
          grant,
          mux: "held",
          channels: "missing",
          outcome: heldMissing,
        },
      ],
    );

    function emitNav(url: string, loading: boolean): void {
      act(() => {
        liveStream().emit(
          {
            kind: "navState",
            hasBinaryPayload: false,
            url,
            canGoBack: true,
            canGoForward: false,
            loading,
          },
          null,
        );
      });
    }

    function decodeCurrentVideo(): void {
      const video = attachTrack(0);
      giveSurfaceABox(video);
      markDecodedSize(video, 800, 600);
      act(() => {
        fireEvent.loadedMetadata(video);
      });
      decodeFrame(video);
    }

    /** A video-mode session showing `picture`, with the surface boxed to 800x600. */
    async function mountSession(picture: Picture): Promise<HTMLElement> {
      renderTile();
      if (picture !== "valid cover" && picture !== "stale cover") {
        await offer(1, "video");
        decodeCurrentVideo();
      } else {
        paintJpeg(7, [1, 2, 3]);
        const cover = screencastImage();
        if (cover === null) throw new Error("expected the JPEG cover");
        paintImage(cover);
        await offer(1, "video");
        giveSurfaceABox(cover);
      }
      emitNav("http://localhost:3000/a", false);
      const button = screencastControls();
      giveSurfaceABox(button);
      return button;
    }

    /** The page navigates, and the host publishes the next document's epoch. */
    function navigateToEpoch10(): void {
      emitNav("http://localhost:3000/b", true);
      emitNav("http://localhost:3000/b", false);
      act(() => {
        liveStream().emit(
          { kind: "viewportEpoch", hasBinaryPayload: false, epoch: 10 },
          null,
        );
      });
    }

    function grantClaim(kind: "preArm" | "arm"): void {
      const armEpoch = liveStream().sentFrames.findLast(
        (frame) => frame.kind === kind,
      )?.armEpoch;
      if (typeof armEpoch !== "number")
        throw new Error("expected a control request");
      act(() => {
        liveStream().emit(
          { kind: "armed", hasBinaryPayload: false, armEpoch },
          null,
        );
      });
    }

    /** What happens to the picture after the grant and the hold. */
    function disturb(picture: Picture): void {
      if (picture === "stale cover") navigateToEpoch10();
      else if (picture === "same-epoch pushState")
        emitNav("http://localhost:3000/a#section", false);
      else if (picture === "fallback before JPEG paint")
        emitCaptureMode("jpeg");
    }

    /** The first picture that can be verified against the new target. */
    function presentNewPicture(picture: Picture): {
      readonly castSequence: number | null;
      readonly viewportEpoch: number | null;
    } {
      if (picture === "stale cover") {
        decodeCurrentVideo();
        return { castSequence: null, viewportEpoch: 10 };
      }
      const image = screencastImage();
      if (image === null) throw new Error("expected the fallback JPEG");
      giveSurfaceABox(image);
      paintImage(image);
      return { castSequence: 8, viewportEpoch: null };
    }

    function holdMux(): void {
      act(() => {
        liveStream().emitContinuityStatus("reconnecting", "held");
      });
    }

    function advance(ms: number): void {
      act(() => {
        vi.advanceTimersByTime(ms);
      });
    }

    function goBackFrames(): Array<Record<string, unknown>> {
      return liveStream().sentFrames.filter((frame) => frame.kind === "goBack");
    }

    function checkMarkerTiming({
      mux,
      picture,
      outcome,
    }: (typeof ROWS)[number]): void {
      // Neither a fresh probe nor an acknowledged JPEG restores a click
      // target until the replacement image is displayed.
      const marker = (): HTMLElement | null =>
        screen.queryByText("Reconnecting");
      advance(2_000);
      if (mux === "open") emitRttProbe(1);
      if (picture === "fallback before JPEG paint") {
        act(() => jpegFrame(8, [4, 5, 6]));
        expect(liveStream().sentFrames).toContainEqual(
          expect.objectContaining({ kind: "ack", sequence: 8 }),
        );
      }
      advance(2_999);
      if (outcome !== "none") expect(marker()).toBeNull();
      advance(1);
      expect(marker() !== null).toBe(outcome !== "all");
      advance(5_000);
      if (mux === "open") emitRttProbe(2);
      expect(marker() !== null).toBe(outcome !== "all");
    }

    it.each(ROWS)(
      "$picture, grant $grant, mux $mux, channels $channels: $outcome",
      async (row) => {
        const { picture, grant, mux, channels, outcome } = row;
        vi.useFakeTimers();
        const page = outcome === "all";
        const nav = outcome !== "none";
        const button = await mountSession(picture);
        const peer = channels === "open" ? openInputChannelPair(0) : null;
        let granted = grant !== "none";
        if (grant === "hover pre-arm") {
          fireEvent.pointerEnter(button);
          grantClaim("preArm");
        }
        if (grant === "engaged") armTile();
        if (mux === "held") {
          holdMux();
          // Time already spent on a held mux with a working peer is not loss
          // of the page, so it never counts toward the marker.
          advance(3_000);
        }
        disturb(picture);
        const asksForGrant = (): boolean =>
          liveStream().sentFrames.some((frame) => frame.kind === "arm");
        // The grant arrives after the first action that asked for it.
        const answerAsk = (): void => {
          if (granted || !asksForGrant()) return;
          grantClaim("arm");
          granted = true;
        };

        const ime = screen.getByRole("textbox", { name: "Browser IME input" });
        const back = screen.getByRole("button", { name: "Back" });
        expect(button.getAttribute("aria-disabled") === "true").toBe(!page);
        expect(ime.getAttribute("aria-disabled") === "true").toBe(!page);
        expect(back).toHaveProperty("disabled", !nav);

        clickTile(button);
        if (!page) wheelTile(button);
        if (!page && !granted) expect(asksForGrant()).toBe(false);
        answerAsk();
        if (peer !== null)
          expect(peer.reliable.sends).toEqual(
            pointerFrames().map((frame) => JSON.stringify(frame)),
          );
        const target = {
          viewportEpoch: 9,
          castSequence: null,
          normalizedX: 0.5,
          normalizedY: 0.5,
        };
        expect(pointerFrames()).toMatchObject(
          page
            ? [
                { type: "down", ...target },
                { type: "up", ...target },
              ]
            : [],
        );

        checkMarkerTiming(row);

        // A mux-only action ends the channels' lead until the mux catches up,
        // so on a held mux it comes last.
        const pressBack = (): void => {
          fireEvent.click(back);
          answerAsk();
          expect(goBackFrames()).toMatchObject(nav ? [{ kind: "goBack" }] : []);
          if (!nav && !granted) expect(asksForGrant()).toBe(false);
        };
        if (mux === "open") pressBack();

        if (!page && nav) {
          const presented = presentNewPicture(picture);
          expect(button.getAttribute("aria-disabled")).not.toBe("true");
          expect(screen.queryByText("Reconnecting")).toBeNull();
          clickTile(button);
          answerAsk();
          expect(pointerFrames()).toMatchObject([
            {
              type: "down",
              ...presented,
              normalizedX: 0.5,
              normalizedY: 0.5,
            },
            { type: "up", ...presented },
          ]);
        }
        if (mux === "held") pressBack();
      },
    );

    it.each([
      { order: "Back before the hold", recovery: "a covering ack" },
      { order: "Back before the hold", recovery: "a live mux" },
      { order: "Back during the hold", recovery: "a covering ack" },
      { order: "Back during the hold", recovery: "a live mux" },
    ])(
      "$order stops page input behind it and times the marker from the demotion, then $recovery restores it",
      async ({ order, recovery }) => {
        vi.useFakeTimers();
        const button = await mountSession("decoded video");
        const { reliable } = openInputChannelPair(0);
        armTile();
        const back = screen.getByRole("button", { name: "Back" });
        if (order === "Back before the hold") {
          fireEvent.click(back);
          holdMux();
        } else {
          holdMux();
          advance(3_000);
          fireEvent.click(back);
        }
        const sent = goBackFrames().at(0);
        if (typeof sent?.seq !== "number" || typeof sent.armEpoch !== "number")
          throw new Error("expected a sequenced Back");
        const { armEpoch, seq } = sent;
        expect(goBackFrames()).toHaveLength(1);

        expect(button.getAttribute("aria-disabled")).toBe("true");
        clickTile(button);
        expect(pointerFrames()).toEqual([]);
        advance(4_999);
        expect(screen.queryByText("Reconnecting")).toBeNull();
        advance(1);
        expect(screen.getByText("Reconnecting")).toBeTruthy();

        act(() => {
          if (recovery === "a covering ack") {
            liveStream().emit(
              {
                kind: "inputAck",
                hasBinaryPayload: false,
                armEpoch,
                lastSeq: seq,
              },
              null,
            );
          } else {
            liveStream().emitContinuityStatus("open", "continued");
          }
        });

        expect(screen.queryByText("Reconnecting")).toBeNull();
        expect(button.getAttribute("aria-disabled")).not.toBe("true");
        const beforeClick = reliable.sends.length;
        clickTile(button);
        expect(pointerFrames()).toMatchObject([
          { type: "down", viewportEpoch: 9, castSequence: null },
          { type: "up", viewportEpoch: 9, castSequence: null },
        ]);
        // A continuation opens the mux but cannot lift its ordering barrier.
        expect(reliable.sends.slice(beforeClick)).toEqual(
          recovery === "a covering ack"
            ? pointerFrames().map((frame) => JSON.stringify(frame))
            : [],
        );
      },
    );

    it("counts only the part of a transport mask without working channels", async () => {
      vi.useFakeTimers();
      await mountSession("valid cover");
      const { reliable } = openInputChannelPair(0);
      armTile();
      advance(3_000);
      reliable.setOpen(false);
      advance(2_000);
      holdMux();
      advance(2_999);
      expect(screen.queryByText("Reconnecting")).toBeNull();
      advance(1);
      expect(screen.getByText("Reconnecting")).toBeTruthy();
    });

    it("counts five seconds from each loss of control while signalling is held, and starts again after the channels return", async () => {
      vi.useFakeTimers();
      await mountSession("decoded video");
      const { lossy } = openInputChannelPair(0);
      armTile();
      holdMux();
      const marker = (): HTMLElement | null =>
        screen.queryByText("Reconnecting");

      // Working channels are control: a held mux alone shows nothing.
      advance(5_000);
      expect(marker()).toBeNull();

      lossy.setOpen(false);
      expect(marker()).toBeNull();
      advance(4_999);
      expect(marker()).toBeNull();
      advance(1);
      expect(marker()).not.toBeNull();

      lossy.setOpen(true);
      expect(marker()).toBeNull();

      // Two short losses in the same hold never add up to one.
      lossy.setOpen(false);
      advance(3_000);
      lossy.setOpen(true);
      lossy.setOpen(false);
      advance(3_000);
      expect(marker()).toBeNull();
      advance(2_000);
      expect(marker()).not.toBeNull();
    });
  });
});

/**
 * The `inputAck` promotion end to end: the frame is parsed and dispatched by
 * the REAL `handleServerFrame`, not by calling the controller directly.
 * The DataChannel ping was swallowed by the transport before any
 * contract handler ran, and a controller-level test could never have seen it -
 * hence this one.
 */
describe("BrowserPeekTile input ack", () => {
  function textFieldFrame(overrides: Partial<TextFieldFrame>): TextFieldFrame {
    return {
      kind: "textField",
      hasBinaryPayload: false,
      documentToken: "document-1",
      targetToken: "field-1",
      mode: "mirrored",
      inputType: "textarea",
      inputMode: null,
      enterKeyHint: null,
      autocapitalize: null,
      autocorrect: null,
      spellcheck: null,
      multiline: true,
      text: "",
      windowStart: 0,
      selectionStart: 0,
      selectionEnd: 0,
      composingStart: null,
      composingEnd: null,
      rect: { x: 10, y: 20, width: 120, height: 32 },
      caret: null,
      appliedSeq: 0,
      refusedSeq: null,
      sampleSeq: 0,
      ...overrides,
    };
  }

  function mirroredEdits(
    stream: FakeStreamSession,
  ): Array<Record<string, unknown>> {
    return stream.sentFrames.filter((frame) => frame.kind === "textEdit");
  }

  function imeInput(): HTMLTextAreaElement {
    const input = screen.getByRole("textbox", { name: "Browser IME input" });
    if (!(input instanceof HTMLTextAreaElement))
      throw new Error("Browser IME input is not a textarea");
    return input;
  }

  function keyboardFrameCount(stream: FakeStreamSession): number {
    return stream.sentFrames.filter((frame) => frame.kind === "keyboard")
      .length;
  }

  function finishPhysicalPrintable(
    input: HTMLTextAreaElement,
    key: string,
    code: string,
    value: string,
  ): void {
    fireEvent(
      input,
      new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: key,
      }),
    );
    input.value = value;
    input.setSelectionRange(value.length, value.length);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: key,
      }),
    );
    fireEvent.keyUp(input, { key, code });
  }

  it("keeps mirrored edits held while live video frames continue until continuation", async () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    renderTile();
    const stream = liveStream();
    await offer(1, "video");
    const video = attachTrack(0);
    decodeFrame(video);
    expect(paintedPictureVisible()).toBe(true);
    armTile();
    act(() => {
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({ text: "a", selectionStart: 1, selectionEnd: 1 }),
        null,
      );
    });
    const input = imeInput();
    input.focus();

    act(() => stream.emitContinuityStatus("reconnecting", "held"));
    input.value = "ab";
    input.setSelectionRange(2, 2);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "b",
      }),
    );
    expect(mirroredEdits(stream)).toEqual([]);

    decodeFrame(video);
    expect(paintedPictureVisible()).toBe(true);
    expect(mirroredEdits(stream)).toEqual([]);

    act(() => stream.emitContinuityStatus("open", "continued"));
    expect(mirroredEdits(stream)).toMatchObject([
      { kind: "textEdit", editSeq: 1, text: "b" },
    ]);
    expect(mirroredEdits(stream)).toHaveLength(1);
  });

  function physicalPrintable(
    input: HTMLTextAreaElement,
    key: string,
    code: string,
    value: string,
  ): void {
    fireEvent.keyDown(input, { key, code });
    finishPhysicalPrintable(input, key, code, value);
  }

  function typeLetter(key: string, code: string): void {
    const ime = imeInput();
    fireEvent.keyDown(ime, { key, code });
    fireEvent(
      ime,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: key,
      }),
    );
    fireEvent.keyUp(ime, { key, code });
  }

  beforeEach(resetVideoPlane);

  afterEach(() => {
    cleanup();
    clearScreencastOwner();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("promotes input to the channels when a host inputAck drains the mux", async () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={peekNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    act(() => {
      stream.emitStatus("open");
      stream.emit(
        { kind: "captureMode", hasBinaryPayload: false, mode: "video" },
        null,
      );
      stream.emit(
        { kind: "viewportEpoch", hasBinaryPayload: false, epoch: 4 },
        null,
      );
    });

    // Armed, and typing while the channels are still down.
    fireEvent.focus(screencastControls());
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
    });
    typeLetter("a", "KeyA");
    const beforeChannels = keyboardFrameCount(stream);
    expect(beforeChannels).toBeGreaterThan(0);

    // The round comes up mid-arm.
    await act(async () => {
      stream.emit(
        {
          kind: "sdpOffer",
          hasBinaryPayload: false,
          negotiationId: 1,
          sdp: "offer-1",
          iceServers: [],
        },
        null,
      );
      await Promise.resolve();
    });
    const peer = peers.at(0);
    if (peer === undefined) throw new Error("no peer was created");
    const handlers = peer.handlers;
    const reliable = fakeChannel("input-reliable");
    act(() => {
      handlers.onDataChannel(fakeChannel("input-lossy"));
      handlers.onDataChannel(reliable);
    });

    // Still the mux: the host has not said it consumed what is already there.
    typeLetter("b", "KeyB");
    expect(reliable.sends).toEqual([]);
    const beforeAck = keyboardFrameCount(stream);
    expect(beforeAck).toBeGreaterThan(beforeChannels);

    act(() => {
      stream.emit(
        {
          kind: "inputAck",
          hasBinaryPayload: false,
          armEpoch: 1,
          lastSeq: beforeAck - 1,
        },
        null,
      );
    });
    typeLetter("c", "KeyC");

    // Promoted mid-arm: the next key rides the channel, and the mux carries
    // that same frame under the same seq. Dedup keeps one of them.
    const channelKeys = reliable.sends.map((payload) => {
      const frame = JSON.parse(payload) as {
        readonly seq?: unknown;
        readonly key?: unknown;
        readonly type?: unknown;
      };
      return {
        seq: frame.seq,
        key: frame.key,
        type: frame.type,
      };
    });
    const copies = stream.sentFrames
      .filter((frame) => frame.kind === "keyboard")
      .slice(beforeAck);
    expect(channelKeys.length).toBeGreaterThan(0);
    expect(
      copies.map(
        (frame) =>
          `${String(frame.type)}:${String(frame.seq)}:${String(frame.key)}`,
      ),
    ).toEqual(
      channelKeys.map(
        (frame) =>
          `${String(frame.type)}:${String(frame.seq)}:${String(frame.key)}`,
      ),
    );
  });

  it("keeps the old picture and one arm through relay commit while mux input drains", async () => {
    serveRelayHandoffFrames();
    const callbacks = installQueuedVideoFrameCallbacks();
    renderTile();
    const stream = liveStream();
    await offer(1, "video");
    emitLogicalViewport(9, 800, 600, 1);
    const oldVideo = attachTrack(0);
    const oldStream = oldVideo.srcObject;
    giveSurfaceABox(oldVideo);
    markDecodedSize(oldVideo, 800, 600);
    Object.defineProperty(oldVideo, "readyState", {
      configurable: true,
      value: oldVideo.HAVE_CURRENT_DATA,
    });
    act(() => {
      stream.emit(
        {
          kind: "videoMark",
          hasBinaryPayload: false,
          negotiationId: 1,
          epoch: 9,
          rtpTimestamp: null,
        },
        null,
      );
    });
    presentQueuedVideoFrame(callbacks, oldVideo, 501, 501);
    const servingChannels = openInputChannelPair(0);
    const button = armTile();
    giveSurfaceABox(button);
    act(() => {
      stream.emit(
        {
          kind: "inputAck",
          hasBinaryPayload: false,
          armEpoch: 1,
          lastSeq: 0,
        },
        null,
      );
    });

    fireEvent.pointerDown(button, {
      pointerId: 1,
      button: 0,
      buttons: 1,
      clientX: 400,
      clientY: 300,
    });
    const oldChannelSends = servingChannels.reliable.sends.length;
    await act(async () => {
      stream.emit(
        {
          kind: "sdpOffer",
          hasBinaryPayload: false,
          negotiationId: 2,
          replacesNegotiationId: 1,
          sdp: "relay-offer-2",
          iceServers: [],
        },
        null,
      );
      await Promise.resolve();
    });
    const candidate = peers.at(1);
    if (candidate === undefined)
      throw new Error("candidate peer was not created");
    const reliable = fakeChannel("input-reliable");
    const lossy = fakeChannel("input-lossy");
    lossy.setOpen(false);
    const candidateStream = fakeMediaStream("track-1");
    act(() => {
      candidate.handlers.onDataChannel(lossy);
      candidate.handlers.onDataChannel(reliable);
      candidate.handlers.onStream(candidateStream);
    });
    const candidateVideo = Array.from(document.querySelectorAll("video")).find(
      (video) => video !== oldVideo,
    );
    if (candidateVideo === undefined)
      throw new Error("replacement video was not mounted");
    markDecodedSize(candidateVideo, 600, 800);
    Object.defineProperty(candidateVideo, "readyState", {
      configurable: true,
      value: candidateVideo.HAVE_CURRENT_DATA,
    });
    presentQueuedVideoFrame(callbacks, oldVideo, 501, 501);
    act(() => {
      stream.emit(
        {
          kind: "videoMark",
          hasBinaryPayload: false,
          negotiationId: 1,
          epoch: 9,
          rtpTimestamp: null,
        },
        null,
      );
      stream.emit(
        {
          kind: "videoMark",
          hasBinaryPayload: false,
          negotiationId: 2,
          epoch: 8,
          rtpTimestamp: null,
        },
        null,
      );
    });
    presentQueuedVideoFrame(callbacks, candidateVideo, 502, 501);
    expect(stream.sentFrames.some((frame) => frame.kind === "relayReady")).toBe(
      false,
    );

    act(() => {
      stream.emit(
        {
          kind: "videoMark",
          hasBinaryPayload: false,
          negotiationId: 2,
          epoch: 9,
          rtpTimestamp: null,
        },
        null,
      );
    });
    markDecodedSize(candidateVideo, 800, 600);
    presentQueuedVideoFrame(callbacks, candidateVideo, 503, 501);
    expect(stream.sentFrames.some((frame) => frame.kind === "relayReady")).toBe(
      false,
    );
    lossy.setOpen(true);
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "relayReady"),
    ).toHaveLength(1);
    expect(screen.getByTestId("browser-screencast-video")).toBe(oldVideo);
    expect(oldVideo.className).not.toContain("opacity-0");
    expect(oldVideo.srcObject).toBe(oldStream);
    expect(candidateVideo.className).toContain("opacity-0");
    expect(servingChannels.reliable.sends).toHaveLength(oldChannelSends);
    expect(reliable.sends).toEqual([]);
    expect(stream.sentFrames.some((frame) => frame.kind === "disarm")).toBe(
      false,
    );

    fireEvent.pointerUp(button, {
      pointerId: 1,
      button: 0,
      buttons: 0,
      clientX: 410,
      clientY: 300,
    });
    fireEvent.pointerDown(button, {
      pointerId: 2,
      button: 0,
      buttons: 1,
      clientX: 420,
      clientY: 300,
    });
    act(() => {
      stream.emit(
        {
          kind: "relayCommit",
          hasBinaryPayload: false,
          negotiationId: 2,
          replacesNegotiationId: 1,
          catchUpMs: 0,
        },
        null,
      );
    });
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "relayPromoted"),
    ).toHaveLength(1);
    expect(screen.getByTestId("browser-screencast-video")).toBe(candidateVideo);
    expect(candidateVideo.className).not.toContain("opacity-0");
    expect(candidateVideo.srcObject).toBe(candidateStream);
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "relayPromoted"),
    ).toEqual([
      expect.objectContaining({ negotiationId: 2, replacesNegotiationId: 1 }),
    ]);
    expect(reliable.sends).toEqual([]);

    const lastSeq = pointerFrames().at(-1)?.seq;
    if (typeof lastSeq !== "number")
      throw new Error("expected the held press on the mux");
    act(() => {
      stream.emit(
        {
          kind: "inputAck",
          hasBinaryPayload: false,
          armEpoch: 1,
          lastSeq: lastSeq - 1,
        },
        null,
      );
    });
    expect(reliable.sends).toEqual([]);
    act(() => {
      stream.emit(
        {
          kind: "inputAck",
          hasBinaryPayload: false,
          armEpoch: 1,
          lastSeq,
        },
        null,
      );
    });
    fireEvent.pointerUp(button, {
      pointerId: 2,
      button: 0,
      buttons: 0,
      clientX: 430,
      clientY: 300,
    });

    const reliablePointers = [servingChannels.reliable, reliable].flatMap(
      (channel) =>
        channel.sends.map((payload) => {
          const frame = JSON.parse(payload) as {
            readonly seq?: unknown;
            readonly armEpoch?: unknown;
            readonly type?: unknown;
          };
          return frame;
        }),
    );
    const muxPointers = pointerFrames();
    const muxSequences = new Set(
      muxPointers.flatMap((frame) =>
        typeof frame.seq === "number" ? [frame.seq] : [],
      ),
    );
    expect(reliablePointers).toHaveLength(2);
    expect(
      reliablePointers.every(
        (frame) => typeof frame.seq === "number" && muxSequences.has(frame.seq),
      ),
    ).toBe(true);
    const pointerCopies = [...muxPointers, ...reliablePointers].filter(
      (frame) => typeof frame.seq === "number",
    );
    const bySequence = new Map<number, Record<string, unknown>>();
    for (const frame of pointerCopies) {
      if (typeof frame.seq !== "number") continue;
      bySequence.set(frame.seq, frame);
    }
    const ordered = [...bySequence.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, frame]) => frame);
    expect(ordered.map((frame) => frame.type)).toEqual([
      "down",
      "up",
      "down",
      "up",
    ]);
    expect(ordered.every((frame) => frame.armEpoch === 1)).toBe(true);
    expect(stream.sentFrames.some((frame) => frame.kind === "disarm")).toBe(
      false,
    );
    expect(muxPointers.some((frame) => frame.type === "cancel")).toBe(false);
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "relayPromoted"),
    ).toHaveLength(1);
  });

  it.each(["epoch", "navigation"] as const)(
    "keeps the serving picture after a relay candidate is aborted by %s",
    async (change) => {
      serveRelayHandoffFrames();
      const callbacks = installQueuedVideoFrameCallbacks();
      renderTile();
      const stream = liveStream();
      await offer(1, "video");
      emitLogicalViewport(9, 800, 600, 1);
      const oldVideo = attachTrack(0);
      const oldStream = oldVideo.srcObject;
      giveSurfaceABox(oldVideo);
      markDecodedSize(oldVideo, 800, 600);
      Object.defineProperty(oldVideo, "readyState", {
        configurable: true,
        value: oldVideo.HAVE_CURRENT_DATA,
      });
      act(() => {
        stream.emit(
          {
            kind: "videoMark",
            hasBinaryPayload: false,
            negotiationId: 1,
            epoch: 9,
            rtpTimestamp: null,
          },
          null,
        );
      });
      presentQueuedVideoFrame(callbacks, oldVideo, 501, 501);
      const servingGeometryFrame = callbacks.findLast(
        (queued) => queued.source === oldVideo.srcObject,
      );
      if (servingGeometryFrame === undefined)
        throw new Error("serving geometry callback was not queued");

      await act(async () => {
        stream.emit(
          {
            kind: "sdpOffer",
            hasBinaryPayload: false,
            negotiationId: 2,
            replacesNegotiationId: 1,
            sdp: "relay-offer-2",
            iceServers: [],
          },
          null,
        );
        await Promise.resolve();
      });
      const peer = peers.at(1);
      if (peer === undefined) throw new Error("candidate peer was not created");
      const channels = openInputChannelPair(1);
      act(() => {
        peer.handlers.onStream(fakeMediaStream("track-1"));
      });
      const candidateVideo = Array.from(
        document.querySelectorAll("video"),
      ).find((video) => video !== oldVideo);
      if (candidateVideo === undefined)
        throw new Error("replacement video was not mounted");
      markDecodedSize(candidateVideo, 800, 600);
      Object.defineProperty(candidateVideo, "readyState", {
        configurable: true,
        value: candidateVideo.HAVE_CURRENT_DATA,
      });
      act(() => {
        stream.emit(
          {
            kind: "videoMark",
            hasBinaryPayload: false,
            negotiationId: 2,
            epoch: 8,
            rtpTimestamp: null,
          },
          null,
        );
        stream.emit(
          {
            kind: "iceCandidate",
            hasBinaryPayload: false,
            negotiationId: 2,
            candidate: "candidate:pending",
            sdpMid: "0",
            sdpMLineIndex: 0,
          },
          null,
        );
      });
      presentQueuedVideoFrame(callbacks, candidateVideo, 502, 501);
      const lateCandidateFrame = callbacks.findLast(
        (queued) => queued.source === candidateVideo.srcObject,
      );
      if (lateCandidateFrame === undefined)
        throw new Error("candidate frame callback was not queued");
      if (change === "epoch") {
        emitLogicalViewport(10, 800, 600, 1);
        act(() => {
          stream.emit(
            {
              kind: "videoMark",
              hasBinaryPayload: false,
              negotiationId: 1,
              epoch: 10,
              rtpTimestamp: null,
            },
            null,
          );
        });
        const nextFrameTime = performance.now() + 16;
        presentQueuedVideoCallback(
          oldVideo,
          servingGeometryFrame,
          nextFrameTime,
          {
            presentationTime: nextFrameTime,
            mediaTime: TEST_VIDEO_FRAME_METADATA.mediaTime + 0.016,
            presentedFrames: 2,
          },
        );
      } else {
        act(() => {
          stream.emit(
            {
              kind: "navState",
              hasBinaryPayload: false,
              url: "http://localhost:3000/replaced",
              canGoBack: true,
              canGoForward: false,
              loading: true,
            },
            null,
          );
          stream.emit(
            {
              kind: "relayCancel",
              hasBinaryPayload: false,
              negotiationId: 2,
              replacesNegotiationId: 1,
            },
            null,
          );
        });
      }

      expect(candidateVideo.srcObject).toBeNull();
      presentQueuedVideoCallback(candidateVideo, lateCandidateFrame, 503, {
        presentationTime: 502,
      });
      act(() => {
        stream.emit(
          {
            kind: "videoMark",
            hasBinaryPayload: false,
            negotiationId: 2,
            epoch: 9,
            rtpTimestamp: null,
          },
          null,
        );
        stream.emit(
          {
            kind: "iceCandidate",
            hasBinaryPayload: false,
            negotiationId: 2,
            candidate: "candidate:late",
            sdpMid: "0",
            sdpMLineIndex: 0,
          },
          null,
        );
        stream.emit(
          {
            kind: "relayCommit",
            hasBinaryPayload: false,
            negotiationId: 2,
            replacesNegotiationId: 1,
            catchUpMs: 0,
          },
          null,
        );
      });
      expect(
        stream.sentFrames.some((frame) => frame.kind === "relayReady"),
      ).toBe(false);
      expect(
        stream.sentFrames.some((frame) => frame.kind === "relayPromoted"),
      ).toBe(false);
      expect(screen.getByTestId("browser-screencast-video")).toBe(oldVideo);
      if (change === "epoch")
        expect(oldVideo.className).not.toContain("opacity-0");
      expect(oldVideo.srcObject).toBe(oldStream);
      expect(peers[0]?.closed).toBe(false);
      expect(peer.closed).toBe(true);
      expect(channels.reliable.sends).toEqual([]);
    },
  );

  it("resumes buffered field edits on an involuntary same-client resubscription", () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={peekNode}
        completeMeans="ended"
      />,
    );
    const original = liveStream();
    act(() => original.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the initial picture");
    markImageComplete(image);
    fireEvent.load(image);
    const controls = screencastControls();
    fireEvent.focus(controls);
    act(() => {
      original.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
      original.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      original.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 1,
        }),
        null,
      );
    });
    const input = imeInput();
    input.focus();
    expect(document.activeElement).toBe(input);
    fireEvent.focus(input);

    act(() => original.emitStatus("reconnecting"));
    input.value = "ab";
    input.setSelectionRange(2, 2);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "b",
      }),
    );
    expect(
      original.sentFrames.filter((frame) => frame.kind === "textEdit"),
    ).toEqual([]);

    act(() => original.emitStatus("open"));
    expect(liveStream()).toBe(original);
    expect(original.closed).toBe(false);
    const resumedArm = original.sentFrames.findLast(
      (frame) => frame.kind === "arm",
    );
    expect(resumedArm).toMatchObject({
      kind: "arm",
      armEpoch: 2,
      resumeField: { documentToken: "document-1", targetToken: "field-1" },
    });
    act(() => {
      original.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
        null,
      );
    });
    expect(
      original.sentFrames.filter((frame) => frame.kind === "textEdit"),
    ).toEqual([]);
    expect(document.activeElement).toBe(input);
    act(() => {
      original.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      original.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 0,
        }),
        null,
      );
    });
    paintJpeg(2, [4, 5, 6]);
    const resumedImage = screencastImage();
    if (resumedImage === null) throw new Error("expected the resumed picture");
    markImageComplete(resumedImage);
    fireEvent.load(resumedImage);

    expect(
      original.sentFrames.filter((frame) => frame.kind === "textEdit"),
    ).toMatchObject([{ kind: "textEdit", editSeq: 1, text: "b" }]);
    expect(
      original.sentFrames.filter((frame) => frame.kind === "textEdit"),
    ).toHaveLength(1);
    expect(input.value).toBe("ab");
  });

  it("does not resend a sent edit on a fresh open cycle, and tells the person", () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={peekNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    act(() => stream.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the initial picture");
    giveSurfaceABox(image);
    markImageComplete(image);
    fireEvent.load(image);
    const controls = screencastControls();
    fireEvent.focus(controls);
    clickTile(controls);
    const initialArm = stream.sentFrames.findLast(
      (frame) => frame.kind === "arm",
    );
    if (initialArm?.kind !== "arm") throw new Error("expected the initial arm");
    act(() => {
      stream.emit(
        {
          kind: "armed",
          hasBinaryPayload: false,
          armEpoch: initialArm.armEpoch,
        },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 1,
        }),
        null,
      );
    });
    const input = imeInput();
    input.focus();
    input.value = "ab";
    input.setSelectionRange(2, 2);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "b",
      }),
    );
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "textEdit"),
    ).toHaveLength(1);
    expect(document.activeElement).toBe(input);

    act(() => stream.emitStatus("open"));
    expect(liveStream()).toBe(stream);
    expect(stream.negotiatedSchemaVersion).toEqual(CURRENT_SCREENCAST_LINE);
    const resumeArm = stream.sentFrames.findLast(
      (frame) => frame.kind === "arm",
    );
    expect(resumeArm).toMatchObject({
      kind: "arm",
      armEpoch: 2,
      resumeField: { documentToken: "document-1", targetToken: "field-1" },
    });
    expect(document.activeElement).toBe(input);
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
        null,
      );
      stream.emit(
        { kind: "textFocusReady", hasBinaryPayload: false, supported: true },
        null,
      );
    });
    expect(document.activeElement).toBe(input);
    act(() => {
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 0,
        }),
        null,
      );
    });
    paintJpeg(2, [4, 5, 6]);
    const resumedImage = screencastImage();
    if (resumedImage === null) throw new Error("expected the resumed picture");
    markImageComplete(resumedImage);
    fireEvent.load(resumedImage);

    expect(
      stream.sentFrames.filter(
        (frame) => frame.kind === "textEdit" && frame.armEpoch === 2,
      ),
    ).toEqual([]);
    expect(
      screen.getByText("The field changed. Some typing wasn’t sent."),
    ).toBeTruthy();
    expect(document.activeElement).toBe(input);
  });

  it("stamps a nonprintable key queued across a retired cast, releases it, and sends a printable key typed during the drop as the field's draft", () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={peekNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    act(() => stream.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const initialImage = screencastImage();
    if (initialImage === null) throw new Error("expected the initial picture");
    giveSurfaceABox(initialImage);
    markImageComplete(initialImage);
    fireEvent.load(initialImage);
    const controls = screencastControls();
    fireEvent.focus(controls);
    clickTile(controls);
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 1,
        }),
        null,
      );
    });
    const input = imeInput();
    input.focus();
    fireEvent.focus(input);
    input.value = "a";
    input.setSelectionRange(1, 1);

    act(() => stream.emitStatus("reconnecting"));
    fireEvent.keyDown(input, { key: "ArrowLeft", code: "ArrowLeft" });
    fireEvent.keyUp(input, { key: "ArrowLeft", code: "ArrowLeft" });
    physicalPrintable(input, "c", "KeyC", "ac");
    expect(
      stream.sentFrames.filter(
        (frame) => frame.kind === "keyboard" || frame.kind === "textRead",
      ),
    ).toEqual([]);

    act(() => stream.emitStatus("open"));
    expect(liveStream()).toBe(stream);
    const resumeArm = stream.sentFrames.findLast(
      (frame) => frame.kind === "arm",
    );
    expect(resumeArm).toMatchObject({
      kind: "arm",
      armEpoch: 2,
      resumeField: { documentToken: "document-1", targetToken: "field-1" },
    });
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 0,
        }),
        null,
      );
    });
    expect(
      stream.sentFrames.filter(
        (frame) => frame.kind === "keyboard" || frame.kind === "textRead",
      ),
    ).toEqual([]);

    paintJpeg(2, [4, 5, 6]);
    const resumedImage = screencastImage();
    if (resumedImage === null) throw new Error("expected the resumed picture");
    markImageComplete(resumedImage);
    fireEvent.load(resumedImage);

    const sentTyping = stream.sentFrames.filter(
      (frame) =>
        frame.kind === "keyboard" ||
        frame.kind === "textRead" ||
        frame.kind === "textEdit",
    );
    const labels: string[] = [];
    for (const frame of sentTyping) {
      if (frame.kind === "keyboard")
        labels.push(`keyboard:${String(frame.type)}:${String(frame.key)}`);
      else if (frame.kind === "textEdit")
        labels.push(`textEdit:${String(frame.text)}`);
      else labels.push("textRead");
    }
    expect(labels).toEqual([
      "keyboard:rawKeyDown:ArrowLeft",
      "keyboard:keyUp:ArrowLeft",
      "textEdit:c",
    ]);
    const resumedNonPrintableDown = sentTyping.find(
      (frame) => frame.kind === "keyboard" && frame.type === "rawKeyDown",
    );
    expect(resumedNonPrintableDown).toMatchObject({
      kind: "keyboard",
      type: "rawKeyDown",
      code: "ArrowLeft",
      castSequence: 2,
    });
    expect(
      sentTyping.filter((frame) => frame.kind === "textEdit"),
    ).toMatchObject([
      {
        text: "c",
        documentToken: "document-1",
        targetToken: "field-1",
        editSeq: 1,
      },
    ]);
    const keyUps = sentTyping.filter(
      (frame) => frame.kind === "keyboard" && frame.type === "keyUp",
    );
    expect(keyUps.map((frame) => frame.code)).toEqual(["ArrowLeft"]);
    for (const keyUp of keyUps) {
      expect(keyUp).not.toHaveProperty("castSequence");
      expect(browserScreencastV26.clientFrameSchema.parse(keyUp)).toEqual(
        keyUp,
      );
    }
  });

  it("sends a physical key typed after the resume snapshot as the field's draft edit once a fresh JPEG paints", () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={peekNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    act(() => stream.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const initialImage = screencastImage();
    if (initialImage === null) throw new Error("expected the initial picture");
    giveSurfaceABox(initialImage);
    markImageComplete(initialImage);
    fireEvent.load(initialImage);
    const controls = screencastControls();
    fireEvent.focus(controls);
    clickTile(controls);
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 1,
        }),
        null,
      );
    });
    const input = imeInput();
    input.focus();
    fireEvent.focus(input);
    input.value = "a";
    input.setSelectionRange(1, 1);

    act(() => stream.emitStatus("reconnecting"));
    act(() => stream.emitStatus("open"));
    expect(liveStream()).toBe(stream);
    const resumeArm = stream.sentFrames.findLast(
      (frame) => frame.kind === "arm",
    );
    expect(resumeArm).toMatchObject({
      kind: "arm",
      armEpoch: 2,
      resumeField: { documentToken: "document-1", targetToken: "field-1" },
    });
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 0,
        }),
        null,
      );
    });

    physicalPrintable(input, "b", "KeyB", "ab");
    const typingSent = (): string[] =>
      stream.sentFrames.flatMap((frame) =>
        frame.kind === "keyboard" ||
        frame.kind === "textRead" ||
        frame.kind === "textEdit"
          ? [frame.kind]
          : [],
      );
    expect(typingSent()).toEqual([]);

    paintJpeg(2, [4, 5, 6]);
    const resumedImage = screencastImage();
    if (resumedImage === null) throw new Error("expected the resumed picture");
    markImageComplete(resumedImage);
    fireEvent.load(resumedImage);

    expect(typingSent()).toEqual(["textEdit"]);
    expect(
      stream.sentFrames.filter((frame) => frame.kind === "textEdit"),
    ).toMatchObject([
      {
        text: "b",
        documentToken: "document-1",
        targetToken: "field-1",
        editSeq: 1,
      },
    ]);
  });

  it("sends a physical key buffered behind an earlier edit as a draft edit on the resumed arm", () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    // A host that takes one letter per answer, so the key is held.
    hookState.streamClient = new ScreencastLineStreamClient(true, {
      major: 2,
      minor: BROWSER_SCREENCAST_PINCH_SPAN_MINOR,
    });
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={peekNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    act(() => stream.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const initialImage = screencastImage();
    if (initialImage === null) throw new Error("expected the initial picture");
    giveSurfaceABox(initialImage);
    markImageComplete(initialImage);
    fireEvent.load(initialImage);
    const controls = screencastControls();
    fireEvent.focus(controls);
    clickTile(controls);
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "",
          selectionStart: 0,
          selectionEnd: 0,
          sampleSeq: 1,
        }),
        null,
      );
    });
    const input = imeInput();
    input.focus();
    fireEvent.focus(input);
    input.value = "a";
    input.setSelectionRange(1, 1);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "a",
      }),
    );
    expect(mirroredEdits(stream)).toMatchObject([
      { kind: "textEdit", armEpoch: 1, editSeq: 1, text: "a" },
    ]);

    physicalPrintable(input, "b", "KeyB", "ab");
    expect(
      stream.sentFrames.filter(
        (frame) => frame.kind === "keyboard" || frame.kind === "textRead",
      ),
    ).toEqual([]);

    act(() => stream.emitStatus("reconnecting"));
    act(() => stream.emitStatus("open"));
    expect(liveStream()).toBe(stream);
    const resumeArm = stream.sentFrames.findLast(
      (frame) => frame.kind === "arm",
    );
    expect(resumeArm).toMatchObject({
      kind: "arm",
      armEpoch: 2,
      resumeField: { documentToken: "document-1", targetToken: "field-1" },
    });
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 0,
        }),
        null,
      );
    });
    expect(
      stream.sentFrames.filter(
        (frame) =>
          (frame.kind === "keyboard" || frame.kind === "textRead") &&
          frame.armEpoch === 2,
      ),
    ).toEqual([]);

    paintJpeg(2, [4, 5, 6]);
    const resumedImage = screencastImage();
    if (resumedImage === null) throw new Error("expected the resumed picture");
    markImageComplete(resumedImage);
    fireEvent.load(resumedImage);

    expect(
      stream.sentFrames.filter(
        (frame) =>
          (frame.kind === "keyboard" || frame.kind === "textRead") &&
          frame.armEpoch === 2,
      ),
    ).toEqual([]);
    expect(
      stream.sentFrames.filter(
        (frame) => frame.kind === "textEdit" && frame.armEpoch === 2,
      ),
    ).toMatchObject([
      {
        text: "b",
        documentToken: "document-1",
        targetToken: "field-1",
        editSeq: 1,
      },
    ]);
  });

  it("does not resume a field tail after deliberate close and retry", () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={peekNode}
        completeMeans="ended"
      />,
    );
    const original = liveStream();
    act(() => original.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the initial picture");
    giveSurfaceABox(image);
    markImageComplete(image);
    fireEvent.load(image);
    const controls = screencastControls();
    fireEvent.focus(controls);
    act(() => {
      original.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
      original.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      original.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 1,
        }),
        null,
      );
    });
    const input = imeInput();
    input.focus();
    input.value = "ab";
    input.setSelectionRange(2, 2);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "b",
      }),
    );
    expect(
      original.sentFrames.filter((frame) => frame.kind === "textEdit"),
    ).toHaveLength(1);

    act(() => original.emitStatus("closed"));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    const replacement = liveStream();
    expect(replacement).not.toBe(original);
    act(() => replacement.emitStatus("open"));
    paintJpeg(2, [4, 5, 6]);
    const firstReplacementImage = screencastImage();
    if (firstReplacementImage === null)
      throw new Error("expected the replacement stream picture");
    markImageComplete(firstReplacementImage);
    fireEvent.load(firstReplacementImage);
    clickTile(controls);

    const replacementArm = replacement.sentFrames.findLast(
      (frame) => frame.kind === "arm",
    );
    expect(replacementArm).toMatchObject({ kind: "arm", armEpoch: 2 });
    expect(replacementArm).not.toHaveProperty("resumeField");
    act(() => {
      replacement.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
        null,
      );
      replacement.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      replacement.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 0,
        }),
        null,
      );
    });
    paintJpeg(3, [7, 8, 9]);
    const replacementImage = screencastImage();
    if (replacementImage === null)
      throw new Error("expected a fresh replacement picture");
    markImageComplete(replacementImage);
    fireEvent.load(replacementImage);

    expect(
      replacement.sentFrames.filter(
        (frame) => frame.kind === "textEdit" && frame.text === "b",
      ),
    ).toEqual([]);
    const replacementInput = imeInput();
    replacementInput.focus();
    replacementInput.value = "ac";
    replacementInput.setSelectionRange(2, 2);
    fireEvent(
      replacementInput,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "c",
      }),
    );
    expect(
      replacement.sentFrames.filter((frame) => frame.kind === "textEdit"),
    ).toMatchObject([{ kind: "textEdit", editSeq: 1, text: "c" }]);
  });

  it("retires the current field tail when its arm is revoked as stolen", () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={peekNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    act(() => stream.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the initial picture");
    markImageComplete(image);
    fireEvent.load(image);
    fireEvent.focus(screencastControls());
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 1,
        }),
        null,
      );
    });
    const input = imeInput();
    input.focus();
    input.value = "ab";
    input.setSelectionRange(2, 2);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "b",
      }),
    );
    const editsBeforeRevocation = stream.sentFrames.filter(
      (frame) => frame.kind === "textEdit",
    );
    expect(editsBeforeRevocation).toHaveLength(1);
    const framesBeforeRevocation = stream.sentFrames.length;

    act(() => {
      stream.emit(
        {
          kind: "revoked",
          hasBinaryPayload: false,
          armEpoch: 1,
          cause: "stolen",
        },
        null,
      );
    });
    expect(stream.sentFrames.slice(framesBeforeRevocation)).toEqual([]);
    clickTile(screencastControls());
    const resumedArm = stream.sentFrames.findLast(
      (frame) => frame.kind === "arm",
    );
    expect(resumedArm).toMatchObject({ kind: "arm", armEpoch: 2 });
    expect(resumedArm).not.toHaveProperty("resumeField");
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          appliedSeq: 0,
          sampleSeq: 2,
        }),
        null,
      );
    });
    expect(
      stream.sentFrames.filter(
        (frame) => frame.kind === "textEdit" && frame.armEpoch === 2,
      ),
    ).toEqual([]);
  });

  it("keeps mirrored edits queued until transport and host-silence holds both recover", () => {
    vi.useFakeTimers();
    let coarsePointer = false;
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: coarsePointer && query === "(pointer: coarse)",
    }));
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={peekNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    act(() => stream.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const initialImage = screencastImage();
    if (initialImage === null) throw new Error("expected the initial picture");
    markImageComplete(initialImage);
    fireEvent.load(initialImage);
    fireEvent.focus(screencastControls());
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
    });
    typeLetter("a", "KeyA");
    const sent = stream.sentFrames.filter((frame) => frame.kind === "keyboard");
    const oldestUnacked = sent.at(-1)?.seq;
    if (oldestUnacked === undefined) throw new Error("expected mux input");
    coarsePointer = true;
    act(() => {
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(textFieldFrame({}), null);
    });
    const input = imeInput();
    expect(screen.getByRole("button", { name: "Paste" })).toBeTruthy();
    input.focus();
    expect(document.activeElement).toBe(input);
    input.value = "a";
    input.setSelectionRange(1, 1);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "a",
      }),
    );
    expect(mirroredEdits(stream)).toMatchObject([
      { kind: "textEdit", editSeq: 1, text: "a" },
    ]);
    const firstTextEditSeq = mirroredEdits(stream)[0]?.seq;
    if (typeof firstTextEditSeq !== "number")
      throw new Error("expected initial text edit mux sequence");
    act(() => {
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          appliedSeq: 1,
          sampleSeq: 1,
        }),
        null,
      );
    });

    act(() => {
      stream.emit(
        {
          kind: "rttProbe",
          hasBinaryPayload: false,
          probeId: 1,
          controlPlaneRttMs: null,
        },
        null,
      );
      stream.emitContinuityStatus("reconnecting", "held");
      vi.advanceTimersByTime(2_000);
    });
    input.focus();
    expect(document.activeElement).toBe(input);
    expect(input.disabled).toBe(false);
    input.value = "ab";
    input.setSelectionRange(2, 2);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "b",
      }),
    );
    input.value = "abc";
    input.setSelectionRange(3, 3);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "c",
      }),
    );
    expect(mirroredEdits(stream)).toMatchObject([
      { kind: "textEdit", editSeq: 1, text: "a" },
    ]);

    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(screen.queryByText("Stale")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getByText("Reconnecting")).toBeTruthy();

    act(() => {
      stream.emit(
        {
          kind: "inputAck",
          hasBinaryPayload: false,
          armEpoch: 1,
          lastSeq: firstTextEditSeq,
        },
        null,
      );
      stream.emitContinuityStatus("open", "continued");
    });
    expect(mirroredEdits(stream)).toMatchObject([
      { kind: "textEdit", editSeq: 1, text: "a" },
    ]);
    expect(screen.getByText("Reconnecting")).toBeTruthy();

    act(() => {
      stream.emit(
        {
          kind: "rttProbe",
          hasBinaryPayload: false,
          probeId: 2,
          controlPlaneRttMs: null,
        },
        null,
      );
    });
    expect(screen.queryByText("Reconnecting")).toBeNull();
    expect(mirroredEdits(stream)).toMatchObject([
      { kind: "textEdit", editSeq: 1, text: "a" },
      { kind: "textEdit", editSeq: 2, text: "b" },
      { kind: "textEdit", editSeq: 3, text: "c" },
    ]);
    expect(mirroredEdits(stream)).toHaveLength(3);
  });

  it.each([
    ["mark missing", false],
    ["original mark retained", true],
  ] as const)(
    "reconciles a sent composition commit when reconnect reports %s: a retained mark is told, never resent",
    (_case, markRetained) => {
      const matchMedia = window.matchMedia.bind(window);
      vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
        ...matchMedia(query),
        matches: query === "(pointer: coarse)",
      }));
      renderPeekTile(
        <BrowserPeekTile
          scope={{ kind: "epic", epicId: "epic-1" }}
          visible={hookState.visible}
          onConvertToPip={() => {}}
          onRequestNewTab={null}
          onRequestCloseTab={null}
          node={peekNode}
          completeMeans="ended"
        />,
      );
      const stream = liveStream();
      act(() => stream.emitStatus("open"));
      paintJpeg(1, [1, 2, 3]);
      const image = screencastImage();
      if (image === null) throw new Error("expected the initial picture");
      markImageComplete(image);
      fireEvent.load(image);
      fireEvent.focus(screencastControls());
      act(() => {
        stream.emit(
          { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
          null,
        );
        stream.emit(
          { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
          null,
        );
        stream.emit(
          textFieldFrame({
            text: "cat",
            selectionStart: 3,
            selectionEnd: 3,
            composingStart: 0,
            composingEnd: 3,
            sampleSeq: 1,
          }),
          null,
        );
      });
      const input = imeInput();
      input.focus();
      fireEvent.compositionStart(input);
      fireEvent.compositionEnd(input, { data: "cat" });
      expect(mirroredEdits(stream)).toMatchObject([
        {
          kind: "textEdit",
          text: "cat",
          composing: false,
          replaceComposing: true,
          expectedSelection: null,
        },
      ]);

      act(() => stream.emitStatus("reconnecting"));
      act(() => stream.emitStatus("open"));
      const resumedArm = stream.sentFrames.findLast(
        (frame) => frame.kind === "arm",
      );
      expect(resumedArm).toMatchObject({
        kind: "arm",
        armEpoch: 2,
        resumeField: { documentToken: "document-1", targetToken: "field-1" },
      });
      act(() => {
        stream.emit(
          { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
          null,
        );
        stream.emit(
          { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
          null,
        );
        stream.emit(
          textFieldFrame({
            text: "cat",
            selectionStart: 3,
            selectionEnd: 3,
            composingStart: markRetained ? 0 : null,
            composingEnd: markRetained ? 3 : null,
            appliedSeq: 0,
            sampleSeq: 0,
          }),
          null,
        );
      });
      paintJpeg(2, [4, 5, 6]);
      const resumedImage = screencastImage();
      if (resumedImage === null)
        throw new Error("expected the resumed picture");
      markImageComplete(resumedImage);
      fireEvent.load(resumedImage);

      expect(mirroredEdits(stream)).toMatchObject([
        { kind: "textEdit", armEpoch: 1, text: "cat", composing: false },
      ]);
      expect(mirroredEdits(stream)).toHaveLength(1);
      expect(input.value).toBe("cat");
      const notice = screen.queryByText(
        "The field changed. Some typing wasn’t sent.",
      );
      if (markRetained) expect(notice).not.toBeNull();
      else expect(notice).toBeNull();
    },
  );

  it("keeps a toolbar Paste as a draft while only navigation is allowed and sends it when input returns", async () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    const readText = vi.fn(() => Promise.resolve("pasted"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText },
    });
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={peekNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    act(() => stream.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the initial picture");
    markImageComplete(image);
    fireEvent.load(image);
    fireEvent.focus(screencastControls());
    act(() => {
      stream.emit(
        { kind: "viewportEpoch", hasBinaryPayload: false, epoch: 1 },
        null,
      );
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "a",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 1,
        }),
        null,
      );
    });
    imeInput().focus();
    act(() => {
      stream.emit(
        { kind: "viewportEpoch", hasBinaryPayload: false, epoch: 2 },
        null,
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Paste" }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(readText).toHaveBeenCalledTimes(1);
    expect(mirroredEdits(stream)).toEqual([]);
    expect(screen.getByText("Not sent yet: “apasted”")).toBeTruthy();

    paintJpeg(2, [4, 5, 6]);
    const repainted = screencastImage();
    if (repainted === null) throw new Error("expected the repainted picture");
    markImageComplete(repainted);
    fireEvent.load(repainted);

    expect(mirroredEdits(stream)).toMatchObject([
      { kind: "textEdit", text: "pasted" },
    ]);
  });

  it("says typing is not sent yet for a deletion made while the stream is lost", () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={peekNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    act(() => stream.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the initial picture");
    markImageComplete(image);
    fireEvent.load(image);
    fireEvent.focus(screencastControls());
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "ab",
          selectionStart: 2,
          selectionEnd: 2,
          sampleSeq: 1,
        }),
        null,
      );
    });
    const input = imeInput();
    input.focus();

    act(() => stream.emitStatus("reconnecting"));
    input.value = "";
    input.setSelectionRange(0, 0);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "deleteContentBackward",
        data: null,
      }),
    );

    expect(screen.getByText("Typing not sent yet.")).toBeTruthy();
  });

  it.each(["accepted edit", "new target"] as const)(
    "reports an incompatible relative deletion for 2 seconds, through the %s that follows",
    (recovery) => {
      vi.useFakeTimers();
      const matchMedia = window.matchMedia.bind(window);
      vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
        ...matchMedia(query),
        matches: query === "(pointer: coarse)",
      }));
      renderPeekTile(
        <BrowserPeekTile
          scope={{ kind: "epic", epicId: "epic-1" }}
          visible={hookState.visible}
          onConvertToPip={() => {}}
          onRequestNewTab={null}
          onRequestCloseTab={null}
          node={peekNode}
          completeMeans="ended"
        />,
      );
      const stream = liveStream();
      act(() => stream.emitStatus("open"));
      paintJpeg(1, [1, 2, 3]);
      const image = screencastImage();
      if (image === null) throw new Error("expected the initial picture");
      markImageComplete(image);
      fireEvent.load(image);
      fireEvent.focus(screencastControls());
      act(() => {
        stream.emit(
          { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
          null,
        );
        stream.emit(
          { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
          null,
        );
        stream.emit(
          textFieldFrame({
            text: "ab",
            selectionStart: 2,
            selectionEnd: 2,
            sampleSeq: 1,
          }),
          null,
        );
        stream.emitContinuityStatus("reconnecting", "held");
      });
      const input = imeInput();
      input.focus();
      input.value = "a";
      input.setSelectionRange(1, 1);
      fireEvent(
        input,
        new InputEvent("input", {
          bubbles: true,
          cancelable: true,
          inputType: "deleteContentBackward",
          data: null,
        }),
      );
      expect(mirroredEdits(stream)).toEqual([]);

      act(() => stream.emitStatus("open"));
      const resumeArm = stream.sentFrames.findLast(
        (frame) => frame.kind === "arm",
      );
      expect(resumeArm).toMatchObject({
        kind: "arm",
        armEpoch: 2,
        resumeField: { documentToken: "document-1", targetToken: "field-1" },
      });
      act(() => {
        stream.emit(
          { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
          null,
        );
        stream.emit(
          { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
          null,
        );
        stream.emit(
          textFieldFrame({
            text: "ab",
            selectionStart: 1,
            selectionEnd: 1,
            sampleSeq: 0,
          }),
          null,
        );
      });
      paintJpeg(2, [4, 5, 6]);
      const resumedImage = screencastImage();
      if (resumedImage === null)
        throw new Error("expected the resumed picture");
      markImageComplete(resumedImage);
      fireEvent.load(resumedImage);

      expect(
        screen.getByText("The field changed. Some typing wasn’t sent."),
      ).toBeTruthy();
      expect(mirroredEdits(stream)).toEqual([]);
      expect(input.value).toBe("ab");

      if (recovery === "accepted edit") {
        input.value = "aXb";
        input.setSelectionRange(2, 2);
        fireEvent(
          input,
          new InputEvent("input", {
            bubbles: true,
            cancelable: true,
            inputType: "insertText",
            data: "X",
          }),
        );
        expect(mirroredEdits(stream)).toMatchObject([
          { kind: "textEdit", editSeq: 1, text: "X" },
        ]);
      } else {
        act(() => {
          stream.emit(
            textFieldFrame({
              targetToken: "field-2",
              text: "other",
              selectionStart: 5,
              selectionEnd: 5,
              sampleSeq: 1,
            }),
            null,
          );
        });
      }
      act(() => {
        vi.advanceTimersByTime(1_999);
      });
      expect(
        screen.getByText("The field changed. Some typing wasn’t sent."),
      ).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(
        screen.queryByText("The field changed. Some typing wasn’t sent."),
      ).toBeNull();
    },
  );

  it("keeps the active arm usable after a stale revoke and a slow edit acknowledgement", () => {
    vi.useFakeTimers();
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }));
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={peekNode}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    act(() => stream.emitStatus("open"));
    paintJpeg(1, [1, 2, 3]);
    const image = screencastImage();
    if (image === null) throw new Error("expected the initial picture");
    markImageComplete(image);
    fireEvent.load(image);
    const controls = screencastControls();
    giveSurfaceABox(image);
    giveSurfaceABox(controls);
    fireEvent.focus(controls);
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(textFieldFrame({ sampleSeq: 1 }), null);
    });
    const input = imeInput();
    input.focus();
    physicalPrintable(input, "x", "KeyX", "x");
    expect(stream.sentFrames.some((frame) => frame.kind === "keyboard")).toBe(
      true,
    );
    act(() => {
      stream.emit(
        {
          kind: "revoked",
          hasBinaryPayload: false,
          armEpoch: 1,
          cause: "stolen",
        },
        null,
      );
      vi.advanceTimersByTime(2_000);
    });
    expect(screen.queryByText("Stale")).toBeNull();
    expect(input.disabled).toBe(false);

    clickTile(controls);
    const armTwo = stream.sentFrames.findLast((frame) => frame.kind === "arm");
    expect(armTwo).toMatchObject({ kind: "arm", armEpoch: 2 });
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 2 },
        null,
      );
      stream.emit(
        { kind: "textFieldReady", hasBinaryPayload: false, supported: true },
        null,
      );
      stream.emit(
        textFieldFrame({
          text: "x",
          selectionStart: 1,
          selectionEnd: 1,
          sampleSeq: 0,
        }),
        null,
      );
    });
    input.focus();
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("x");
    input.value = "xy";
    input.setSelectionRange(2, 2);
    fireEvent(
      input,
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "y",
      }),
    );
    const epochTwoEdit = stream.sentFrames.findLast(
      (frame) => frame.kind === "textEdit" && frame.armEpoch === 2,
    );
    if (epochTwoEdit?.kind !== "textEdit") {
      throw new Error("expected an unacknowledged second-epoch edit");
    }
    act(() => {
      stream.emit(
        {
          kind: "revoked",
          hasBinaryPayload: false,
          armEpoch: 1,
          cause: "stolen",
        },
        null,
      );
      vi.advanceTimersByTime(3_000);
    });
    const beforeClick = pointerFrames().length;
    clickTile(controls);
    expect(pointerFrames().slice(beforeClick)).toMatchObject([
      { type: "down", armEpoch: 2 },
      { type: "up", armEpoch: 2 },
    ]);
  });
});
