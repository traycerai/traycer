/**
 * Records lack a size class. Guess from the name for the monitor sprite and
 * hover card alone. Small qualifiers beat family markers because they are
 * more specific, as in `gpt-5-mini`.
 */
import type { OfficeModelTier } from "@/lib/comm-graph/office/office-types";

/**
 * Match whole tokens so "mini" inside "gemini" never counts as a size.
 */
const MARKER_BOUNDARY = String.raw`(?:^|[-_./\s])`;
const MARKER_END = String.raw`(?:[-_./\s]|$)`;

function hasMarker(name: string, marker: string): boolean {
  const escaped = marker.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  return new RegExp(`${MARKER_BOUNDARY}${escaped}${MARKER_END}`).test(name);
}

const SMALL_MARKERS: ReadonlyArray<string> = [
  "haiku",
  "mini",
  "nano",
  "flash",
  "lite",
  "small",
];

/** Families and qualifiers that mean a frontier-size model. */
const LARGE_MARKERS: ReadonlyArray<string> = [
  "opus",
  "gpt-5",
  "gpt-4.5",
  "o1",
  "o3",
  "grok-4",
  "max",
  "ultra",
  "pro",
];

/**
 * Treat Sonnet 4.5 and later as large, including future versions.
 * A dash can stand for the decimal point. Limit each part to two digits
 * and reject partial numbers so a release date cannot become a version.
 */
const SONNET_VERSION = /sonnet[-\s_]?(\d{1,2}(?:[.-]\d{1,2}(?!\d))?)(?!\d)/;
const LARGE_SONNET_FROM = 4.5;

function isLargeSonnet(name: string): boolean {
  const match = SONNET_VERSION.exec(name);
  if (match === null) return false;
  // At most one separator can appear inside the captured version, so a single
  // replacement normalizes the dashed form onto the dotted one.
  const version = Number.parseFloat(match[1].replace("-", "."));
  return Number.isFinite(version) && version >= LARGE_SONNET_FROM;
}

export function officeModelTier(model: string | null): OfficeModelTier {
  // No model named is not a claim that it is small; an unconfigured chat gets
  // the ordinary desk rather than being singled out by its furniture.
  if (model === null) return "medium";
  const name = model.toLowerCase();
  if (SMALL_MARKERS.some((marker) => hasMarker(name, marker))) return "small";
  if (isLargeSonnet(name)) return "large";
  if (LARGE_MARKERS.some((marker) => hasMarker(name, marker))) return "large";
  return "medium";
}
