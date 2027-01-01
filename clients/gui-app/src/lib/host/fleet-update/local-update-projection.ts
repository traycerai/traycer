import {
  isRecordObservation,
  preferLiveOverRecord,
  projectFleetUpdateView,
  UNKNOWN_FLEET_UPDATE_VIEW,
  type FleetUpdateObservation,
  type FleetUpdateRecordObservation,
  type FleetUpdateView,
  type FleetUpdateWireObservation,
  type LocalUpdateClock,
} from "@/lib/host/fleet-update/fleet-update-view";

/**
 * The record leg, as ONE function: pick between the two observations, then
 * project the winner.
 *
 * The landing banner and selected-host Overview must agree while the host
 * is down, so they share both the precedence rule and the clocks.
 *
 * ## The RECORD leg gets a ticking clock; the WIRE leg keeps its own instant
 *
 * Neither status nor controller timestamps advance reliably during an
 * outage. A cached positive holder probe must release the lifecycle gate
 * on the first renderer tick beyond five seconds, even if publishing stops.
 *
 * For the wire read, use dataUpdatedAt. The deadline already reflects query
 * health. A round trip longer than the freshness window (2.5 poll intervals,
 * or 5 s during fast polling) must not demote a healthy read, release the
 * gate mid-apply or slow the poll. See {@link LocalUpdateClock}.
 */
export interface LocalUpdateProjection {
  /**
   * Which observation won, or `null` when there was nothing to choose from.
   *
   * Returned beside the view because callers need to know WHICH leg they are
   * rendering, not only what it says: the Overview's pre-@1.3 lifecycle-gate
   * fallback reads the coarse `updateProgress` marker, and that fallback is
   * about a wire frame from a peer that could not report an attempt — it must
   * not be reached for a record-derived view, whose `kind` is already the
   * whole answer.
   */
  readonly observation: FleetUpdateObservation | null;
  /** {@link UNKNOWN_FLEET_UPDATE_VIEW} when `observation` is `null`. */
  readonly view: FleetUpdateView;
}

export function projectLocalUpdate(input: {
  readonly wire: FleetUpdateWireObservation | null;
  readonly record: FleetUpdateRecordObservation | null;
  /** See the note above: the record leg ticks, the wire leg does not. */
  readonly clock: LocalUpdateClock;
  readonly connected: boolean;
}): LocalUpdateProjection {
  const observation = preferLiveOverRecord(
    input.wire,
    input.record,
    input.clock,
  );
  if (observation === null) {
    return { observation: null, view: UNKNOWN_FLEET_UPDATE_VIEW };
  }
  return {
    observation,
    view: projectFleetUpdateView({
      observation,
      nowMs: isRecordObservation(observation)
        ? input.clock.recordNowMs
        : input.clock.wireNowMs,
      connected: input.connected,
    }),
  };
}
