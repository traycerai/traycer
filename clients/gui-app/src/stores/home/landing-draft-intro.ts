import { landingDraftIntroSchema } from "@traycer-clients/shared/landing-draft-intro";
import {
  type TaskListBadgeColor,
  type TaskListBucket,
} from "@/components/layout/tabs/side-strip/task-list-grouping";

/**
 * What marks a Start Page draft as the list's New task or New factory, kept on
 * the draft's own row so the marker and its text are stored, restored and
 * moved together: the kind, the list environment it was started under, the
 * colour a factory takes, when the bot greeted, the account signed in then
 * and the composer's host then.
 */
export interface LandingDraftIntro {
  readonly kind: "task" | "factory";
  readonly environment: {
    /** `personal`, a computer's `local:<hostId>` or a team's directory id. */
    readonly id: string;
    readonly bucket: TaskListBucket;
    /** The team that owns it, for a team environment. */
    readonly ownerId: string | null;
    /** The computer, for a group of computer-only tasks. */
    readonly hostId: string | null;
  };
  /** The colour the factory takes once it exists; `null` for a task. */
  readonly badgeColor: TaskListBadgeColor | null;
  /** When the bot greeted: the moment the draft was opened. */
  readonly openedAt: number;
  /** The account signed in when it opened; `null` signed out. */
  readonly accountId: string | null;
  /** The composer's host when it opened. */
  readonly hostId: string | null;
  /**
   * `environment` was set by the new task opener before the environment
   * directory answered, and is not confirmed: once it answers, the draft
   * takes the answered environment while it is open. Absent once confirmed.
   * Only the opener writes a draft's environment; anything that ever lets a
   * person choose it must drop this, so their choice is never replaced.
   */
  readonly provisional?: true;
}

/**
 * A stored marker, or `null` for one that does not read as one. A new
 * factory's marker, which no control starts any longer, reads as a new task
 * under the same environment: a factory is a task with its Factory label
 * ticked.
 */
export function parseLandingDraftIntro(
  value: unknown,
): LandingDraftIntro | null {
  const parsed = landingDraftIntroSchema.safeParse(value);
  if (!parsed.success) return null;
  return parsed.data.kind === "factory"
    ? { ...parsed.data, kind: "task", badgeColor: null }
    : parsed.data;
}

/**
 * Whether a draft with `intro` is shown while `signedInUserId` is signed in:
 * a marked draft of one account is hidden, and kept, while another account is
 * signed in. Unmarked drafts, and drafts marked while signed out, show to
 * anyone, as does any draft while no one is signed in.
 */
/** Whether two markers are the same one, field by field. */
export function sameLandingDraftIntro(
  left: LandingDraftIntro,
  right: LandingDraftIntro,
): boolean {
  return (
    left.kind === right.kind &&
    left.badgeColor === right.badgeColor &&
    left.openedAt === right.openedAt &&
    left.accountId === right.accountId &&
    left.hostId === right.hostId &&
    left.provisional === right.provisional &&
    left.environment.id === right.environment.id &&
    left.environment.bucket === right.environment.bucket &&
    left.environment.ownerId === right.environment.ownerId &&
    left.environment.hostId === right.environment.hostId
  );
}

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
