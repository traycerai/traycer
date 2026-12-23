/**
 * A member of an environment as its member directory knows them: their name,
 * null when they have set none, and their picture, null when they have none.
 */
export interface DirectoryMember {
  readonly displayName: string | null;
  readonly avatarUrl: string | null;
}

/**
 * The seam an environment's member directory plugs into: given a user id it
 * answers that member, or `null` when it does not know them.
 */
export type MemberResolver = (userId: string) => DirectoryMember | null;

/** No member directory is readable, so another member shows as their id. */
export const UNRESOLVED_MEMBERS: MemberResolver = () => null;
