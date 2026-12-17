import { landingDraftIntroSchema } from "@traycer-clients/shared/landing-draft-intro";

/**
 * What marks a Start Page draft as the list's New task, kept on the draft's
 * own row so the marker and its text are stored, restored and moved together:
 * when it opened, the account signed in then and the composer's host then.
 * It names no environment: a new task belongs wherever the computer picked
 * in the composer belongs, read when its row is drawn and when it is sent.
 * `kind` and `badgeColor` are fixed: a stored marker keeps both fields,
 * which a build that also started factories reads.
 */
export interface LandingDraftIntro {
  readonly kind: "task";
  readonly badgeColor: null;
  /** The moment the draft was opened. */
  readonly openedAt: number;
  /** The account signed in when it opened; `null` signed out. */
  readonly accountId: string | null;
  /** The composer's host when it opened. */
  readonly hostId: string | null;
  /**
   * What a marker saved by an older build named, never read: carried as it
   * was stored so the marker is written back unchanged (see the shared
   * `landingDraftIntroSchema`).
   */
  readonly environment?: unknown;
  readonly provisional?: unknown;
}

/**
 * A stored marker, or `null` for one that does not read as one. A new
 * factory's marker, which no control starts any longer, reads as a new task:
 * a factory is a task with its Factory label ticked.
 */
export function parseLandingDraftIntro(
  value: unknown,
): LandingDraftIntro | null {
  const parsed = landingDraftIntroSchema.safeParse(value);
  if (!parsed.success) return null;
  return { ...parsed.data, kind: "task", badgeColor: null };
}

/** Whether two markers are the same one, field by field. */
export function sameLandingDraftIntro(
  left: LandingDraftIntro,
  right: LandingDraftIntro,
): boolean {
  return (
    left.openedAt === right.openedAt &&
    left.accountId === right.accountId &&
    left.hostId === right.hostId
  );
}

/**
 * Whether a draft with `intro` is shown while `signedInUserId` is signed in:
 * a marked draft of one account is hidden, and kept, while another account is
 * signed in. Unmarked drafts, and drafts marked while signed out, show to
 * anyone, as does any draft while no one is signed in.
 */
export function landingDraftIntroShown(
  intro: LandingDraftIntro | undefined,
  signedInUserId: string | null,
): boolean {
  return (
    intro === undefined ||
    intro.accountId === null ||
    signedInUserId === null ||
    intro.accountId === signedInUserId
  );
}
