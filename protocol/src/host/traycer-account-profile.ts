import { z } from "zod";
import type { AccountContext } from "../common/schemas";
import { lazySchema } from "../framework/lazy-schema";

/**
 * On the Traycer harness a chat's `profileId` names the account that pays for
 * it: the person's own, or a team they have a seat in. It names no login.
 *
 * A stored `null` is an older chat with no account chosen, never Personal.
 * An id is not a permission: whoever acts on one checks it against the acting
 * person's own seats. A team id is an account identifier, so an id built here
 * stays out of INFO+ logs, error messages and analytics.
 */
export const TRAYCER_PERSONAL_PROFILE_ID = "traycer:personal";

const TRAYCER_TEAM_PROFILE_PREFIX = "traycer:team:";

export function traycerProfileIdForAccount(account: AccountContext): string {
  return account.type === "TEAM"
    ? `${TRAYCER_TEAM_PROFILE_PREFIX}${account.teamId}`
    : TRAYCER_PERSONAL_PROFILE_ID;
}

/** `null` when the id names no Traycer account. It never falls back to Personal. */
export function accountForTraycerProfileId(
  profileId: string,
): AccountContext | null {
  if (profileId === TRAYCER_PERSONAL_PROFILE_ID) return { type: "PERSONAL" };
  if (!profileId.startsWith(TRAYCER_TEAM_PROFILE_PREFIX)) return null;
  const teamId = profileId.slice(TRAYCER_TEAM_PROFILE_PREFIX.length);
  return teamId.length === 0 ? null : { type: "TEAM", teamId };
}

/**
 * Which Traycer accounts can pay for chats on a host. Present only on a host
 * that reads a Traycer chat's account from its `profileId`.
 *
 * - `personal-and-seats`: Personal, or any team the person has a seat in.
 * - `owner-team`: the team that owns the computer always pays.
 */
export const traycerProfileScopeSchema = lazySchema(() =>
  z.enum(["personal-and-seats", "owner-team"]),
);
export type TraycerProfileScope = z.infer<typeof traycerProfileScopeSchema>;
