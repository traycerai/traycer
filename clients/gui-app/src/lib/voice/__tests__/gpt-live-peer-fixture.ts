/**
 * A peer and its data channel as the live engine drives them, without a
 * browser: the vendor's events are pushed by hand, and every step of the
 * handshake resolves at once unless a test replaces it.
 */
import { vi, type Mock } from "vitest";
import type { GptLiveDataChannel, GptLivePeer } from "../gpt-live-engine";

export interface FakeChannel extends GptLiveDataChannel {
  readyState: RTCDataChannelState;
  send: Mock<(data: string) => void>;
}

export interface FakePeer extends GptLivePeer {
  iceGatheringState: RTCIceGatheringState;
  connectionState: RTCPeerConnectionState;
  setRemoteDescription: Mock<() => Promise<void>>;
  close: Mock<() => void>;
}

export function fakeGptLivePeer() {
  const channel: FakeChannel = {
    readyState: "open",
    send: vi.fn<(data: string) => void>(),
    onmessage: null,
    onclose: null,
  };
  /** Resolves once the vendor's answer is being installed. */
  const answered = Promise.withResolvers<void>();
  const iceListeners = new Set<() => void>();
  const peer: FakePeer = {
    iceGatheringState: "complete",
    connectionState: "connected",
    localDescription: { sdp: "local-offer" },
    ontrack: null,
    onconnectionstatechange: null,
    createDataChannel: () => channel,
    addTrack: () => undefined,
    createOffer: () => Promise.resolve({ type: "offer", sdp: "raw-offer" }),
    setLocalDescription: () => Promise.resolve(),
    setRemoteDescription: vi.fn<() => Promise<void>>(() => {
      answered.resolve();
      return Promise.resolve();
    }),
    addEventListener: (_type, listener) => {
      iceListeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      iceListeners.delete(listener);
    },
    close: vi.fn<() => void>(),
  };
  const push = (event: Record<string, unknown>): void => {
    channel.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify(event) }),
    );
  };
  return { channel, peer, push, answered: answered.promise, iceListeners };
}
