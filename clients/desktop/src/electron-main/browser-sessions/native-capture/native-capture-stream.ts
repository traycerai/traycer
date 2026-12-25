import {
  NATIVE_CAPTURE_OPEN_METHOD,
  NATIVE_CAPTURE_FIELD_MIRROR_MINOR,
  NATIVE_CAPTURE_TOUCH_GESTURES_MINOR,
  NATIVE_CAPTURE_VIDEO_HELPER_MAX_BINDING_NAME_LENGTH,
  NATIVE_CAPTURE_VIDEO_HELPER_MAX_BINDING_PAYLOAD_LENGTH,
  NATIVE_CAPTURE_VIDEO_HELPER_MAX_ERROR_LENGTH,
  NATIVE_CAPTURE_VIDEO_HELPER_MAX_REASON_LENGTH,
  NATIVE_CAPTURE_VIDEO_HELPER_MINOR,
  nativeCaptureServerFrameSchema,
  type NativeCaptureTouchGestureReport,
} from "@traycer/protocol/host/browser/native-capture";
import type { DesktopMainStreamRpcRegistry } from "@traycer/protocol/host/desktop-main-streams";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { StreamCloseReason } from "@traycer-clients/shared/host-transport/i-stream-session";
import { log } from "../../app/logger";
import type {
  NativeCaptureStart,
  NativeCaptureStream,
  NativeCaptureStreamHandlers,
} from "./native-capture-coordinator";

/**
 * Fatal codes the host ends a generation with on purpose: a stop (which may
 * reach this stream before `stopNativeCapture` does on the sessions stream),
 * the drop after this side reported a stop, and a refused open (a stale
 * generation or token). The host restarts on its own when it still wants a
 * picture, so a report would only double the restart.
 */
const DELIBERATE_HOST_END_CODES: ReadonlySet<string> = new Set([
  "NATIVE_CAPTURE_STOPPED",
  "UNAUTHORIZED",
]);

function endedInFailure(reason: StreamCloseReason | null): boolean {
  if (reason === null || reason.kind === "caller") return false;
  return !DELIBERATE_HOST_END_CODES.has(reason.details.code);
}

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
  wsStreamClient: IHostStreamClient<DesktopMainStreamRpcRegistry>,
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
    if (frame.kind === "setTextFieldObservation") {
      const version = session.getNegotiatedSchemaVersion();
      if (
        version?.major === 1 &&
        version.minor >= NATIVE_CAPTURE_FIELD_MIRROR_MINOR
      )
        handlers.onTextFieldObservation?.(
          frame.enabled,
          frame.observationGeneration,
        );
      return;
    }
    if (
      frame.kind === "videoHelperOpen" ||
      frame.kind === "videoHelperCdpSend" ||
      frame.kind === "videoHelperRepaint" ||
      frame.kind === "videoHelperClose"
    ) {
      const version = session.getNegotiatedSchemaVersion();
      if (
        version?.major !== 1 ||
        version.minor < NATIVE_CAPTURE_VIDEO_HELPER_MINOR
      )
        return;
      if (frame.kind === "videoHelperOpen") {
        handlers.onVideoHelperOpen?.(frame.helperId, frame.url);
      } else if (frame.kind === "videoHelperCdpSend") {
        handlers.onVideoHelperCdpSend?.(
          frame.helperId,
          frame.callId,
          frame.method,
          frame.params,
        );
      } else if (frame.kind === "videoHelperRepaint") {
        handlers.onVideoHelperRepaint?.(frame.helperId);
      } else {
        handlers.onVideoHelperClose?.(frame.helperId);
      }
      return;
    }
    if (frame.kind !== "configure") return;
    handlers.onConfigure({
      quality: frame.quality,
      maxFramesPerSecond: frame.maxFramesPerSecond,
      maxWidth: frame.maxWidth,
      maxHeight: frame.maxHeight,
    });
  });
  let opened = false;
  session.onStatusChange((status, reason) => {
    if (status === "open") {
      if (ended || opened) return;
      opened = true;
      const version = session.getNegotiatedSchemaVersion();
      if (version?.major === 1 && version.minor >= 1)
        handlers.onTextFocusEnabled?.();
      if (
        version?.major === 1 &&
        version.minor >= NATIVE_CAPTURE_FIELD_MIRROR_MINOR
      )
        handlers.onTextFieldEnabled?.();
      if (
        version?.major === 1 &&
        version.minor >= NATIVE_CAPTURE_TOUCH_GESTURES_MINOR
      )
        handlers.onTouchGesturesEnabled?.();
      handlers.onOpened();
      return;
    }
    if (status === "reconnecting") {
      end(true);
      return;
    }
    if (status === "closed") end(endedInFailure(reason));
  });
  return {
    sendFrame: (header, jpeg) => {
      if (ended) return;
      session.sendClientFrame(
        { kind: "frame", hasBinaryPayload: true, ...header },
        jpeg,
      );
    },
    sendTextFocusReady: (supported) => {
      const version = session.getNegotiatedSchemaVersion();
      if (ended || version?.major !== 1 || version.minor < 1) return;
      session.sendClientFrame(
        {
          kind: "textFocusReady",
          hasBinaryPayload: false,
          captureGeneration: start.captureGeneration,
          supported,
        },
        null,
      );
    },
    sendTextFocus: (observation) => {
      const version = session.getNegotiatedSchemaVersion();
      if (ended || version?.major !== 1 || version.minor < 1) return;
      session.sendClientFrame(
        {
          kind: "textFocus",
          hasBinaryPayload: false,
          captureGeneration: start.captureGeneration,
          observation,
        },
        null,
      );
    },
    sendTextFieldReady: (supported) => {
      const version = session.getNegotiatedSchemaVersion();
      if (
        ended ||
        version?.major !== 1 ||
        version.minor < NATIVE_CAPTURE_FIELD_MIRROR_MINOR
      )
        return;
      session.sendClientFrame(
        {
          kind: "textFieldReady",
          hasBinaryPayload: false,
          captureGeneration: start.captureGeneration,
          supported,
        },
        null,
      );
    },
    sendTextField: (sample, observationGeneration) => {
      const version = session.getNegotiatedSchemaVersion();
      if (
        ended ||
        version?.major !== 1 ||
        version.minor < NATIVE_CAPTURE_FIELD_MIRROR_MINOR
      )
        return;
      session.sendClientFrame(
        {
          kind: "textField",
          hasBinaryPayload: false,
          captureGeneration: start.captureGeneration,
          observationGeneration,
          ...sample,
        },
        null,
      );
    },
    sendPageScale: (navigationGeneration, pageScaleFactor) => {
      const version = session.getNegotiatedSchemaVersion();
      if (
        ended ||
        version?.major !== 1 ||
        version.minor < NATIVE_CAPTURE_TOUCH_GESTURES_MINOR
      )
        return;
      session.sendClientFrame(
        {
          kind: "pageScale",
          hasBinaryPayload: false,
          captureGeneration: start.captureGeneration,
          navigationGeneration,
          pageScaleFactor,
        },
        null,
      );
    },
    sendTouchGesture: (
      navigationGeneration,
      report: NativeCaptureTouchGestureReport,
    ) => {
      const version = session.getNegotiatedSchemaVersion();
      if (
        ended ||
        version?.major !== 1 ||
        version.minor < NATIVE_CAPTURE_TOUCH_GESTURES_MINOR
      )
        return;
      session.sendClientFrame(
        {
          kind: "touchGesture",
          hasBinaryPayload: false,
          captureGeneration: start.captureGeneration,
          navigationGeneration,
          report,
        },
        null,
      );
    },
    sendTouchGlide: (navigationGeneration, active) => {
      const version = session.getNegotiatedSchemaVersion();
      if (
        ended ||
        version?.major !== 1 ||
        version.minor < NATIVE_CAPTURE_TOUCH_GESTURES_MINOR
      )
        return;
      session.sendClientFrame(
        {
          kind: "touchGlide",
          hasBinaryPayload: false,
          captureGeneration: start.captureGeneration,
          navigationGeneration,
          active,
        },
        null,
      );
    },
    sendTapSettled: (navigationGeneration) => {
      const version = session.getNegotiatedSchemaVersion();
      if (
        ended ||
        version?.major !== 1 ||
        version.minor < NATIVE_CAPTURE_TOUCH_GESTURES_MINOR
      )
        return;
      session.sendClientFrame(
        {
          kind: "tapSettled",
          hasBinaryPayload: false,
          captureGeneration: start.captureGeneration,
          navigationGeneration,
        },
        null,
      );
    },
    sendVideoHelperOpened: (helperId, ok, error) => {
      const version = session.getNegotiatedSchemaVersion();
      if (
        ended ||
        version?.major !== 1 ||
        version.minor < NATIVE_CAPTURE_VIDEO_HELPER_MINOR
      )
        return;
      session.sendClientFrame(
        {
          kind: "videoHelperOpened",
          hasBinaryPayload: false,
          captureGeneration: start.captureGeneration,
          helperId,
          ok,
          error:
            error === null
              ? null
              : error.slice(0, NATIVE_CAPTURE_VIDEO_HELPER_MAX_ERROR_LENGTH),
        },
        null,
      );
    },
    sendVideoHelperCdpResult: (helperId, callId, ok, result, error) => {
      const version = session.getNegotiatedSchemaVersion();
      if (
        ended ||
        version?.major !== 1 ||
        version.minor < NATIVE_CAPTURE_VIDEO_HELPER_MINOR
      )
        return;
      session.sendClientFrame(
        {
          kind: "videoHelperCdpResult",
          hasBinaryPayload: false,
          captureGeneration: start.captureGeneration,
          helperId,
          callId,
          ok,
          result: result === undefined ? null : result,
          error:
            error === null
              ? null
              : error.slice(0, NATIVE_CAPTURE_VIDEO_HELPER_MAX_ERROR_LENGTH),
        },
        null,
      );
    },
    sendVideoHelperCdpEvent: (helperId, method, params) => {
      const version = session.getNegotiatedSchemaVersion();
      if (
        ended ||
        version?.major !== 1 ||
        version.minor < NATIVE_CAPTURE_VIDEO_HELPER_MINOR
      )
        return;
      // The host ends the capture on a frame its schema refuses, stills
      // included. An event it cannot carry is dropped here instead.
      if (
        params.name.length === 0 ||
        params.name.length >
          NATIVE_CAPTURE_VIDEO_HELPER_MAX_BINDING_NAME_LENGTH ||
        params.payload.length >
          NATIVE_CAPTURE_VIDEO_HELPER_MAX_BINDING_PAYLOAD_LENGTH
      )
        return;
      session.sendClientFrame(
        {
          kind: "videoHelperCdpEvent",
          hasBinaryPayload: false,
          captureGeneration: start.captureGeneration,
          helperId,
          method,
          params,
        },
        null,
      );
    },
    sendVideoHelperClosed: (helperId, reason) => {
      const version = session.getNegotiatedSchemaVersion();
      if (
        ended ||
        version?.major !== 1 ||
        version.minor < NATIVE_CAPTURE_VIDEO_HELPER_MINOR
      )
        return;
      session.sendClientFrame(
        {
          kind: "videoHelperClosed",
          hasBinaryPayload: false,
          captureGeneration: start.captureGeneration,
          helperId,
          reason: reason.slice(
            0,
            NATIVE_CAPTURE_VIDEO_HELPER_MAX_REASON_LENGTH,
          ),
        },
        null,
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
