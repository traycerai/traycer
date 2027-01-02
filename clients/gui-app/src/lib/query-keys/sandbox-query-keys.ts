import type { SandboxBooking } from "@traycer/protocol/host/sandbox-booking";
import type { SandboxCatalogueReadinessRequest } from "@traycer/protocol/host/sandbox-control";

/**
 * Query and mutation keys for the sandbox control plane (`/api/sandboxes`),
 * read through `AuthService` like the host registry.
 */
export const sandboxQueryKeys = {
  // UNDER the `registeredHostsAll` prefix on purpose: a sandbox row and its
  // host-list row describe one machine, so the directory's liveness tick
  // (`onRegistryPollTick`) refreshes both. Keyed to the live AuthService and
  // signed-in user for the reason `authQueryKeys.registeredHosts` gives.
  list: (authService: object, userId: string | null): readonly unknown[] => [
    "auth",
    "registered-hosts",
    "sandboxes",
    authService,
    userId,
  ],
  bookings: (
    auth: object | null,
    userId: string | null,
    environmentId: string | null,
    payer: SandboxBooking["payer"] | null,
  ): readonly unknown[] => [
    "auth",
    "sandbox-bookings",
    auth,
    userId,
    environmentId,
    payer?.kind,
    payer?.id,
  ],
  listAll: (): readonly unknown[] => ["auth", "registered-hosts", "sandboxes"],
  listMissing: (): readonly unknown[] => [
    "auth",
    "registered-hosts",
    "sandboxes",
    "missing",
  ],
  // NOT under `registeredHostsAll`: the cost route reads each sandbox's
  // ledger, so it must not ride the directory's liveness tick. It refreshes
  // on focus and on the events `useRefreshSandboxCosts` names.
  costs: (authService: object, userId: string | null): readonly unknown[] => [
    "auth",
    "sandbox-costs",
    authService,
    userId,
  ],
  cost: (
    authService: object,
    userId: string | null,
    sandboxId: string,
  ): readonly unknown[] => [
    "auth",
    "sandbox-cost",
    authService,
    userId,
    sandboxId,
  ],
  costMissing: (): readonly unknown[] => ["auth", "sandbox-cost", "missing"],
  // How one sandbox ended. Not under `registeredHostsAll`: a destroyed
  // sandbox's answer is final, so no tick reads it again. The user id sits
  // past the part of a key the query log prints.
  end: (
    authService: object,
    userId: string | null,
    sandboxId: string,
  ): readonly unknown[] => [
    "auth",
    "sandbox",
    "end",
    authService,
    userId,
    sandboxId,
  ],
  revokedHost: (
    auth: object | null,
    userId: string | null,
    hostId: string | null,
    sandboxId: string | null,
  ): readonly unknown[] => [
    "auth",
    "sandbox",
    "revoked-host",
    auth,
    userId,
    hostId,
    sandboxId,
  ],
  // One sandbox's live lifecycle row during start and delivery. Not under
  // `registeredHostsAll`: directory ticks must not fan out per sandbox.
  row: (
    authService: object,
    userId: string | null,
    sandboxId: string,
  ): readonly unknown[] => [
    "auth",
    "sandbox",
    "row",
    authService,
    userId,
    sandboxId,
  ],
  rowMissing: (): readonly unknown[] => ["auth", "sandbox", "row", "missing"],
  detail: (
    authService: object | null,
    userId: string | null,
    sandboxId: string,
  ): readonly unknown[] => [
    "auth",
    "sandbox",
    "detail",
    authService,
    userId,
    sandboxId,
  ],
  // Under `registeredHostsAll` like the list: the Automations row is a host
  // list row once it exists, so the same tick and the same invalidation
  // refresh it.
  // Per environment: a team's pods are one read per team, shared by every
  // pod card of it; `null` is the person's own Automations host.
  automation: (
    authService: object,
    userId: string | null,
    environmentId: string | null,
  ): readonly unknown[] => [
    "auth",
    "registered-hosts",
    "sandbox-automation",
    authService,
    userId,
    environmentId,
  ],
  automationMissing: (): readonly unknown[] => [
    "auth",
    "registered-hosts",
    "sandbox-automation",
    "missing",
  ],
  costsAll: (): readonly unknown[] => ["auth", "sandbox-costs"],
  costsMissing: (): readonly unknown[] => ["auth", "sandbox-costs", "missing"],
  catalogue: (
    authService: object,
    userId: string | null,
    context: SandboxCatalogueReadinessRequest | null,
  ): readonly unknown[] => [
    "auth",
    "sandbox-catalogue",
    authService,
    userId,
    context,
  ],
  catalogueMissing: (): readonly unknown[] => [
    "auth",
    "sandbox-catalogue",
    "missing",
  ],
  traycerModels: (
    authService: object,
    userId: string | null,
  ): readonly unknown[] => ["auth", "traycer-models", authService, userId],
  teamBalances: (): readonly unknown[] => ["auth", "team-balance"],
  payerCredits: (verification: object): readonly unknown[] => [
    "auth",
    "payer-credits",
    verification,
  ],
  teamBalance: (
    authService: object | null,
    userId: string | null,
    providerHandle: string,
  ): readonly unknown[] => [
    "auth",
    "team-balance",
    authService,
    userId,
    providerHandle,
  ],
  traycerModelsMissing: (): readonly unknown[] => [
    "auth",
    "traycer-models",
    "missing",
  ],
  // The broker's grants summary for one sandbox host. Not under
  // `registeredHostsAll`: it is a read of authn's grant set, refreshed on
  // focus, never on the directory's liveness tick.
  grants: (
    authService: object,
    userId: string | null,
    environmentId: string | null,
    hostId: string,
  ): readonly unknown[] => [
    "auth",
    "sandbox-grants",
    authService,
    userId,
    environmentId,
    hostId,
  ],
  // A team's environment id: fixed once created, so read once per team per
  // session, and only for a team the person picked.
  teamEnvironment: (
    authService: object,
    userId: string | null,
    teamId: string,
  ): readonly unknown[] => [
    "auth",
    "team-environment",
    authService,
    userId,
    teamId,
  ],
  teamEnvironmentAll: (): readonly unknown[] => ["auth", "team-environment"],
  teamEnvironmentMissing: (): readonly unknown[] => [
    "auth",
    "team-environment",
    "missing",
  ],
  grantsMissing: (): readonly unknown[] => [
    "auth",
    "sandbox-grants",
    "missing",
  ],
};

const sandboxDestroyMutationPrefix = ["auth", "sandbox", "destroy"] as const;
const sandboxVerbMutationPrefix = ["auth", "sandbox", "verb"] as const;

export const sandboxMutationKeys = {
  history: (userId: string, sandboxId: string) =>
    ["auth", "sandbox", "history", userId, sandboxId] as const,
  // Per account: a create can run for minutes, and one started by another
  // account (before a sign-out) must not hold this account's create form.
  create: (userId: string | null) =>
    ["auth", "sandbox", "create", userId] as const,
  destroys: () => sandboxDestroyMutationPrefix,
  // Per sandbox, so two destroys never share a pending state.
  destroy: (sandboxId: string) =>
    [...sandboxDestroyMutationPrefix, sandboxId] as const,
  // Per sandbox, like destroy: the card's suspend / resume / stop / start.
  verbs: () => sandboxVerbMutationPrefix,
  verb: (sandboxId: string) =>
    [...sandboxVerbMutationPrefix, sandboxId] as const,
  /** Every cancel of a wait this account sent for the sandbox. */
  cancelWakes: (userId: string | null, sandboxId: string) =>
    ["auth", "sandbox", "cancel-wake", userId, sandboxId] as const,
  cancelWake: (userId: string | null, sandboxId: string, operationId: string) =>
    ["auth", "sandbox", "cancel-wake", userId, sandboxId, operationId] as const,
  // Per sandbox: a setup draft's release stopping the sandbox it made. Not
  // under `verb`: the pending-send line counts every pending mutation under
  // that prefix as its own Stop in flight.
  releaseStop: (sandboxId: string) =>
    ["auth", "sandbox", "release-stop", sandboxId] as const,
  // Per sandbox, like destroy: the rename and the idle and resting periods.
  patch: (sandboxId: string) =>
    ["auth", "sandbox", "patch", sandboxId] as const,
  // Per sandbox, like destroy.
  keep: (sandboxId: string) => ["auth", "sandbox", "keep", sandboxId] as const,
  // Per HOST: the tab open that wakes it knows the host, not the sandbox id.
  wake: (hostId: string) => ["auth", "sandbox", "wake", hostId] as const,
  // Per HOST, like wake: the host lists catching up with a wake that landed.
  wakeCatchUp: (hostId: string) =>
    ["auth", "sandbox", "wake-catch-up", hostId] as const,
  // Per account, like create: the first open creates the row and can take
  // minutes.
  automationOpen: (userId: string | null) =>
    ["auth", "sandbox", "automation-open", userId] as const,
  // A row Retry owns both its pod lookup and wake for the clicked account and pod.
  automationRetry: (
    userId: string | null,
    environmentId: string | null,
    sandboxId: string | null,
  ) =>
    [
      "auth",
      "sandbox",
      "automation-retry",
      userId,
      environmentId,
      sandboxId,
    ] as const,
  // A host RPC, not a control-plane call: the sandbox host repairs itself.
  repairGuestConfiguration: () =>
    ["host.sandbox.repairGuestConfiguration"] as const,
  // Guest-only fallback stays outside the combined settings operation key.
  repairGuestSetupOn: (hostId: string) =>
    ["host.sandbox.repairGuestConfiguration", hostId, "guest-only"] as const,
  // Per host: Settings' `Retry applying` on one listed sandbox.
  repairGuestConfigurationOn: (hostId: string) =>
    ["host.sandbox.repairGuestConfiguration", hostId] as const,
  // Per account: Settings' batch Destroy over the ticked rows.
  destroyBatch: (userId: string | null) =>
    ["auth", "sandbox", "destroy-batch", userId] as const,
};
