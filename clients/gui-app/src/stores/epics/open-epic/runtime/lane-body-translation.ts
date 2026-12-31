/**
 * `artifact.subscribe@1.0`'s body events in the rooms replica's vocabulary.
 *
 * Like `lane-control-translation.ts`, translate at the wire boundary so both
 * arms share the replica, body tier, lease policy and accounting.
 *
 * ## The key changes meaning, and that is the point
 *
 * `EpicRoomEvent.artifactRoomId` is the body tier’s document key. On `@1` a
 * room can hold many artifacts. `artifact.subscribe` has no rooms and uses the
 * artifact id instead.
 *
 * ## What does NOT translate
 *
 * `stale-authority-epoch` invalidates the whole epic. Return a distinct outcome
 * for `requestReplacement` so the caller cannot mistake it for one unavailable
 * tile.
 */
import type {
  DocReplicaEvent,
  DocSnapshotEvent,
  DocUnavailableEvent,
} from "@traycer-clients/shared/replica-runtime";
import type { EpicRoomEvent } from "./epic-runtime-events";
import type { EpicArtifactRoomAvailability } from "../types";

/**
 * What one body-lane event means to the rooms plane.
 *
 * An explicit replacement instruction prevents a voided epoch from looking like
 * an ignorable `null` event.
 */
export type LaneBodyTranslation =
  /** Apply this to the rooms replica. */
  | { readonly kind: "room-event"; readonly event: EpicRoomEvent }
  /**
   * The authority is not serving the epoch this body attached under. The epic
   * replica must be REPLACED; this is not a per-body availability state.
   */
  | { readonly kind: "replace-replica" };

/**
 * How a body's unavailability reads as a room-level availability value.
 *
 * `terminal` rather than `code` decides, which is the seam's own distinction:
 * `"body-unavailable"` is genuinely both retrying and given-up, and the event
 * carries a separate boolean precisely so neither has to be inferred from the
 * code. A retrying body shows a transient state without tearing the tile down;
 * a terminal one is unavailable until the consumer reattaches. The one
 * exception is `"body-moved"`: terminal, but the consumer reattaches at once,
 * so the tile shows the transient state until the reattach seeds it.
 */
function availabilityOfUnavailable(
  event: DocUnavailableEvent,
): EpicArtifactRoomAvailability {
  return event.terminal && event.code !== "body-moved"
    ? "unavailable"
    : "retrying";
}

function roomSnapshotOf(
  event: DocSnapshotEvent,
): Extract<EpicRoomEvent, { kind: "room-snapshot" }> {
  return {
    kind: "room-snapshot",
    artifactRoomId: event.docId,
    update: event.update,
    hostStateVectorBase64: event.hostStateVectorBase64,
    // The tier uses the authority’s seed and guid to merge, seed or replace.
    seed: event.seed,
    docGuid: event.docGuid,
    ...(event.readOnly === true ? { readOnly: true } : {}),
    ...(event.seedCoverage === undefined
      ? {}
      : { seedCoverage: event.seedCoverage }),
    ...(event.publishedSeq === undefined
      ? {}
      : { publishedSeq: event.publishedSeq }),
    ...(event.servedMinor === undefined
      ? {}
      : { servedMinor: event.servedMinor }),
  };
}

/** Keep the mapping exhaustive so new event kinds fail compilation here. */
export function laneBodyTranslationOf(
  event: DocReplicaEvent,
): LaneBodyTranslation {
  switch (event.kind) {
    case "doc-snapshot":
      return { kind: "room-event", event: roomSnapshotOf(event) };
    case "doc-update":
      return {
        kind: "room-event",
        event: {
          kind: "room-update",
          artifactRoomId: event.docId,
          update: event.update,
          // Genuinely absent on this wire. See the field's doc: a `""` here
          // would read as "the host holds nothing" and silently un-retire the
          // body's dirty mark.
          hostStateVectorBase64: null,
          // The replica needs the guid to drop updates from older generations.
          docGuid: event.docGuid,
          ...(event.publishedSeq === undefined
            ? {}
            : { publishedSeq: event.publishedSeq }),
        },
      };
    case "doc-coverage-ack":
      return {
        kind: "room-event",
        event: {
          kind: "room-coverage",
          artifactRoomId: event.docId,
          coverageStateVectorBase64: event.coverageStateVectorBase64,
          // The replica must reject stale acks before they retire the current
          // generation’s dirty watermark for bytes the host has never seen.
          docGuid: event.docGuid,
          ...(event.publishedSeq === undefined
            ? {}
            : { publishedSeq: event.publishedSeq }),
        },
      };
    case "doc-placed-refused":
      return {
        kind: "room-event",
        event: {
          kind: "room-placed-refused",
          artifactRoomId: event.docId,
          docGuid: event.docGuid,
          placedId: event.placedId,
        },
      };
    case "doc-awareness":
      return {
        kind: "room-event",
        event: {
          kind: "room-awareness",
          artifactRoomId: event.docId,
          frame: event.frame,
        },
      };
    case "doc-ready":
      // Independent of whether any bytes have arrived - "ready with no
      // snapshot" is a real state on this lane, and the `@1` arm reports its
      // rooms the same way. The tier's `"awaiting-seed"` lease arm is what
      // keeps that distinguishable from an empty body.
      return {
        kind: "room-event",
        event: {
          kind: "room-availability",
          artifactRoomId: event.docId,
          availability: "ready",
        },
      };
    case "doc-body-sync":
      return {
        kind: "room-event",
        event: {
          kind: "room-body-sync",
          artifactRoomId: event.docId,
          state: event.state,
        },
      };
    case "doc-unavailable":
      if (event.code === "stale-authority-epoch") {
        return { kind: "replace-replica" };
      }
      return {
        kind: "room-event",
        event: {
          kind: "room-availability",
          artifactRoomId: event.docId,
          availability: availabilityOfUnavailable(event),
          ...(event.code === "body-moved" || event.code === "body-unavailable"
            ? { retryingNamedBody: true as const }
            : {}),
        },
      };
  }
}
