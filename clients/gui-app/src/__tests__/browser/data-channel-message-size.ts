import {
  createBrowserMediaPeer,
  type MediaDataChannel,
} from "@/lib/browser-view/tiles/webrtc-media-registry";

/**
 * The app's real peer (`createBrowserMediaPeer`) answering an offer from a
 * plain `RTCPeerConnection` in the same page, with the input channel opened by
 * the offerer as the host does. The spec reads what the adapter's `send` does
 * at and over the negotiated `maxMessageSize`.
 */

interface DataChannelMessageSizeProbe {
  /** Connects the pair; resolves with the offerer's `sctp.maxMessageSize`. */
  readonly open: () => Promise<number>;
  /** Sends `euros` three-byte characters then `ascii` one-byte ones. */
  readonly send: (euros: number, ascii: number) => string | null;
  /** The adapter's own view of the channel the app sends on. */
  readonly adapterOpen: () => boolean;
  /** The offerer's end of the same channel. */
  readonly offererState: () => RTCDataChannelState;
}

declare global {
  interface Window {
    __dataChannelMessageSize?: DataChannelMessageSizeProbe;
  }
}

const offerer = new RTCPeerConnection();
const offererChannel = offerer.createDataChannel("input-reliable");
let adapted: MediaDataChannel | null = null;
const channelOpen = Promise.withResolvers<void>();

const params = new URLSearchParams(window.location.search);
const maxMessageSizeParam = params.get("maxMessageSize");
const negotiatedCap =
  maxMessageSizeParam === null ? null : Number(maxMessageSizeParam);

function capSdpMaxMessageSize(sdp: string, cap: number | null): string {
  if (cap === null) return sdp;
  const line = `a=max-message-size:${String(cap)}`;
  if (/^a=max-message-size:\d+/m.test(sdp)) {
    return sdp.replace(/^a=max-message-size:\d+/m, line);
  }
  return sdp.replace(/(m=application [^\r\n]+\r?\n)/, `$1${line}\r\n`);
}

// `?engine=lenient` stands in for both phones as the rig measured them (A8,
// Android WebView Chrome/133 and iOS WKWebView): a send over the limit
// returns normally, then the channel fails asynchronously and closes.
if (params.get("engine") === "lenient") {
  const original: unknown = Reflect.get(RTCDataChannel.prototype, "send");
  if (typeof original !== "function") throw new Error("no send to wrap");
  RTCDataChannel.prototype.send = function (
    this: RTCDataChannel,
    data: string | Blob | ArrayBuffer | ArrayBufferView<ArrayBuffer>,
  ): void {
    const limit = offerer.sctp?.maxMessageSize ?? Number.POSITIVE_INFINITY;
    if (
      typeof data !== "string" ||
      new TextEncoder().encode(data).byteLength <= limit
    ) {
      Reflect.apply(original, this, [data]);
      return;
    }
    setTimeout(() => this.close(), 0);
  };
}

const peer = createBrowserMediaPeer(
  {
    onLocalIceCandidate: (candidate) => {
      void offerer.addIceCandidate(candidate);
    },
    onIceGatheringComplete: () => undefined,
    onStream: () => undefined,
    onConnected: () => undefined,
    onDataChannel: (channel) => {
      adapted = channel;
      const checkOpen = (): void => {
        if (!channel.isOpen()) return;
        channel.onStateChange = null;
        channelOpen.resolve();
      };
      channel.onStateChange = checkOpen;
      checkOpen();
    },
    onFailure: (reason) => {
      throw new Error(`peer failed: ${reason}`);
    },
  },
  [],
);

offerer.addEventListener("icecandidate", (event) => {
  if (event.candidate === null) return;
  void peer.addRemoteCandidate({
    candidate: event.candidate.candidate,
    sdpMid: event.candidate.sdpMid,
    sdpMLineIndex: event.candidate.sdpMLineIndex,
  });
});

window.__dataChannelMessageSize = {
  open: async () => {
    await offerer.setLocalDescription(await offerer.createOffer());
    const sdp = offerer.localDescription?.sdp;
    if (sdp === undefined) throw new Error("no offer");
    const answer = await peer.answerOffer(
      capSdpMaxMessageSize(sdp, negotiatedCap),
      null,
    );
    await offerer.setRemoteDescription({
      type: "answer",
      sdp: capSdpMaxMessageSize(answer, negotiatedCap),
    });
    await channelOpen.promise;
    if (offerer.sctp === null) throw new Error("no SCTP transport");
    return offerer.sctp.maxMessageSize;
  },
  send: (euros, ascii) => {
    if (adapted === null) throw new Error("no channel yet");
    try {
      adapted.send("€".repeat(euros) + "x".repeat(ascii));
      return null;
    } catch (error) {
      return error instanceof Error ? error.name : String(error);
    }
  },
  adapterOpen: () => adapted?.isOpen() === true,
  offererState: () => offererChannel.readyState,
};
