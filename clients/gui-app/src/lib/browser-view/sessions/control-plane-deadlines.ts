/**
 * The viewer's half of the RTT-derived deadline table.
 *
 * The host measures the control-plane round trip - it is the end that can,
 * since the stream transport owns `ping`/`pong` on both sides of this contract
 * - and stamps its smoothed estimate on every `rttProbe` frame. This side
 * mirrors that one number into the first-frame window. Nothing here
 * measures anything.
 *
 * Every entry is `max(floor, roundTrips x rtt)`, so a viewer that has seen no
 * probe (a PiP surface, a host too old to send one) runs on exactly the
 * literals these constants replaced. Measurement can lengthen a window, never
 * shorten it.
 */
import type { ControlPlaneDeadlineSpec } from "@traycer/protocol/host-transport/rtt-deadlines";

export const VIEWER_CONTROL_PLANE_DEADLINES = {
  /**
   * Bounds connection setup from the offer and gives the first frame a
   * fresh window after the path opens. Six round trips leave room for the
   * negotiation, connectivity checks and decode.
   */
  firstFrame: { floorMs: 15_000, roundTrips: 6 },
} as const satisfies Readonly<Record<string, ControlPlaneDeadlineSpec>>;
