/**
 * `nativeCapture.open@1.0` - the binary JPEG frames of one desktop-app tab,
 * from the desktop that holds its native binding to the host that fans them
 * out as ordinary `browser.screencast` frames.
 *
 * Local link only. The host starts and stops a capture over
 * `browser.sessions@2.3` (`startNativeCapture` / `stopNativeCapture`); the
 * desktop answers a start by opening ONE stream for exactly that
 * `(registrationId, captureGeneration)`, presenting the `captureToken` the
 * start carried. The host admits it only from the attested local subscriber
 * that holds the binding and only for the binding's current generation, and
 * refuses anything else with a per-stream FATAL.
 *
 * Frames:
 *  - `frame` (client): one JPEG in the binary payload, at most
 *    `NATIVE_CAPTURE_MAX_FRAME_BYTES`, with the same logical CSS geometry a
 *    `browser.screencast` frame carries, so remote input stays correlated to
 *    the frame it was aimed at.
 *  - `drawState` (client): whether the source is drawing. Sent on every
 *    change, and again every `NATIVE_CAPTURE_HEARTBEAT_INTERVAL_MS` in which
 *    no frame went out: that repetition is the heartbeat which tells an idle
 *    page (input works) from a screen that cannot draw (input refused).
 *  - `ack` (server): the host has taken that frame off the producer queue. At
 *    most `NATIVE_CAPTURE_MAX_FRAMES_IN_FLIGHT` frames are unacknowledged;
 *    beyond that the producer keeps only its newest pending frame, so its
 *    queue is bounded and a stalled host costs one frame of memory.
 *  - `configure` (server): new encoder bounds for the same generation.
 *
 * Not chunk-forbidden: a full-size JPEG spans several mux chunks, and the
 * stream never leaves the machine, so no QoS list names it either.
 *
 * A new method name, absent from every host shipped before it, so a desktop
 * whose host does not advertise it has no native capture to offer; and the
 * host only starts one on a binding that declared `nativeCapture`.
 */
import { z } from "zod";
import { browserDocumentTextFocusSchema } from "./document-observer";
import {
  browserFieldRectSchema,
  browserFieldReaderSampleSchema,
} from "./field-reader";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  browserScreencastMetadataSchema,
  nativeCaptureParamsSchema,
} from "@traycer/protocol/host/browser/contracts";
import { browserViewportGeometrySchema } from "@traycer/protocol/host/browser/viewport";

export const NATIVE_CAPTURE_OPEN_METHOD = "nativeCapture.open";

/** Unacknowledged frames a producer may have outstanding. */
export const NATIVE_CAPTURE_MAX_FRAMES_IN_FLIGHT = 2;

/** How often a drawing producer with no new frame repeats `drawState`. */
export const NATIVE_CAPTURE_HEARTBEAT_INTERVAL_MS = 1_000;

const captureGenerationSchema = lazySchema(() =>
  z.number().int().nonnegative(),
);

export const nativeCaptureOpenRequestSchema = lazySchema(() =>
  z
    .object({
      sessionId: z.string(),
      tabId: z.string(),
      registrationId: z.string(),
      captureGeneration: captureGenerationSchema,
      captureToken: z.string().min(16).max(256),
    })
    .strict(),
);
export type NativeCaptureOpenRequest = z.infer<
  typeof nativeCaptureOpenRequestSchema
>;

const nativeCaptureFrameSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("frame"),
      hasBinaryPayload: z.literal(true),
      captureGeneration: captureGenerationSchema,
      /** From 0 within the generation, one more per frame sent. */
      sequence: z.number().int().nonnegative(),
      metadata: browserScreencastMetadataSchema,
      /** The CSS layout viewport the frame was drawn at. */
      logicalViewport: browserViewportGeometrySchema,
      /**
       * Two frames of the generation with the same value show the same
       * top-level document. A cross-document navigation of the top frame
       * (a reload, history, a back-forward cache restore) changes it; a
       * same-document one (a hash or `pushState`) does not.
       */
      navigationGeneration: z.number().int().nonnegative(),
      /**
       * Two frames of the generation with the same value map input the same
       * way: same navigation generation, and the same CSS viewport size,
       * `offsetTop` scaled to it, `pageScaleFactor` and scroll offsets as the
       * frame before. A repaint in place keeps it; a scroll, zoom, resize or
       * navigation changes it, and a view moved away and back gets a new one.
       */
      viewGeneration: z.number().int().nonnegative(),
    })
    .strict(),
);

const nativeCaptureDrawStateFrameSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("drawState"),
      hasBinaryPayload: z.literal(false),
      captureGeneration: captureGenerationSchema,
      state: z.enum(["drawing", "blocked"]),
      /** The newest frame sent in this generation, or `null` before the first. */
      lastSequence: z.number().int().nonnegative().nullable(),
    })
    .strict(),
);

export const nativeCaptureClientFrameV10Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    nativeCaptureFrameSchema,
    nativeCaptureDrawStateFrameSchema,
  ]),
);
const nativeCaptureTextFocusReadyFrameSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("textFocusReady"),
      hasBinaryPayload: z.literal(false),
      captureGeneration: captureGenerationSchema,
      supported: z.boolean(),
    })
    .strict(),
);

const nativeCaptureTextFocusFrameSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("textFocus"),
      hasBinaryPayload: z.literal(false),
      captureGeneration: captureGenerationSchema,
      observation: browserDocumentTextFocusSchema
        .extend({
          executionContextId: z.number().int().positive(),
        })
        .strict()
        .nullable(),
    })
    .strict(),
);

export const nativeCaptureClientFrameV11Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    nativeCaptureFrameSchema,
    nativeCaptureDrawStateFrameSchema,
    nativeCaptureTextFocusReadyFrameSchema,
    nativeCaptureTextFocusFrameSchema,
  ]),
);

export const nativeCaptureClientFrameV12Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...nativeCaptureClientFrameV11Schema.options,
    z
      .object({
        kind: z.literal("textFieldReady"),
        hasBinaryPayload: z.literal(false),
        captureGeneration: captureGenerationSchema,
        supported: z.boolean(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("textField"),
        hasBinaryPayload: z.literal(false),
        captureGeneration: captureGenerationSchema,
        observationGeneration: z.number().int().positive(),
        ...browserFieldReaderSampleSchema.shape,
      })
      .strict(),
  ]),
);
export type NativeCaptureClientFrameV12 = z.infer<
  typeof nativeCaptureClientFrameV12Schema
>;

export const nativeCaptureTouchGestureReportSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("touchContextMenu"),
        menu: z
          .object({
            target: z.enum(["link", "image", "text", "editable"]),
            href: z.string().nullable(),
            linkText: z.string().nullable(),
            src: z.string().nullable(),
            rect: browserFieldRectSchema,
          })
          .strict()
          .nullable(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("touchSelection"),
        selection: z
          .object({
            start: browserFieldRectSchema,
            end: browserFieldRectSchema,
            editable: z.boolean(),
          })
          .strict()
          .nullable(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("touchDrag"),
        drag: z
          .object({
            phase: z.enum(["start", "move", "end"]),
            target: z.enum(["link", "image"]),
            label: z.string().nullable(),
            src: z.string().nullable(),
            x: z.number(),
            y: z.number(),
          })
          .strict(),
      })
      .strict(),
  ]),
);
export type NativeCaptureTouchGestureReport = z.infer<
  typeof nativeCaptureTouchGestureReportSchema
>;

const videoHelperIdSchema = lazySchema(() => z.string().min(1).max(128));
export const NATIVE_CAPTURE_VIDEO_HELPER_MAX_ERROR_LENGTH = 512;
export const NATIVE_CAPTURE_VIDEO_HELPER_MAX_REASON_LENGTH = 256;
export const NATIVE_CAPTURE_VIDEO_HELPER_MAX_BINDING_NAME_LENGTH = 128;
export const NATIVE_CAPTURE_VIDEO_HELPER_MAX_BINDING_PAYLOAD_LENGTH = 65_536;

export const nativeCaptureVideoHelperCdpMethodSchema = lazySchema(() =>
  z.enum(["Runtime.evaluate", "Runtime.enable", "Runtime.addBinding"]),
);
export type NativeCaptureVideoHelperCdpMethod = z.infer<
  typeof nativeCaptureVideoHelperCdpMethodSchema
>;

export const nativeCaptureClientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...nativeCaptureClientFrameV12Schema.options,
    z
      .object({
        kind: z.literal("pageScale"),
        hasBinaryPayload: z.literal(false),
        captureGeneration: captureGenerationSchema,
        navigationGeneration: z.number().int().nonnegative(),
        pageScaleFactor: z.number().positive(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("touchGesture"),
        hasBinaryPayload: z.literal(false),
        captureGeneration: captureGenerationSchema,
        navigationGeneration: z.number().int().nonnegative(),
        report: nativeCaptureTouchGestureReportSchema,
      })
      .strict(),
    z
      .object({
        kind: z.literal("touchGlide"),
        hasBinaryPayload: z.literal(false),
        captureGeneration: captureGenerationSchema,
        navigationGeneration: z.number().int().nonnegative(),
        active: z.boolean(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("tapSettled"),
        hasBinaryPayload: z.literal(false),
        captureGeneration: captureGenerationSchema,
        navigationGeneration: z.number().int().nonnegative(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("videoHelperOpened"),
        hasBinaryPayload: z.literal(false),
        captureGeneration: captureGenerationSchema,
        helperId: videoHelperIdSchema,
        ok: z.boolean(),
        error: z
          .string()
          .max(NATIVE_CAPTURE_VIDEO_HELPER_MAX_ERROR_LENGTH)
          .nullable(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("videoHelperCdpResult"),
        hasBinaryPayload: z.literal(false),
        captureGeneration: captureGenerationSchema,
        helperId: videoHelperIdSchema,
        callId: z.number().int().positive(),
        ok: z.boolean(),
        result: z.unknown(),
        error: z
          .string()
          .max(NATIVE_CAPTURE_VIDEO_HELPER_MAX_ERROR_LENGTH)
          .nullable(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("videoHelperCdpEvent"),
        hasBinaryPayload: z.literal(false),
        captureGeneration: captureGenerationSchema,
        helperId: videoHelperIdSchema,
        method: z.literal("Runtime.bindingCalled"),
        params: z
          .object({
            name: z
              .string()
              .min(1)
              .max(NATIVE_CAPTURE_VIDEO_HELPER_MAX_BINDING_NAME_LENGTH),
            payload: z
              .string()
              .max(NATIVE_CAPTURE_VIDEO_HELPER_MAX_BINDING_PAYLOAD_LENGTH),
          })
          .strict(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("videoHelperClosed"),
        hasBinaryPayload: z.literal(false),
        captureGeneration: captureGenerationSchema,
        helperId: videoHelperIdSchema,
        reason: z.string().max(NATIVE_CAPTURE_VIDEO_HELPER_MAX_REASON_LENGTH),
      })
      .strict(),
  ]),
);
export type NativeCaptureClientFrame = z.infer<
  typeof nativeCaptureClientFrameSchema
>;

export const nativeCaptureServerFrameV11Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("ack"),
        hasBinaryPayload: z.literal(false),
        sequence: z.number().int().nonnegative(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("configure"),
        hasBinaryPayload: z.literal(false),
        ...nativeCaptureParamsSchema.shape,
      })
      .strict(),
  ]),
);
export const nativeCaptureServerFrameV12Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...nativeCaptureServerFrameV11Schema.options,
    z
      .object({
        kind: z.literal("setTextFieldObservation"),
        hasBinaryPayload: z.literal(false),
        enabled: z.boolean(),
        observationGeneration: z.number().int().positive(),
      })
      .strict(),
  ]),
);
export const nativeCaptureServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...nativeCaptureServerFrameV12Schema.options,
    z
      .object({
        kind: z.literal("videoHelperOpen"),
        hasBinaryPayload: z.literal(false),
        helperId: videoHelperIdSchema,
        url: z.string().min(1).max(512),
      })
      .strict(),
    z
      .object({
        kind: z.literal("videoHelperCdpSend"),
        hasBinaryPayload: z.literal(false),
        helperId: videoHelperIdSchema,
        callId: z.number().int().positive(),
        method: nativeCaptureVideoHelperCdpMethodSchema,
        params: z.record(z.string(), z.unknown()),
      })
      .strict(),
    z
      .object({
        kind: z.literal("videoHelperRepaint"),
        hasBinaryPayload: z.literal(false),
        helperId: videoHelperIdSchema,
      })
      .strict(),
    z
      .object({
        kind: z.literal("videoHelperClose"),
        hasBinaryPayload: z.literal(false),
        helperId: videoHelperIdSchema,
      })
      .strict(),
  ]),
);
export type NativeCaptureServerFrame = z.infer<
  typeof nativeCaptureServerFrameSchema
>;

export const nativeCaptureOpenV10 = defineStreamRpcContract({
  method: NATIVE_CAPTURE_OPEN_METHOD,
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: nativeCaptureOpenRequestSchema,
  serverFrameSchema: nativeCaptureServerFrameV11Schema,
  clientFrameSchema: nativeCaptureClientFrameV10Schema,
});

export const nativeCaptureOpenV11 = defineStreamRpcContract({
  method: NATIVE_CAPTURE_OPEN_METHOD,
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: nativeCaptureOpenRequestSchema,
  serverFrameSchema: nativeCaptureServerFrameV11Schema,
  clientFrameSchema: nativeCaptureClientFrameV11Schema,
});

export type NativeCaptureFocusObservation = NonNullable<
  Extract<NativeCaptureClientFrame, { kind: "textFocus" }>["observation"]
>;

export const NATIVE_CAPTURE_FIELD_MIRROR_MINOR = 2;
export const nativeCaptureOpenV12 = defineStreamRpcContract({
  method: NATIVE_CAPTURE_OPEN_METHOD,
  schemaVersion: {
    major: 1,
    minor: NATIVE_CAPTURE_FIELD_MIRROR_MINOR,
  } as const,
  openRequestSchema: nativeCaptureOpenRequestSchema,
  serverFrameSchema: nativeCaptureServerFrameV12Schema,
  clientFrameSchema: nativeCaptureClientFrameV12Schema,
});

export const NATIVE_CAPTURE_TOUCH_GESTURES_MINOR = 3;
export const NATIVE_CAPTURE_VIDEO_HELPER_MINOR = 3;
export const nativeCaptureOpenV13 = defineStreamRpcContract({
  method: NATIVE_CAPTURE_OPEN_METHOD,
  schemaVersion: {
    major: 1,
    minor: NATIVE_CAPTURE_TOUCH_GESTURES_MINOR,
  } as const,
  openRequestSchema: nativeCaptureOpenRequestSchema,
  serverFrameSchema: nativeCaptureServerFrameSchema,
  clientFrameSchema: nativeCaptureClientFrameSchema,
});
