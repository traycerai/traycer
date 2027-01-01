/** Payloads for the scoped method family. Each request consumes a negotiated
 * version. Projection and capability checks belong to the answering service. */
import type { DirectoryAuthorizedLookup } from "./directory-requests";
import type {
  Capabilities,
  EnvironmentActor,
  EnvironmentTarget,
  EnvironmentVersion,
  TargetedOperation,
} from "./directory";
import type { EnvironmentBinding, EnvironmentStanding } from "./standing";

export type LocalRole = string;
export type Owner = EnvironmentTarget["owner"];
/** Canonical unsigned decimal. Compare within one lineage as integers. */
export type Revision = string;
export type OwnerCapabilities = {
  owner: Owner;
  directoryRevision: Revision;
  capabilities: Capabilities;
};
type OperationIdentity = Omit<TargetedOperation, "target">;
export type EnvironmentCreate = OperationIdentity & {
  owner: Owner;
  expectedDirectoryRevision: Revision;
  name: string;
  audience: "personal" | "everyone" | "chosen";
  chosen: readonly Pick<RosterMember, "seatId" | "memberId" | "role">[];
  copyFrom: EnvironmentVersion | null;
};
export type EnvironmentCreated = Extract<
  OperationOutcome,
  { kind: "applied" }
> & { environmentId: string };
export type RequestState =
  | "eligible"
  | "pending"
  | "cancelled"
  | "declined"
  | "expired"
  | "approved";
export type Discovery = {
  environmentId: string;
  name: string;
  capabilities: Capabilities;
} & (
  | { ownRequest: "eligible"; ownRequestId: null }
  | { ownRequest: Exclude<RequestState, "eligible">; ownRequestId: string }
);
export type DiscoveryAction = OperationIdentity &
  Pick<Discovery, "environmentId"> &
  (
    | { kind: "askToJoin" }
    | { kind: "cancelRequest"; requestId: string }
    | {
        kind: "setSpendLimit";
        spendPolicyRevision: Revision;
        limit: string | null;
      }
    | { kind: "appointEditor"; seatId: string }
  );
// Integer thousandths of a millicredit. All three categories use the same scale.
export type MonthlyTotals = {
  monthUtc: string;
  resetAtMs: number;
  total: string;
  sandboxes: string;
  models: string;
  storage: string;
  limit: string | null;
  postingRevision: Revision;
  spendPolicyRevision: Revision;
};
export type SpendSummary = Discovery & {
  peopleCount: number;
  spend: MonthlyTotals;
};
export type DirectoryLookup =
  | DirectoryAuthorizedLookup
  | { kind: "discoverable"; entry: Discovery }
  | { kind: "billing"; entry: SpendSummary }
  | {
      kind:
        | "absent"
        | "denied"
        | "deleted"
        | "ownerMismatch"
        | "ambiguous"
        | "notFound"
        | "unavailable"
        | "unsupported";
    };
export type CursorScope = {
  viewer: EnvironmentActor;
  filterFingerprint: string;
  order: string;
  lastId: string;
  snapshot: Revision;
  access: readonly EnvironmentVersion[];
};
export type HistoryEntry = {
  eventId: string;
  operationId: string;
  actorRef: string | null;
  action: string;
  atMs: number;
  visibleChanges: readonly {
    environmentId: string;
    before: Revision | null;
    after: Revision | null;
  }[];
};
export type RosterMember = {
  seatId: string;
  memberId: string;
  teamRole: string;
  role: LocalRole;
  provenance: "inherited" | "explicit" | "snapshot";
};
export type RosterPreview = {
  operation: TargetedOperation;
  audience: "everyone" | "chosen";
  members: readonly RosterMember[];
  peopleCount: number;
  computerCount: number;
  roleCounts: Readonly<Record<string, number>>;
  futureSeats: boolean;
  changedSeatIds: readonly string[];
  affectedInviteIds: readonly string[];
  capabilities: Capabilities;
};
export type InviteChoice = {
  invitationId: string;
  seatId: string;
  authorizer: EnvironmentActor;
  destination: EnvironmentVersion;
  lockedDefault: boolean;
  intent: "automatic" | "explicit";
  role: LocalRole;
};
export type InviteResult = {
  invitationId: string;
  seatId: string;
  environmentId: string;
} & (
  | { kind: "landed"; role: LocalRole }
  | {
      kind: "omitted";
      reason:
        | "audienceChanged"
        | "authorizerLostAccess"
        | "seatReplaced"
        | "confirmationRequired"
        | "expired";
    }
);
export type JoinRequest = {
  requestId: string;
  seatId: string;
  environmentId: string;
} & (
  | { state: "approved"; role: LocalRole }
  | { state: Exclude<RequestState, "approved" | "eligible"> }
);
export type AccessLoss =
  | { kind: "membershipLost" | "denied"; join: Discovery | null }
  | {
      kind:
        | "seatLost"
        | "demoted"
        | "hostDeparted"
        | "unavailable"
        | "deleted"
        | "moved";
    };
export type OperationOutcome = { operationId: string } & (
  | { kind: "applied"; receiptId: string; effectIds: readonly string[] }
  | { kind: "cancelled" | "confirmedNotApplied"; receiptId: string }
  | { kind: "pending" | "pendingRecovery" | "unknown" }
  | { kind: "stalePreview"; changed: readonly string[] }
  | { kind: "upgradeRequired"; capability: string; minimumVersion: string }
  | { kind: "denied"; loss: AccessLoss }
  | {
      kind: "spendLimit";
      totals: MonthlyTotals;
      remaining: string;
      overshoot: string;
      contacts: readonly string[];
    }
  | {
      kind:
        | "authorityUnavailable"
        | "intentConflict"
        | "bindingMismatch"
        | "moveRequired"
        | "nameConflict"
        | "lastRequiredRole"
        | "vacancyFilled"
        | "alreadyAnswered"
        | "staleCursor"
        | "staleSeat"
        | "undoConflict"
        | "collision"
        | "reauthorizationRequired"
        | "taskLimit"
        | "wallet"
        | "allowance"
        | "totalsUnavailable"
        | "privateBlocker";
    }
);
export type InstallTarget = {
  tokenId: string;
  minter: EnvironmentActor;
  target: EnvironmentVersion;
  expiresAtMs: number;
};
export type PeerGrant = {
  grantId: string;
  scope: string;
  origin: EnvironmentBinding;
  destination: EnvironmentBinding;
  principal:
    | { kind: "computer" }
    | {
        kind: "actor";
        actor: EnvironmentActor;
        subject: EnvironmentStanding["subject"];
        grantRevision: Revision;
      }
    | {
        kind: "starter";
        starterRef: string;
        subject: EnvironmentStanding["subject"];
        grantRevision: Revision;
      };
  expiresAtMs: number;
};
export type ComputerMove = {
  operation: TargetedOperation;
  acceptanceId: string;
  source: EnvironmentBinding;
  sourceVersion: EnvironmentVersion;
  destinationMode: EnvironmentBinding["mode"];
  planVersion: number;
  planHash: string;
  manifestHash: string;
  snapshotHash: string;
  itemRevision: Revision;
  skillRevision: Revision;
  overrideRevision: Revision;
  giver: { givenByUserId: string; givenAtSharingGeneration: number } | null;
  disclosure: {
    users: readonly string[];
    files: readonly string[];
    settings: readonly string[];
    credentials: readonly string[];
    stoppedChats: readonly string[];
  };
};
export type PlacementStatus = { operationId: string; acceptanceId: string } & (
  | {
      state:
        | "acceptanceNeeded"
        | "draining"
        | "cancelled"
        | "pendingRecovery"
        | "ineligible";
    }
  | {
      state: "committedCurrent" | "committedSuperseded";
      decisionId: string;
      receiptId: string;
      result: EnvironmentBinding;
      current: EnvironmentBinding;
    }
);
export type TaskHome = {
  taskId: string;
  homeEnvironmentId: string;
  homeRevision: Revision;
};
export type TaskCreate = {
  operation: TargetedOperation;
  itemId: string;
  taskId: string;
  type: "epic" | "phase";
  parent: TaskHome | null;
  execution: EnvironmentBinding | null;
  payerId: string;
  creationId: string | null;
} & (
  | { receiverNamespace: null; restoreEpoch: null }
  | { receiverNamespace: string; restoreEpoch: string }
);
export type TaskRow = {
  home: TaskHome;
  origin: "environment" | "shared" | "local";
  owner: Owner;
  name: string;
  title: string;
  snippet: string | null;
  chatId: string | null;
  botId: string | null;
  pinned: boolean;
  activityAtMs: number;
};
export type TaskPage = {
  rows: readonly TaskRow[];
  count: number;
  facets: Readonly<Record<string, number>>;
  nextCursor: string | null;
};
export type TaskMove = {
  operation: TargetedOperation;
  moveId: string;
  source: EnvironmentVersion;
  home: TaskHome;
  sharingRevision: Revision;
  sourceCapabilities: Capabilities;
  destinationCapabilities: Capabilities;
  taskAllowed: boolean;
  receiver: EnvironmentBinding;
  canAdopt: boolean;
  transfer: "personalInPlace" | "teamSibling" | "crossOwner";
  dependencyFingerprint: string;
  changedReaders: readonly string[];
  chats: readonly string[];
  retainedShares: readonly string[];
  pausedBots: readonly string[];
  pausedChannels: readonly string[];
  setup: readonly string[];
  excludedSandboxes: readonly string[];
  payerId: string;
};
export type TaskMoveStatus = { operationId: string; moveId: string } & (
  | { state: "blocked" | "frozen" | "decisionPending" | "cancelled" }
  | {
      state: "adoptionPending" | "ready";
      receiptId: string;
      home: TaskHome;
      receiver: EnvironmentBinding;
      chats: readonly { chatId: string; epoch: Revision; adopted: boolean }[];
    }
);
export type SendPreview = {
  operation: TargetedOperation;
  selected: EnvironmentVersion;
  implied: EnvironmentVersion;
  execution: EnvironmentBinding;
  hostName: string;
  location: string;
  audience: "everyone" | "chosen" | "personal";
  readerCount: number;
  readers: string;
  payerId: string;
  payerName: string;
  quote: { shape: string; pricePerHour: string; currency: string } | null;
  totals: MonthlyTotals;
  remaining: string | null;
  expiresAtMs: number;
  confirmationRef: string;
};
export type DraftPlacement = {
  actor: EnvironmentActor;
  windowId: string;
  draftId: string;
  generation: Revision;
  home: TaskHome | null;
  target: EnvironmentVersion;
  execution: EnvironmentBinding | null;
  payerId: string;
  priorRoute: string;
};
export type Checklist = {
  target: EnvironmentVersion;
  isDefault: boolean;
  revision: Revision;
  state: "occupied" | "closing" | "ready" | "deleted";
  blockers: readonly {
    dependencyId: string;
    kind:
      | "task"
      | "bot"
      | "computer"
      | "sandbox"
      | "automation"
      | "build"
      | "storage"
      | "item"
      | "rule"
      | "install"
      | "keeper"
      | "pendingWork";
    count: number;
    actions: readonly string[];
  }[];
  survivingShares: readonly string[];
};
