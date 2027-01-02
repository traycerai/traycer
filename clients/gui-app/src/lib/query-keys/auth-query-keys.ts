/**
 * Query-key builders for non-Traycer Host `AuthService` reads.
 */
export const authQueryKeys = {
  whatsNewClaim: (userId: string | null): readonly unknown[] => [
    "auth",
    "whats-new-claim",
    userId,
  ],
  whatsNewOpenedByHand: (userId: string | null): readonly unknown[] => [
    "auth",
    "whats-new-opened-by-hand",
    userId,
  ],
  hostOwnership: (
    auth: object | null,
    userId: string | null,
    hostId: string | null,
  ): readonly unknown[] => ["auth", "host-ownership", auth, userId, hostId],
  // A give's owner, read after a status answer that no longer shows its attempt.
  hostOwnershipAfterGiveStatus: (read: {
    readonly give: {
      readonly auth: object | null;
      readonly userId: string | null;
      readonly hostId: string | null;
    } | null;
    readonly attemptKey: string;
    readonly statusAnsweredAt: number | null;
  }): readonly unknown[] => [
    "auth",
    "host-ownership-after-give-status",
    read.give?.auth ?? null,
    read.give?.userId ?? null,
    read.give?.hostId ?? null,
    read.attemptKey,
    read.statusAnsweredAt,
  ],
  hostOwnershipAll: (): readonly unknown[] => ["auth", "host-ownership"],
  claimOffer: (
    auth: object | null,
    userId: string | null,
    hostId: string | null,
    environmentId: string,
  ) => ["auth", "claim-offer", auth, userId, hostId, environmentId] as const,
  claimPlacementsFor: (userId: string) =>
    ["auth", "claim-placement", userId] as const,
  claimPlacement: (
    auth: object | null,
    userId: string | null,
    hostId: string,
  ) => ["auth", "claim-placement", userId, auth, hostId] as const,
  teamComputers: (
    auth: object | null,
    userId: string | null,
    environmentId: string,
  ): readonly unknown[] => [
    "auth",
    "team-computers",
    auth,
    userId,
    environmentId,
  ],
  /** A claimed computer's cover and the team's own screens share the entry. */
  claimedComputers: (
    auth: object | null,
    userId: string | null,
    environmentId: string,
  ): readonly unknown[] => [
    "auth",
    "claimed-computers",
    auth,
    userId,
    environmentId,
  ],
  environmentPerson: (
    auth: object | null,
    viewerId: string | null,
    environmentId: string | null,
    userId: string,
  ): readonly unknown[] => [
    "auth",
    "environment-person",
    auth,
    viewerId,
    environmentId,
    userId,
  ],
  environmentInvitations: (
    authService: object | null,
    userId: string,
  ): readonly unknown[] => [
    "auth",
    "environment-invitations",
    authService,
    userId,
  ],
  // PREFIX over every `environmentInvitations` entry, whatever AuthService or
  // user it is keyed to, for a caller that holds neither — cancelling the
  // invitations read in flight, say, where what has to stop is whichever
  // entry is answering it in this window.
  environmentInvitationsAll: (): readonly unknown[] => [
    "auth",
    "environment-invitations",
  ],
  // `authService: object` keys the query to the live AuthService instance,
  // mirroring the runner-host `traycerCli` keying. Prefix-stable so a broad
  // `["auth"]` invalidation still drops it.
  user: (authService: object): readonly unknown[] => [
    "auth",
    "user",
    authService,
  ],
  // The cross-device host registry + live status.
  // Keyed to the signed-in user like `userSessions`, and for the same reason:
  // an AuthService survives account changes, so without the user id the
  // previous account's cached host list (names, ids, platforms) would be
  // served to its replacement until a refetch landed. `null` is the
  // signed-out placeholder — the query is disabled then, the key only has to
  // not collide with a real user's entry.
  registeredHosts: (
    authService: object,
    userId: string | null,
  ): readonly unknown[] => ["auth", "registered-hosts", authService, userId],
  // PREFIX over every `registeredHosts` entry, whatever AuthService or user
  // it is keyed to. The directory's poll is the app's ONE liveness timer
  // and invalidates through this prefix. It runs outside
  // React and holds no AuthService reference, so it cannot build the exact
  // key - and it does not need to, because "the host registry may have
  // moved" is true of every entry in the family at once.
  registeredHostsAll: (): readonly unknown[] => ["auth", "registered-hosts"],
  // Devices & Sessions account-security list, keyed to both the live
  // AuthService and signed-in user. An AuthService survives account changes,
  // so the user id is required to keep an old account's promise/cache from
  // becoming visible to its replacement.
  userSessions: (authService: object, userId: string): readonly unknown[] => [
    "auth",
    "user-sessions",
    authService,
    userId,
  ],
  // "Link mobile app" one-time code, keyed to the live AuthService and signed-in
  // user like `userSessions`. The query re-mints on an interval while the
  // panel is open; keying by user keeps a previous account's still-cached
  // code from ever rendering for its replacement.
  linkLoginCode: (authService: object, userId: string): readonly unknown[] => [
    "auth",
    "link-login-code",
    authService,
    userId,
  ],
  // Settings ▸ Billing's claimable offers, keyed to the live AuthService and
  // signed-in user like `userSessions`, so one account's offers never render
  // for its replacement.
  creditOffers: (authService: object, userId: string): readonly unknown[] => [
    "auth",
    "credit-offers",
    authService,
    userId,
  ],
  creditOffersMissing: (): readonly unknown[] => [
    "auth",
    "credit-offers",
    "missing",
  ],
  creditTransactions: (read: {
    readonly auth: object;
    readonly userId: string | null;
    readonly from: string;
    readonly to: string | null;
  }): readonly unknown[] => [
    "auth",
    "credit-transactions",
    read.auth,
    read.userId,
    read.from,
    read.to,
  ],
  referrals: (auth: object, userId: string | null): readonly unknown[] => [
    "auth",
    "referrals",
    auth,
    userId,
  ],
  /** The role is in the key, so an admin's answer ends with the role. */
  billingPlan: (read: {
    readonly auth: object;
    readonly userId: string;
    readonly account: string;
    readonly role: string;
  }): readonly unknown[] => [
    "auth",
    "billing-plan",
    read.auth,
    read.userId,
    read.account,
    read.role,
  ],
  billingPlanMissing: (): readonly unknown[] => [
    "auth",
    "billing-plan",
    "missing",
  ],
  // Stable, disabled key for when no `AuthService` binding is available yet
  // (mirrors `uiQueryKeys.hostPickerMissing`).
  registeredHostsMissing: (): readonly unknown[] => [
    "auth",
    "registered-hosts",
    "missing",
  ],
  userSessionsMissing: (): readonly unknown[] => [
    "auth",
    "user-sessions",
    "missing",
  ],
  linkLoginCodeMissing: (): readonly unknown[] => [
    "auth",
    "link-login-code",
    "missing",
  ],
  // The minter's watch on one displayed code — keyed by the code itself so
  // rotation naturally starts a fresh watch.
  linkLoginStatus: (
    authService: object,
    userId: string,
    code: string,
  ): readonly unknown[] => [
    "auth",
    "link-login-status",
    authService,
    userId,
    code,
  ],
  linkLoginStatusMissing: (): readonly unknown[] => [
    "auth",
    "link-login-status",
    "missing",
  ],
};
