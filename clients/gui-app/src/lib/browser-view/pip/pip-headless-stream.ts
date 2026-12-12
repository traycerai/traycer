import type { BrowserScreencastServerFrame } from "@traycer/protocol/host/browser/contracts";
import { BrowserScreencastStreamClient } from "@traycer-clients/shared/host-transport/browser-screencast-stream-client";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";

export const PIP_HEADLESS_MAX_WIDTH = 480;
export const PIP_HEADLESS_MAX_HEIGHT = 360;
export const PIP_HEADLESS_QUALITY = 50;

interface PipHeadlessStreamHandle {
  close(): void;
}

/**
 * Same transport as the peek tile, without visibility registration, input
 * arming, or tile-open resume. A mirror has nothing to wait for, so it acks
 * on arrival rather than after paint.
 */
export function openPipHeadlessStream(input: {
  readonly client: IHostStreamClient<HostStreamRpcRegistry>;
  readonly epicId: string;
  readonly sessionId: string;
  readonly tabId: string;
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly quality: number;
  readonly onFrame: (
    frame: BrowserScreencastServerFrame,
    jpegBytes: Uint8Array | null,
  ) => void;
  /** Whether the stream has ended for good, on every change of its status. */
  readonly onStopped: (stopped: boolean) => void;
}): PipHeadlessStreamHandle {
  const stream = new BrowserScreencastStreamClient({
    wsStreamClient: input.client,
    // Epic-scoped like the fleet that opens it - see `pip-epic-sessions`.
    scope: { kind: "epic", epicId: input.epicId },
    sessionId: input.sessionId,
    tabId: input.tabId,
    viewerId: null,
    maxWidth: input.maxWidth,
    maxHeight: input.maxHeight,
    quality: input.quality,
    format: "jpeg",
    role: "pip",
    // A mirror of a tab some tile is already showing, never the viewer an
    // open was made for; the tile presents the token.
    handoffToken: null,
    callbacks: {
      onServerFrame: (frame, jpegBytes) => {
        // Answered before anything else: the host times this reply, so any
        // work in between is measured as link latency - and a mirror that
        // never answers reads as a dead link.
        if (frame.kind === "rttProbe") {
          stream.sendClientFrame({
            kind: "rttProbeAck",
            hasBinaryPayload: false,
            probeId: frame.probeId,
          });
          return;
        }
        input.onFrame(frame, jpegBytes);
        if (frame.kind === "complete" || frame.kind === "failed") {
          input.onStopped(true);
        }
        if (frame.kind !== "frame") return;
        stream.sendClientFrame({
          kind: "ack",
          hasBinaryPayload: false,
          sequence: frame.sequence,
        });
      },
      onConnectionStatus: (status, _reason, _retryCause, continuity) => {
        if (status === "closed") input.onStopped(true);
        else if (status === "open" && continuity !== "continued") {
          input.onStopped(false);
        }
      },
    },
  });
  return {
    close: () => {
      stream.close();
    },
  };
}
