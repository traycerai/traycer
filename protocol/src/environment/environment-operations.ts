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
export type StatusRequest = OperationIdentity;
export type EnvironmentRename = TargetedOperation & { name: string };
export type EnvironmentDelete = TargetedOperation & {
  checklistRevision: Revision;
};
export type RequestAnswer = TargetedOperation & { requestId: string } & (
    | { answer: "approve"; role: LocalRole }
    | { answer: "decline" }
  );
export type EnvironmentCreateDraft = OperationIdentity & {
  owner: Owner;
  expectedDirectoryRevision: Revision;
  name: string;
  audience: "personal" | "everyone" | "chosen";
  chosen: readonly Pick<RosterMember, "seatId" | "memberId" | "role">[];
  copyFrom: EnvironmentVersion | null;
  /** Same units as MonthlyTotals. Null is unlimited and "0" stops starts. */
  initialLimit: MonthlyTotals["limit"];
};
export type EnvironmentCreate = EnvironmentCreateDraft & { previewRef: string };
type SharedName = {
  kind: "secret" | "variable" | "connector" | "profile" | "skill";
  name: string;
};
/** The opaque reference binds the draft and exact source versions, including
 * local exceptions. Only names and categories leave the settings service. */
export type EnvironmentCreatePreview = {
  operationId: string;
  previewRef: string;
  everywhere: readonly SharedName[];
  shared: readonly SharedName[];
  copied: readonly (
    | "models"
    | "providers"
    | "selectionGuide"
    | "approval"
    | "safety"
    | "sandbox"
    | "shell"
    | "setupScript"
  )[];
  peopleCount: number;
  roleCounts: Readonly<Record<string, number>>;
  capabilities: Capabilities;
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
  /** First counted UTC date for an existing Default during its upgrade month. */
  countedFromUtc?: string;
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
  // Project for the current reader. Omit hidden names, account identifiers and credentials.
  title?: string;
  detail?: string;
  itemId?: string;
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
  name?: string;
  seatId: string;
  memberId: string;
  teamRole: string;
  role: LocalRole;
  provenance: "inherited" | "explicit" | "snapshot";
};
export type EnvironmentCounts = {
  environmentId: string;
  peopleCount: number;
  computerCount: number | null;
  directoryRevision: Revision;
};
export type RosterChange = TargetedOperation &
  (
    | { kind: "leave" }
    | { kind: "remove"; seatId: string }
    | { kind: "add" | "role"; seatId: string; role: LocalRole }
    | { kind: "audience"; audience: "everyone" | "chosen" }
  );
export type RosterConfirmation = {
  change: RosterChange;
  previewRef: string;
  lastEditorConfirmed: boolean;
};
export type RosterPreview = {
  operation: TargetedOperation;
  audience: "everyone" | "chosen";
  members: readonly RosterMember[];
  peopleCount: number;
  computerCount: number;
  roleCounts: Readonly<Record<string, number>>;
  futureSeats: boolean;
  previewRef: string;
  lastEditorConfirmationRequired: boolean;
  joiningRoleCounts: Readonly<Record<string, number>>;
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
/** No invitation or seat exists yet when the sender chooses destinations. */
export type EnvironmentInvitation = OperationIdentity & {
  teamId: string;
  expectedDirectoryRevision: Revision;
  choices: readonly Pick<
    InviteChoice,
    "destination" | "role" | "intent" | "lockedDefault"
  >[];
};
export type EnvironmentInviteRequest = Omit<
  EnvironmentInvitation,
  "choices"
> & {
  recipients: readonly {
    email: string;
    role: "ADMIN" | "EDITOR" | "VIEWER";
    choices: EnvironmentInvitation["choices"];
  }[];
  paymentMethodId: string | null;
};
export type EnvironmentInviteOptions = {
  teamId: string;
  directoryRevision: Revision;
  options: readonly {
    destination: EnvironmentVersion;
    name: string;
    automatic: boolean;
    editable: boolean;
  }[];
};
export type EnvironmentPendingInvitation = {
  invitationId: string;
  seatId: string;
  teamId: string;
  teamName: string;
  role: "admin" | "editor" | "viewer";
  paidPlan: boolean;
};
export type EnvironmentAcceptRequest = OperationIdentity &
  Pick<EnvironmentPendingInvitation, "teamId" | "invitationId" | "seatId">;
export type InvitationLanding = Pick<
  InviteResult,
  "invitationId" | "seatId"
> & {
  teamId: string;
  results: readonly InviteResult[];
};
export type JoinRequest = {
  name?: string;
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
export type PlacementIntent = Pick<
  ComputerMove,
  "acceptanceId" | "source" | "destinationMode"
> & {
  operationId: string;
  destination: EnvironmentTarget;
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
  confirmationRef: string;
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
  // Only project visible changes. Never derive grants from the preview.
  previousAudienceSize?: number;
  gainedReaders?: readonly string[];
  lostReaders?: readonly string[];
  bots?: readonly { chatId: string; name: string }[];
  channels?: readonly { chatId: string; label: string; provider: string }[];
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
export type SendPreviewRequest = { operation: TargetedOperation } & (
  | { hostId: string; sandboxShape: null }
  | { hostId: null; sandboxShape: string }
);
export type SendPreview = {
  operation: TargetedOperation;
  selected: EnvironmentVersion;
  implied: EnvironmentVersion;
  execution: EnvironmentBinding | null;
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
    // Display only. A Move must select and authorize its own destination.
    label?: string;
    type?: string;
    destination?: string;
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

export type EnvironmentCandidate = Pick<
  RosterMember,
  "seatId" | "memberId" | "teamRole"
> & {
  name: string;
  environmentNames: readonly string[];
};
