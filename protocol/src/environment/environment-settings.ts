import type {
  Capabilities,
  EnvironmentActor,
  EnvironmentBinding,
  EnvironmentVersion,
  TargetedOperation,
} from "./multi-environment";
import type {
  Revision,
  MonthlyTotals,
  Owner,
  TaskHome,
} from "./environment-operations";

export type ShareScope =
  | { kind: "here"; environmentId: string }
  | { kind: "fixed"; environmentIds: readonly string[] }
  | { kind: "includingFuture" };
export type SettingSource = {
  sourceId: string;
  version: Revision;
  scopeGeneration: Revision;
} & (
  | { kind: "secret" | "variable" | "connector" | "profile"; scope: ShareScope }
  | {
      kind: "skill";
      scope:
        | ShareScope
        | { kind: "all_users" }
        | { kind: "factory" | "bot"; id: string };
    }
);
export type SettingDestination = {
  target: EnvironmentVersion;
  capabilities: Capabilities;
  key: string;
  os: string | null;
  state: "following" | "exception" | "absent";
  itemRevision: Revision;
  sourceRevision: Revision;
  environmentRevision: Revision;
  secretVersion: Revision | null;
  grantRevision: Revision;
  policyRevision: Revision;
  rotationId: string | null;
  denyFloor: Revision;
  computers: readonly string[];
  domains: readonly string[];
  sandboxes: readonly string[];
};
export type ScopePreview = {
  operation: TargetedOperation;
  source: SettingSource;
  before: readonly SettingDestination[];
  after: readonly SettingDestination[];
  previousScope: SettingSource["scope"] | null;
  capabilities: Capabilities;
  conflicts: readonly {
    environmentId: string;
    kind: "name" | "wildcard" | "os" | "profile";
  }[];
  inverseOf: string | null;
};
export type ItemDelivery = {
  binding: EnvironmentBinding;
  incarnation: string;
  requiredRevision: Revision;
  appliedRevision: Revision | null;
  action: "apply" | "clear";
  receiptId: string | null;
};
export type ProfileDelivery = {
  profileId: string;
  referenceRevision: Revision;
  delivery: ItemDelivery;
} & (
  | {
      kind: "brokerAccess";
      keeperId: string;
      signInNumber: Revision;
      publicationRevision: Revision;
    }
  | {
      kind: "profileRecord";
      provider: "antigravity-cli";
      recordRevision: Revision;
    }
);
type ConnectorDestination = {
  environmentId: string;
  name: string;
  capabilities: Capabilities;
};
type InstallationVersion = {
  installationId: string;
  installationGeneration: Revision;
  scopeGeneration: Revision;
};
/** Filter destinations by name visibility before serialization. An omitted
 * recipient never means removal. Local absence keeps future sharing intact. */
export type ConnectorInventory = {
  owner: Owner;
  directoryRevision: Revision;
  environmentId: string | null;
  capabilities: Capabilities;
  destinations: readonly (ConnectorDestination & {
    singleTargetProviders?: string[];
  })[];
  installations: readonly (InstallationVersion & {
    provider: string;
    name: string;
    accountLabel: string | null;
    originEnvironmentId: string | null;
    capabilities: Capabilities;
    scope: "fixed" | "includingFuture";
    usedIn: readonly ConnectorDestination[];
    excluded: readonly ConnectorDestination[];
    available: boolean | null;
  })[];
};
type OwnerAction = Omit<TargetedOperation, "target"> & {
  owner: Owner;
  expectedDirectoryRevision: Revision;
};
export type ConnectorScopeChange = OwnerAction &
  InstallationVersion &
  (
    | { kind: "exclude" | "restore"; target: EnvironmentVersion }
    | { kind: "includingFuture" }
    | { kind: "fixed"; add: readonly string[]; remove: readonly string[] }
  );
export type ConnectorSetup = OwnerAction & {
  originEnvironmentId: string | null;
  provider: string;
  scope: Extract<ShareScope, { kind: "fixed" | "includingFuture" }>;
};
/** Callback resolves the server-held setup by operation ID. The provider
 * never gets to replace its owner, scope or initiating principal. */
export type ConnectorSetupReturn = Pick<
  ConnectorSetup,
  "operationId" | "owner"
> &
  (
    | {
        status: "cancelled" | "failed" | "expired" | "lostAccess";
        installation?: never;
      }
    | { status: "available" | "duplicate"; installation: InstallationVersion }
  );
export type ConnectorAttachment = {
  installationId: string;
  installationGeneration: Revision;
  credentialRevision: Revision;
  attachmentId: string;
  attachmentGeneration: Revision;
  environmentId: string;
  provider: string;
};
export type Listener = {
  ruleId: string;
  ruleRevision: Revision;
  botId: string;
  address: string;
  channel: string;
  paused: boolean;
};
export type ConnectorPreview = {
  operation: TargetedOperation;
  attachment: ConnectorAttachment;
  vendorReach: string;
  available: boolean;
  listeners: readonly Listener[];
  overlaps: { visibleNames: readonly string[]; hiddenCount: number };
  cost: string | null;
  affectedBots: readonly string[];
};
export type ConnectorReturn = Pick<
  TargetedOperation,
  "operationId" | "target"
> &
  (
    | {
        status: "cancelled" | "failed" | "expired" | "lostAccess";
        attachment?: never;
      }
    | {
        status:
          | "available"
          | "duplicate"
          | "lostAccess"
          | "detached"
          | "retired";
        attachment: ConnectorAttachment;
      }
  );
export type EgressPolicy<Rule> = {
  target: EnvironmentVersion;
  rules: readonly Rule[];
  capabilities: Capabilities;
  expectedRevision: Revision;
  committedRevision: Revision | null;
  delivery: "pending" | "applied" | "conflict";
};
export type SpendView = {
  target: EnvironmentVersion;
  totals: MonthlyTotals;
  payerId: string;
  remaining: string | null;
  overshoot: string;
  contacts: readonly string[];
  capabilities: Capabilities;
  thresholds: readonly (80 | 100)[];
  state:
    | "below"
    | "warned"
    | "reached"
    | "draining"
    | "asleep"
    | "resumeFailed";
  schedulesWaiting: boolean;
};
export type WorkContextRequest = {
  taskId: string;
  chatId: string;
  hostId: string;
};
export type TaskActor = { kind: "task"; taskId: string; hostId: string };
export type WorkContext = {
  home: TaskHome;
  actor: EnvironmentActor | TaskActor;
  target: EnvironmentVersion;
  binding: EnvironmentBinding;
};
export type WorkStart = {
  operation: Omit<TargetedOperation, "actor"> & { actor: WorkContext["actor"] };
  workId: string;
  workerIncarnation: string;
  binding: EnvironmentBinding;
  home: TaskHome;
  chatId: string;
};
export type WorkFinish = { start: WorkStart; stopEpisode: Revision };
export type WorkStatus = {
  workId: string;
  admissionId: string;
  stopEpisode: Revision;
} & (
  | { state: "pending" | "denied" | "cancelled" | "lost" | "finished" }
  | { state: "active"; workerIncarnation: string }
);

type SettingKey = {
  kind: string;
  key: string;
  os: string;
  itemRevision: Revision;
};
export type SettingList = {
  items: readonly (SettingKey & {
    source: SettingSource | null;
    state: SettingDestination["state"];
  })[];
};
export type SettingPreviewRequest = SettingKey & {
  operation: TargetedOperation;
  inverseOf?: string;
  scope: ShareScope;
  action:
    | "share"
    | "onlyHere"
    | "remove"
    | "follow"
    | "create"
    | "replace"
    | "retire";
};
export type SettingPreviewResult = {
  preview: ScopePreview;
  previewRef: string;
};
export type ScopedReplacement = {
  request: SettingPreviewRequest & {
    kind: "managed_profile";
    action: "onlyHere" | "replace";
  };
  previewRef: string;
};
/** Redeem once for the verified attempt and its original scoped preview. */
export type SignInAuthorization = {
  attemptId: string;
  authorizationId: string;
};
export type SettingCommitRequest = SettingPreviewRequest & {
  previewRef: string;
} & (
    | (ScopedReplacement["request"] & {
        signInAuthorization: SignInAuthorization;
        value?: never;
      } & ({ action: "onlyHere" } | { action: "replace"; inverseOf?: never }))
    | ({ signInAuthorization?: never } &
        // Null masks an ordinary variable. Omitting value on onlyHere preserves it.
        (
          | ({ kind: "variable"; value: null } & (
              | { action: "create" | "onlyHere" }
              | { action: "replace"; inverseOf?: never }
            ))
          | { action: "onlyHere"; value?: string }
          | { action: "create"; value: string }
          | { action: "replace"; value: string; inverseOf?: never }
          | { action: "replace"; inverseOf: string; value?: never }
          | { action: "share" | "remove" | "follow" | "retire"; value?: never }
        ))
  );
export type SettingStatusRequest = Pick<TargetedOperation, "operationId">;
export type ConnectorRetire = OwnerAction & InstallationVersion;
export type ConnectorSetupStart = {
  operationId: string;
  environmentId: string;
};
export type ConnectorCallback = Pick<ConnectorSetup, "operationId" | "owner">;
