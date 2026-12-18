import { useMemo } from "react";
import { create } from "zustand";
import {
  PERSONAL_CONFIGURATION_ID,
  type ConfigurationId,
} from "@/lib/settings-environment-pages";
import type {
  ListedSkill,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

/**
 * One change waiting for this person's decision, drawn among the bell's
 * Needs attention rows. It is read from the store's lists and never kept as
 * a notification, so it goes for every reviewer the moment one of them
 * decides.
 */
export interface SkillReviewRequest {
  /** Where Review opens: Personal, or the team's configuration. */
  readonly configurationId: ConfigurationId;
  /** The environment whose list holds it, as the Skills page reads it there. */
  readonly environmentId: string;
  /** "Personal", or the team's name. */
  readonly environmentName: string;
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
}

const NO_REQUESTS: readonly SkillReviewRequest[] = [];

const NO_SEEN_MOMENTS: ReadonlyMap<string, number | null> = new Map();

/**
 * The requests as the window's one reader last derived them
 * (`useSkillReviewReader`), with the person they were read for. Published
 * rather than read by each surface, so every bell, badge and sheet shows the
 * same requests from one set of reads.
 */
export const useSkillReviewRequestsStore = create<{
  readonly userId: string | null;
  readonly requests: readonly SkillReviewRequest[];
  /**
   * Each environment's seen moment, as its last activity read gave it, the
   * one the changed-without-approval line also reads from. Null where the
   * person never looked; absent where it is not read yet.
   */
  readonly seenUpTo: ReadonlyMap<string, number | null>;
}>(() => ({ userId: null, requests: NO_REQUESTS, seenUpTo: NO_SEEN_MOMENTS }));

/**
 * Every change waiting for the signed-in person's decision, newest first.
 * Another account's requests are never theirs, even for the moment before
 * the reader has read for the new one.
 */
export function useSkillReviewRequests(): readonly SkillReviewRequest[] {
  const userId = useAuthStore(signedInUserId);
  return useSkillReviewRequestsStore((state) =>
    userId !== null && state.userId === userId ? state.requests : NO_REQUESTS,
  );
}

/** The id the feed's Up and Down keys reach a request by, beside the notification rows' own. */
export function skillReviewFeedId(request: SkillReviewRequest): string {
  return `skill-review:${request.skill.skillId}:${request.change.version}`;
}

/** An environment where more than one skill waits, drawn as one of Needs attention's rows. */
export interface SkillReviewEnvironmentRow {
  readonly kind: "environment";
  /** How many skills wait there. */
  readonly skills: number;
  /** The newest request there, for where it is, who asked and when. */
  readonly latest: SkillReviewRequest;
}

/** A skill row among Needs attention's: one request, or an environment's several. */
export type SkillReviewRow =
  | { readonly kind: "request"; readonly request: SkillReviewRequest }
  | SkillReviewEnvironmentRow;

/**
 * The bell's skill rows for `requests`, newest first as they are. An
 * environment where more than one skill waits is one row, where its newest
 * request would be, and its Review opens that environment's Needs approval
 * list. A skill waiting alone keeps its own row, one for each change of it,
 * and so does a request that list would not show.
 */
export function skillReviewRows(
  requests: readonly SkillReviewRequest[],
): SkillReviewRow[] {
  const skillsIn = new Map<string, Set<string>>();
  for (const request of requests.filter(listedForApproval)) {
    const skills = skillsIn.get(request.environmentId) ?? new Set<string>();
    skills.add(request.skill.skillId);
    skillsIn.set(request.environmentId, skills);
  }
  const rows: SkillReviewRow[] = [];
  const drawn = new Set<string>();
  for (const request of requests) {
    const skills = listedForApproval(request)
      ? (skillsIn.get(request.environmentId)?.size ?? 1)
      : 1;
    if (skills === 1) rows.push({ kind: "request", request });
    else if (!drawn.has(request.environmentId)) {
      drawn.add(request.environmentId);
      rows.push({ kind: "environment", skills, latest: request });
    }
  }
  return rows;
}

/**
 * Whether the Needs approval list of the environment `request` was read in
 * shows it. Personal also lists a team's skill that applies everywhere, and
 * reads it there before the team's own list arrives, but only the team's
 * list shows its change waiting.
 */
function listedForApproval(request: SkillReviewRequest): boolean {
  return (
    request.configurationId !== PERSONAL_CONFIGURATION_ID ||
    request.skill.owner.kind === "user"
  );
}

/** When a row's change was asked for: its newest, for an environment's. */
export function skillReviewRowAt(row: SkillReviewRow): number {
  return row.kind === "request" ? row.request.change.at : row.latest.change.at;
}

/** The environment whose seen moment a row is read against: where its Review opens. */
export function skillReviewRowEnvironmentId(row: SkillReviewRow): string {
  return row.kind === "request"
    ? row.request.environmentId
    : row.latest.environmentId;
}

/**
 * Where an unread waiting row goes. Off: it waits in Needs attention and
 * counts in the bell's red number. On: it arrives in Recent activity, unread,
 * with the bell's quiet dot and in no number. Either way it is read the same.
 */
export const WAITING_ROWS_IN_RECENT: boolean = false;

/** The bell's skill rows, by whether the person has read them. */
export interface BellSkillReviewRows {
  /** Asked for after the person's seen moment in their environment: Needs attention's, counted in the bell's number. */
  readonly unread: readonly SkillReviewRow[];
  /** Read: listed in Recent activity, as a read prompt is, until nothing waits there. */
  readonly read: readonly SkillReviewRow[];
}

/**
 * The bell's skill rows, read or not by the person's seen moment in their
 * environment, as a notification is by its read time. Reading a row moves
 * that moment up to it, on every device, and a newer request there makes it
 * unread again. A row goes only when nothing waits. The Skills page's counts
 * read every request (`useSkillReviewRequests`).
 */
export function useBellSkillReviewRows(): BellSkillReviewRows {
  const requests = useSkillReviewRequests();
  const userId = useAuthStore(signedInUserId);
  const seenUpTo = useSkillReviewRequestsStore((state) =>
    userId !== null && state.userId === userId
      ? state.seenUpTo
      : NO_SEEN_MOMENTS,
  );
  return useMemo(() => {
    const unread: SkillReviewRow[] = [];
    const read: SkillReviewRow[] = [];
    for (const row of skillReviewRows(requests)) {
      const seen = seenUpTo.get(skillReviewRowEnvironmentId(row)) ?? null;
      if (seen === null || skillReviewRowAt(row) > seen) unread.push(row);
      else read.push(row);
    }
    return { unread, read };
  }, [requests, seenUpTo]);
}

/** The id the feed's Up and Down keys reach a row by. */
export function skillReviewRowFeedId(row: SkillReviewRow): string {
  return row.kind === "request"
    ? skillReviewFeedId(row.request)
    : `skill-review-environment:${row.latest.environmentId}`;
}
