import type { A2aReviewSummary } from "@traycer/protocol/host/a2a-review/schemas";
import { a2aReviewPrincipalLabel } from "@/lib/a2a-review/a2a-review-rows";

const SHORT_TAIL = 4;

/** The last `tail` characters of `id`, or the whole id when it is no longer. */
function shortenWithTail(id: string, tail: number): string {
  return id.length <= tail ? id : id.slice(-tail);
}

/**
 * A short handle for each of `ids`, distinct from every other's: the last four
 * characters, more where another id on screen would read the same, up to the
 * whole id. Ids share prefixes (`user_`, a ULID's time) and differ at the end,
 * so the tail is what grows. Handles settled at one length never equal one
 * settled at another, since only a whole id is shorter than its length, and a
 * whole id that matched a longer id's tail collided with it first.
 */
export function a2aReviewShortIds(
  ids: Iterable<string>,
): ReadonlyMap<string, string> {
  const shortIds = new Map<string, string>();
  let pending = [...new Set(ids)];
  for (let tail = SHORT_TAIL; pending.length > 0; tail += 1) {
    const byForm = new Map<string, string[]>();
    for (const id of pending) {
      const form = shortenWithTail(id, tail);
      byForm.set(form, [...(byForm.get(form) ?? []), id]);
    }
    pending = [];
    for (const [form, group] of byForm) {
      if (group.length === 1) shortIds.set(group[0], form);
      else pending.push(...group);
    }
  }
  return shortIds;
}

/** Every id a row can put on screen, for {@link a2aReviewShortIds}. */
export function a2aReviewRowIds(row: A2aReviewSummary): readonly string[] {
  return [
    row.sender.principal.id,
    row.sender.agentId,
    row.sender.taskId,
    row.sender.environmentId,
    row.target.botId,
    row.target.taskId,
  ];
}

/** What the queue may call the parties of a held message. */
export interface A2aReviewNaming {
  /** The account the open queue was admitted for. */
  readonly viewerId: string;
  /**
   * Team names the app already has for this person (their own environments'
   * labels), by team id.
   */
  readonly teamLabels: ReadonlyMap<string, string>;
  /** Each id's short form on screen now ({@link a2aReviewShortIds}). */
  readonly shortIds: ReadonlyMap<string, string>;
}

/** `id` as the screen shows it. */
export function a2aReviewShortId(naming: A2aReviewNaming, id: string): string {
  return naming.shortIds.get(id) ?? shortenWithTail(id, SHORT_TAIL);
}

/**
 * Who sent a held message: "You" only when the sender is this very account,
 * a team's own name where the app has it, else its kind and short id.
 */
export function a2aReviewSenderName(
  review: A2aReviewSummary,
  naming: A2aReviewNaming,
): string {
  const { principal } = review.sender;
  if (principal.kind === "user" && principal.id === naming.viewerId) {
    return "You";
  }
  const team =
    principal.kind === "team" ? naming.teamLabels.get(principal.id) : null;
  if (team !== undefined && team !== null) return team;
  return `${a2aReviewPrincipalLabel(principal.kind)} ${a2aReviewShortId(naming, principal.id)}`;
}

/** The bot a held message is for: no name is known, so its short id. */
export function a2aReviewBotName(
  review: A2aReviewSummary,
  naming: A2aReviewNaming,
): string {
  return `Bot ${a2aReviewShortId(naming, review.target.botId)}`;
}

/**
 * Team names by team id, from the environments the app already lists for this
 * person: a team environment's label is its team's name.
 */
export function a2aReviewTeamLabels(
  environments:
    | ReadonlyArray<{
        readonly ownerKind: "organization" | "user";
        readonly ownerId: string;
        readonly label: string;
      }>
    | undefined,
): ReadonlyMap<string, string> {
  return new Map(
    (environments ?? [])
      .filter(
        (environment) =>
          environment.ownerKind === "organization" &&
          environment.label.trim().length > 0,
      )
      .map((environment) => [environment.ownerId, environment.label]),
  );
}
