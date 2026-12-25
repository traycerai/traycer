import {
  PERSONAL_CONFIGURATION_ID,
  type ConfigurationId,
} from "@/lib/settings-environment-pages";
import { changedWithoutApproval } from "@/lib/skill-store/skill-activity";
import {
  skillName,
  type SkillActivity,
  type SkillList,
} from "@/lib/skill-store/skill-store-answers";
import {
  authorNameInLine,
  requestLine,
} from "@/lib/skill-store/skill-store-words";
import { skillChangeFeedId } from "@/stores/notifications/skill-change-lines-store";
import {
  skillReviewRowAt,
  skillReviewRowEnvironmentId,
  skillReviewRowFeedId,
  skillReviewRows,
  type SkillReviewRequest,
  type SkillReviewRow,
} from "@/stores/notifications/skill-review-requests-store";

/** Personal, or one of the person's teams, as the store last answered for it. */
export interface SkillPlace {
  readonly configurationId: ConfigurationId;
  readonly environmentId: string;
  readonly environmentName: string;
  readonly list: SkillList | null;
  readonly activity: SkillActivity | null;
}

/** Skill news, in the shape the feed sorts and filters its rows by. */
export interface SkillNotice {
  readonly feedId: string;
  readonly createdAt: number;
  readonly readAt: number | null;
  readonly severity: "needs_action" | "info";
  readonly category: "collaboration";
  readonly environmentId: string;
  readonly title: string;
  readonly detail: string | null;
  /** What of the environment's Skills page it is about. */
  readonly opens:
    | {
        readonly kind: "review";
        readonly skillId: string;
        readonly version: string;
      }
    | { readonly kind: "needs approval" | "activity" };
}

/**
 * The changes this person reviews, once each, newest first. A team's skill
 * that reaches Personal is listed there too, and belongs to the team.
 */
function reviewRequests(
  places: readonly SkillPlace[],
): readonly SkillReviewRequest[] {
  const byChange = new Map<string, SkillReviewRequest>();
  for (const place of places)
    for (const skill of place.list?.skills ?? []) {
      if (!skill.reviewer) continue;
      for (const change of skill.waiting) {
        const key = `${skill.skillId}:${change.version}`;
        const held = byChange.get(key);
        if (
          held === undefined ||
          (held.configurationId === PERSONAL_CONFIGURATION_ID &&
            place.configurationId !== PERSONAL_CONFIGURATION_ID)
        )
          byChange.set(key, {
            configurationId: place.configurationId,
            environmentId: place.environmentId,
            environmentName: place.environmentName,
            skill,
            change,
          });
      }
    }
  return [...byChange.values()].sort((a, b) => b.change.at - a.change.at);
}

function reviewNotice(row: SkillReviewRow, seen: number | null): SkillNotice {
  const at = skillReviewRowAt(row);
  return {
    feedId: skillReviewRowFeedId(row),
    createdAt: at,
    readAt: seen !== null && at <= seen ? seen : null,
    severity: "needs_action",
    category: "collaboration",
    environmentId: skillReviewRowEnvironmentId(row),
    ...(row.kind === "request"
      ? {
          title: skillName(row.request.skill),
          detail: requestLine(row.request.skill, row.request.change),
          opens: {
            kind: "review",
            skillId: row.request.skill.skillId,
            version: row.request.change.version,
          },
        }
      : {
          title: `${row.skills} skills waiting for approval`,
          detail: `${row.latest.environmentName} · latest from ${authorNameInLine(row.latest.change.by)}`,
          opens: { kind: "needs approval" },
        }),
  };
}

/**
 * Skills waiting for this person's approval, and one line for each place where
 * skills changed without anyone's since they last looked.
 */
export function skillNotices(
  places: readonly SkillPlace[],
): readonly SkillNotice[] {
  const seen = new Map(
    places.map(({ environmentId, activity }) => [
      environmentId,
      activity?.seenUpTo ?? null,
    ]),
  );
  const waiting = skillReviewRows(reviewRequests(places)).map((row) =>
    reviewNotice(row, seen.get(skillReviewRowEnvironmentId(row)) ?? null),
  );
  const changed = places.flatMap((place): SkillNotice[] => {
    const { configurationId, environmentId, environmentName } = place;
    const line = changedWithoutApproval(
      place.activity?.skills ?? [],
      environmentName,
    );
    if (line === null) return [];
    return [
      {
        feedId: skillChangeFeedId({
          configurationId,
          environmentId,
          environmentName,
          ...line,
        }),
        createdAt: line.at,
        readAt: null,
        severity: "info",
        category: "collaboration",
        environmentId,
        title: line.text,
        detail: null,
        opens: { kind: "activity" },
      },
    ];
  });
  return [...waiting, ...changed];
}

/**
 * How many skills wait for this person in each environment that has any, by its
 * id. A skill with competing changes counts once.
 */
export function skillsWaiting(
  places: readonly SkillPlace[],
): ReadonlyMap<string, number> {
  const skills = new Map<string, Set<string>>();
  for (const { environmentId, skill } of reviewRequests(places)) {
    const here = skills.get(environmentId) ?? new Set();
    skills.set(environmentId, here.add(skill.skillId));
  }
  return new Map([...skills].map(([id, here]) => [id, here.size]));
}

/** How far each place's seen moment has to move to read all of `notices`. */
export function seenMoves(
  notices: readonly SkillNotice[],
): ReadonlyMap<string, number> {
  const moves = new Map<string, number>();
  for (const { environmentId, createdAt, readAt } of notices)
    if (readAt === null)
      moves.set(
        environmentId,
        Math.max(moves.get(environmentId) ?? createdAt, createdAt),
      );
  return moves;
}
