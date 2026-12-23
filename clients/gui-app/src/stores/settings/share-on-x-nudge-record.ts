const HOUR_MS = 60 * 60 * 1_000;
const DAY_MS = 24 * HOUR_MS;

/** How long after this install first sees the nudge before it may show. */
const FIRST_SHOW_DELAY_MS = 24 * HOUR_MS;
/** A showing that ended without a decision: the countdown ran out, or "Remind me later". */
export const SHORT_COOLDOWN_MS = 3 * DAY_MS;
/** A showing the person closed, or a share dialog closed without posting. */
export const LONG_COOLDOWN_MS = 14 * DAY_MS;
/** Showings the person acted on, after which the nudge stops for good. */
const MAX_COUNTED_SHOWINGS = 3;

/**
 * What this install has done with the "share Traycer on X" nudge. Machine-
 * local, like the feature announcements: it records what this install has
 * asked, not who is signed in.
 */
export interface ShareOnXNudgeRecord {
  /** When this install first could have shown the nudge; `null` until then. */
  readonly firstSeenAt: number | null;
  readonly optedOut: boolean;
  /** When the person last opened X from the share dialog. */
  readonly postedAt: number | null;
  /** Showings that count toward the cap (an untouched timeout does not). */
  readonly countedShowings: number;
  /** The nudge may not show before this time. */
  readonly nextEligibleAt: number;
  /** The claim that took the latest showing, so its resend still wins. */
  readonly claimant: string | null;
}

export const INITIAL_SHARE_ON_X_NUDGE_RECORD: ShareOnXNudgeRecord = {
  firstSeenAt: null,
  optedOut: false,
  postedAt: null,
  countedShowings: 0,
  nextEligibleAt: 0,
  claimant: null,
};

/** Whether the nudge may show at `now`, from the record alone. */
export function isShareOnXNudgeEligible(
  record: ShareOnXNudgeRecord,
  now: number,
): boolean {
  if (record.firstSeenAt === null) return false;
  if (record.optedOut || record.postedAt !== null) return false;
  if (record.countedShowings >= MAX_COUNTED_SHOWINGS) return false;
  if (now < record.firstSeenAt + FIRST_SHOW_DELAY_MS) return false;
  return now >= record.nextEligibleAt;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Each field read on its own: a corrupt field falls back to its initial
 * value rather than discarding the rest. `optedOut` only reads `true` when it
 * was stored as `true`, so a corrupt record can never opt someone back in
 * without asking them, only re-arm a delay.
 */
export function persistedShareOnXNudgeRecord(
  persistedState: unknown,
): ShareOnXNudgeRecord {
  if (typeof persistedState !== "object" || persistedState === null) {
    return INITIAL_SHARE_ON_X_NUDGE_RECORD;
  }
  const read = (key: string): unknown => Reflect.get(persistedState, key);
  const showings = finiteOr(read("countedShowings"), 0);
  const claimant = read("claimant");
  return {
    firstSeenAt: finiteOrNull(read("firstSeenAt")),
    optedOut: read("optedOut") === true,
    postedAt: finiteOrNull(read("postedAt")),
    countedShowings: Math.max(0, Math.floor(showings)),
    nextEligibleAt: finiteOr(read("nextEligibleAt"), 0),
    claimant: typeof claimant === "string" ? claimant : null,
  };
}

/** The first impression stays the earliest one any window noted. */
export function noteShareNudgeSeen(
  record: ShareOnXNudgeRecord,
  at: number,
): ShareOnXNudgeRecord {
  return record.firstSeenAt === null ? { ...record, firstSeenAt: at } : record;
}

/**
 * A showing ended. Every writer pushes `nextEligibleAt` to `now + cooldown`,
 * so the later of two windows' cooldowns is the one either would set last;
 * the count rises from the live value, so two closes count twice.
 */
export function recordShareNudgeCooldown(
  record: ShareOnXNudgeRecord,
  nextEligibleAt: number,
  counted: boolean,
): ShareOnXNudgeRecord {
  return {
    ...record,
    nextEligibleAt: Math.max(record.nextEligibleAt, nextEligibleAt),
    countedShowings: record.countedShowings + (counted ? 1 : 0),
  };
}

export type ShareNudgeClaim =
  | { readonly won: true; readonly record: ShareOnXNudgeRecord }
  | { readonly won: false };

/**
 * Take the next showing for `claimant`. The claim that already holds the
 * showing wins again, so a resend after a lost answer is not refused.
 */
export function claimShareNudgeShowing(
  record: ShareOnXNudgeRecord,
  now: number,
  nextEligibleAt: number,
  claimant: string,
): ShareNudgeClaim {
  if (record.claimant === claimant) return { won: true, record };
  if (!isShareOnXNudgeEligible(record, now)) return { won: false };
  return {
    won: true,
    record: {
      ...record,
      nextEligibleAt: Math.max(record.nextEligibleAt, nextEligibleAt),
      claimant,
    },
  };
}
