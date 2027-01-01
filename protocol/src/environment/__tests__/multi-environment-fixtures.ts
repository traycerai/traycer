const owner = { kind: "team", teamId: "team" };
const environmentId = "env_00000000000000000000000001";
const placement = { owner, environmentId, generation: "1" };
const target = {
  ...placement,
  directoryRevision: "4",
  rosterRevision: "3",
  audienceRevision: "1",
  accessRevision: "5",
};
const now = "2026-01-01T00:00:00.000Z";
const user30 = {
  user: {
    id: "person",
    name: "Reader",
    providerId: "provider",
    providerHandle: "reader",
    providerType: "GITHUB",
    email: null,
    avatarUrl: null,
    activatedAt: null,
    createdAt: now,
    updatedAt: now,
    lastSeenAt: null,
    privacyMode: false,
    isLearningEnabled: true,
  },
  userSubscription: {
    id: "subscription",
    userID: "person",
    orgID: null,
    teamID: null,
    customerId: "payer",
    createdAt: now,
    updatedAt: now,
    subscriptionExpiry: null,
    trialEndsAt: null,
    subscriptionStatus: "PRO",
    hasPaymentMethod: true,
    isInTrial: false,
    rechargeRateSeconds: 3600,
  },
  payAsYouGoUsage: { allowPayAsYouGo: false },
  teamSubscriptions: [],
  environments: { personal: null, teams: [{ teamId: "team", environmentId }] },
  actingAs: { environmentId },
};
export const user30Bytes = JSON.stringify(user30);
export const directory = {
  authorized: [
    {
      ...target,
      isDefault: true,
      name: "Default",
      role: "viewer",
      capabilities: ["read"],
      audience: "everyone",
      orderKey: "a",
    },
  ],
  owners: [
    {
      owner,
      capabilities: ["createEnvironment"],
      total: 2,
      seatId: "seat",
      directoryRevision: "4",
    },
  ],
  nextCursor: null,
};
export const user31Bytes = JSON.stringify({
  ...user30,
  environments: { ...user30.environments, directory },
});
const standing = {
  version: 1,
  credentialRef: "session",
  seatId: "seat",
  binding: {
    ...placement,
    hostId: "host",
    kind: "personal",
    mode: "team",
    boundEnvironmentId: environmentId,
    sharingGeneration: 2,
    remoteAccessEpoch: 9,
    movingAcceptanceId: null,
  },
  subject: {
    environmentId,
    personId: "person",
    lastCut: "3",
    tokenVersionFloor: 2,
    validAfterMs: 0,
  },
  teamRole: "member",
  ownerCapabilities: [],
  accessRevision: "5",
  rosterRevision: "3",
  rosterCursor: "cursor",
  authority: {
    kind: "granted",
    role: "viewer",
    capabilities: ["read"],
    grantRevision: "5",
  },
};
export const readBytes = JSON.stringify(standing);
export const changeBytes = JSON.stringify({
  ...standing,
  accessRevision: "6",
  rosterRevision: "4",
  rosterCursor: "next",
  authority: {
    kind: "granted",
    role: "viewer",
    capabilities: ["read", "changeSettings"],
    grantRevision: "6",
  },
});
export const targetBytes = JSON.stringify({
  operationId: "op",
  fingerprint: "payload",
  actor: { personId: "person", seatId: "seat", actingAs: environmentId },
  target,
});
