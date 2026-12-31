/**
 * Plan and scene tests share explicit expectations so a missing room cannot
 * silently skip the scene cases. A false entry requires no rooms and no road.
 */
import type {
  OfficeCivicKind,
  OfficeViewId,
} from "@/lib/comm-graph/office/office-types";

export const CIVIC_ROOMS_EXPECTED: Readonly<Record<OfficeViewId, boolean>> = {
  floor: true,
  towers: true,
  building: true,
  "mission-control": true,
  campus: true,
  city: true,
};

/**
 * Assert roads independently so a missing road cannot pass with no kerbs to
 * check. Mission control is an amphitheatre with null kerbs and a medbay siren
 * light in place of an ambulance.
 */
export const CIVIC_ROADS_EXPECTED: Readonly<Record<OfficeViewId, boolean>> = {
  floor: true,
  towers: true,
  building: true,
  "mission-control": false,
  campus: true,
  city: true,
};

/**
 * Declare the ward rider bound independently of observed dwell so a shortened
 * wait cannot select a passing case. The wait is clamped to 4–12 seconds. In
 * Floor, Towers and Building, minimumDwell > 41 ticks exposes lost riders,
 * including when a fire engine replaces the ambulance.
 *
 * Campus and City have beds near the kerb. The rider bound is under 40 ticks
 * from arrival, which allows settling after arrival. Both correct and
 * rider-dropping vehicles leave after 41 ticks. Seating determines
 * awayAgentIds independently of rider lists, so neither check proves transfer
 * here. Measure other vehicles separately. The Campus police car does wait for
 * its rider.
 */
export const AMBULANCE_RIDER_SETS_THE_DWELL: Readonly<
  Record<OfficeViewId, boolean>
> = {
  floor: true,
  towers: true,
  building: true,
  // No road, no vehicle: these cases never run here at all.
  "mission-control": false,
  // Both districted views: the ward is a band at the lane, so the floor governs.
  campus: false,
  city: false,
};

/**
 * Room order is immaterial. Building and Towers share a plaza where waiting
 * agents keep ordinary desks to avoid confusion while exchanging envelopes.
 */
export const CIVIC_KINDS_EXPECTED: Readonly<
  Record<OfficeViewId, ReadonlyArray<OfficeCivicKind>>
> = {
  floor: ["infirmary", "waiting-room", "help-desk", "archive"],
  towers: ["infirmary", "help-desk", "archive"],
  building: ["infirmary", "help-desk", "archive"],
  "mission-control": ["infirmary", "waiting-room", "help-desk", "archive"],
  campus: ["infirmary", "waiting-room", "help-desk", "archive"],
  city: ["infirmary", "waiting-room", "help-desk", "archive"],
};

/** Building and Towers' own room list, for the oblique plaza suite. */
export const OBLIQUE_CIVIC_KINDS: ReadonlyArray<OfficeCivicKind> =
  CIVIC_KINDS_EXPECTED.building;
