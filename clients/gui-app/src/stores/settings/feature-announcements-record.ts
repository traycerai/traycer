/**
 * Features this install has been told about, once each, and the claim that
 * took each one.
 */
export type FeatureAnnouncementId =
  | "login-import"
  | "session-import"
  | "permission-modes-removed"
  | "whats-new-2.0";

const FEATURE_ANNOUNCEMENT_IDS: ReadonlyArray<FeatureAnnouncementId> = [
  "login-import",
  "session-import",
  "permission-modes-removed",
  "whats-new-2.0",
];

export type ConsumedAnnouncements = Readonly<
  Partial<Record<FeatureAnnouncementId, number>>
>;

export type AnnouncementClaimants = Readonly<
  Partial<Record<FeatureAnnouncementId, string>>
>;

export interface FeatureAnnouncementsRecord {
  readonly consumed: ConsumedAnnouncements;
  readonly claimants: AnnouncementClaimants;
}

export function isFeatureAnnouncementId(
  value: string,
): value is FeatureAnnouncementId {
  return FEATURE_ANNOUNCEMENT_IDS.some((id) => id === value);
}

function field(persistedState: unknown, key: string): object | null {
  if (typeof persistedState !== "object" || persistedState === null) {
    return null;
  }
  const value: unknown = Reflect.get(persistedState, key);
  return typeof value === "object" && value !== null ? value : null;
}

/**
 * Only the ids this build knows, each with a finite timestamp: an id a later
 * build retired is dropped, and a corrupt entry reads as "not consumed" -
 * one extra announcement, never a stuck one.
 */
export function persistedFeatureAnnouncements(
  persistedState: unknown,
): FeatureAnnouncementsRecord {
  const consumed: Partial<Record<FeatureAnnouncementId, number>> = {};
  for (const [id, at] of Object.entries(
    field(persistedState, "consumed") ?? {},
  )) {
    if (!isFeatureAnnouncementId(id)) continue;
    if (typeof at !== "number" || !Number.isFinite(at)) continue;
    consumed[id] = at;
  }
  const claimants: Partial<Record<FeatureAnnouncementId, string>> = {};
  for (const [id, claimant] of Object.entries(
    field(persistedState, "claimants") ?? {},
  )) {
    if (!isFeatureAnnouncementId(id) || typeof claimant !== "string") continue;
    claimants[id] = claimant;
  }
  return { consumed, claimants };
}

/** Record that `id` was shown; the first time recorded stays. */
export function consumeAnnouncement(
  record: FeatureAnnouncementsRecord,
  id: FeatureAnnouncementId,
  at: number,
): FeatureAnnouncementsRecord {
  if (Object.hasOwn(record.consumed, id)) return record;
  return { ...record, consumed: { ...record.consumed, [id]: at } };
}

export type AnnouncementClaim =
  | { readonly won: true; readonly record: FeatureAnnouncementsRecord }
  | { readonly won: false };

/**
 * Take `id` for `claimant`: won when nobody consumed it, or when this same
 * claim already holds it, so a resend after a lost answer still wins.
 */
export function claimAnnouncement(
  record: FeatureAnnouncementsRecord,
  id: FeatureAnnouncementId,
  at: number,
  claimant: string,
): AnnouncementClaim {
  if (Object.hasOwn(record.consumed, id)) {
    return record.claimants[id] === claimant
      ? { won: true, record }
      : { won: false };
  }
  return {
    won: true,
    record: {
      consumed: { ...record.consumed, [id]: at },
      claimants: { ...record.claimants, [id]: claimant },
    },
  };
}
