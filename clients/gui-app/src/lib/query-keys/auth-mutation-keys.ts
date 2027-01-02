export const authMutationKeys = {
  verifyHostKey: (hostId: string) => ["auth", "verifyHostKey", hostId] as const,
  keepLocal: (hostId: string) => ["auth", "keep-local", hostId] as const,
  claimTeamComputer: (environmentId: string) =>
    ["auth", "claimTeamComputer", environmentId] as const,
  revalidateContextAfterInvalidation: (userId: string | null) =>
    ["auth", "revalidateContextAfterInvalidation", userId] as const,
  signOut: () => ["auth", "signOut"] as const,
  signIn: () => ["auth", "signIn"] as const,
  signInWithLinkCode: () => ["auth", "signInWithLinkCode"] as const,
  respondLinkLogin: () => ["auth", "respondLinkLogin"] as const,
  openVerificationPage: () => ["auth", "openVerificationPage"] as const,
  // "Update now" / auto-policy toggle /
  // "Apply now — ends N sessions", scoped per host so concurrent writes to
  // different rows never share a pending state.
  updateHostVersionPolicy: (hostId: string) =>
    ["auth", "updateHostVersionPolicy", hostId] as const,
  updateHostVersionPolicyBatch: (userId: string | null) =>
    ["auth", "updateHostVersionPolicyBatch", userId] as const,
  // "Remove from account" — per host for the same reason as the policy write
  // above, and never named "deregister" outside the transport layer (the GUI
  // uses that word for OS-service deregistration).
  deregisterHostFromAccount: (hostId: string) =>
    ["auth", "deregisterHostFromAccount", hostId] as const,
  removeHostForGood: (hostId: string) =>
    ["auth", "removeHostForGood", hostId] as const,
  revokeUserSession: (familyId: string) =>
    ["auth", "revokeUserSession", familyId] as const,
  revokeAllSessions: () => ["auth", "revokeAllSessions"] as const,
  claimCreditOffer: () => ["auth", "claimCreditOffer"] as const,
  openBillingPortal: () => ["auth", "openBillingPortal"] as const,
  sendEmailCode: () => ["auth", "sendEmailCode"] as const,
  updateUserEmail: () => ["auth", "updateUserEmail"] as const,
  requestStepUpChallenge: () => ["auth", "requestStepUpChallenge"] as const,
  verifyStepUpChallenge: () => ["auth", "verifyStepUpChallenge"] as const,
};
