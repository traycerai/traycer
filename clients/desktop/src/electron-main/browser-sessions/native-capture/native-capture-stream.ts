import {
  NATIVE_CAPTURE_OPEN_METHOD,
  nativeCaptureServerFrameSchema,
} from "@traycer/protocol/host/browser/native-capture";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import { log } from "../../app/logger";
import type {
  NativeCaptureStart,
  NativeCaptureStream,
  NativeCaptureStreamHandlers,
} from "./native-capture-coordinator";

/**
 * One generation's `nativeCapture.open`, on the same local connection as the
 * `browser.sessions` stream that started it.
 *
 * It lives exactly one socket. A stream session re-sends its open request on
 * every reconnect, and a reconnect re-opening a generation the host has moved
 * past is refused anyway - so the first `reconnecting` ends it here instead,
 * and the host starts a new generation once it has the desktop back.
 */
export function openNativeCaptureStream(
  wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>,
  start: NativeCaptureStart,
  handlers: NativeCaptureStreamHandlers,
): NativeCaptureStream {
  const session = wsStreamClient.subscribe(NATIVE_CAPTURE_OPEN_METHOD, {
    sessionId: start.sessionId,
    tabId: start.tabId,
    registrationId: start.registrationId,
    captureGeneration: start.captureGeneration,
    captureToken: start.captureToken,
  });
  let ended = false;
  const end = (failed: boolean): void => {
    if (ended) return;
    ended = true;
    session.close();
    handlers.onEnded(failed);
  };
  session.onServerFrame((envelope) => {
    if (ended) return;
    const parsed = nativeCaptureServerFrameSchema.safeParse(envelope);
    if (!parsed.success) {
      log.warn("[native-capture] dropped an unreadable host frame", {
        kind: typeof envelope.kind === "string" ? envelope.kind : null,
      });
      return;
    }
    const frame = parsed.data;
    if (frame.kind === "ack") {
      handlers.onAck(frame.sequence);
      return;
    }
    handlers.onConfigure({
      quality: frame.quality,
      maxFramesPerSecond: frame.maxFramesPerSecond,
      maxWidth: frame.maxWidth,
      maxHeight: frame.maxHeight,
    });
  });
  session.onStatusChange((status, reason) => {
    if (status === "reconnecting") {
      end(true);
      return;
    }
    if (status === "closed") end(reason?.kind !== "caller");
  });
  return {
    sendFrame: (header, jpeg) => {
      if (ended) return;
      session.sendClientFrame(
        { kind: "frame", hasBinaryPayload: true, ...header },
        jpeg,
      );
    },
    sendDrawState: (report) => {
      if (ended) return;
      session.sendClientFrame(
        { kind: "drawState", hasBinaryPayload: false, ...report },
        null,
      );
    },
    close: () => {
      if (ended) return;
      ended = true;
      session.close();
    },
  };
}
