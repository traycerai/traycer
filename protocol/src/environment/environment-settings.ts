import type {
  Capabilities,
  EnvironmentBinding,
  EnvironmentVersion,
  TargetedOperation,
} from "./multi-environment";
import type { Revision, MonthlyTotals } from "./environment-operations";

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
export type WorkStatus = {
  workId: string;
  admissionId: string;
  stopEpisode: Revision;
} & (
  | { state: "pending" | "denied" | "cancelled" | "lost" | "finished" }
  | { state: "active"; workerIncarnation: string }
);
