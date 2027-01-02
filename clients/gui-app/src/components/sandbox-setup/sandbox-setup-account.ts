import { z } from "zod";
import {
  errorBodyCode,
  sendEnvironmentRequestWithBearer,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";

const osSchema = z.enum(["linux", "windows", "macos"]);
export type SandboxSetupOs = z.infer<typeof osSchema>;

export function sandboxSetupRepositoryKey(
  repository: SandboxSetupRepository,
): string {
  return `${repository.owner}/${repository.repo}`.toLowerCase();
}

export interface SandboxSetupTarget {
  readonly environmentId: string;
  readonly os: SandboxSetupOs;
}

const setupSchema = z.object({
  enabled: z.boolean(),
  turnOnCount: z.int().nonnegative(),
});
const authorSchema = z.object({
  userId: z.uuid(),
  displayName: z.string().nullable(),
});
const repositorySchema = z.object({
  owner: z.string().min(1),
  repo: z.string().min(1),
});
export type SandboxSetupRepository = z.infer<typeof repositorySchema>;
const approvalSchema = z.object({
  environmentId: z.string(),
  os: osSchema,
  versionId: z.uuid(),
  turnOnCount: z.int().nonnegative(),
  approvalNumber: z.int().positive(),
});
export type SandboxSetupApprovedVersion = z.infer<typeof approvalSchema>;

const versionReferenceSchema = z.object({
  versionId: z.uuid(),
  versionNumber: z.int().positive().optional(),
});
export type SandboxSetupVersionReference = z.infer<
  typeof versionReferenceSchema
>;

export const sandboxSetupVersionStatusSchema = z.object({
  versionId: z.uuid(),
  os: osSchema,
  state: z.enum(["ready", "sent", "approved", "discarded"]),
  current: z.boolean(),
  replaced: z.boolean(),
  sender: authorSchema.nullable(),
  approver: authorSchema.nullable(),
  discarder: authorSchema.nullable(),
  // An older account service sends none of the fields below, and a proposal
  // written before versions were counted has no number.
  versionNumber: z.int().positive().optional(),
  /** The proposal the same chat made before this one. */
  previousVersion: versionReferenceSchema.optional(),
  /**
   * The version that took this one's place, after which it can be neither
   * saved nor restored. An open one is then `discarded` with no `discarder`,
   * and a saved one stays `approved`.
   */
  replacedBy: versionReferenceSchema.optional(),
  approvedAt: z.iso.datetime().optional(),
  /** When somebody discarded it, or a newer version took its place. */
  discardedAt: z.iso.datetime().optional(),
  sentAt: z.iso.datetime().optional(),
  /** `discarder` turned a sent version down, for good. */
  declined: z.boolean().optional(),
});
export type SandboxSetupVersionStatus = z.infer<
  typeof sandboxSetupVersionStatusSchema
>;

const versionViewSchema = z.object({
  ...sandboxSetupVersionStatusSchema.shape,
  baseVersionId: z.uuid().nullable(),
  sourceHostId: z.uuid().nullable(),
  sourceTaskId: z.string().nullish(),
  sourceChatId: z.string().optional(),
  author: authorSchema.nullable(),
  proposalRepositories: z.array(repositorySchema),
  baseScript: z.string().nullable(),
  /** Absent without a previous version, or with one the viewer cannot read. */
  previousScript: z.string().optional(),
  /** The sender's words, for the sender and the people who can save. */
  note: z.string().optional(),
  /** Why it was turned down, for the same people. */
  declineReason: z.string().optional(),
  content: z.object({
    script: z.string(),
    needsSecrets: z.boolean(),
    repositories: z.array(repositorySchema),
    /** Which repository asked for each tool, one entry per repository. */
    repositoryVersions: z.array(
      z.object({
        tool: z.string(),
        version: z.string(),
        repository: repositorySchema,
      }),
    ),
    card: z.object({
      summary: z.string(),
      /** What this version adds to the one before it. */
      changeSummary: z.string().optional(),
      // A proposal written before the optional fields below carries none.
      installed: z.array(
        z.object({
          tool: z.string(),
          version: z.string(),
          /** As `owner/repo`: whose checkouts resolve this tool. */
          repositories: z.array(z.string()).optional(),
          unpinned: z.boolean().optional(),
          versionFrom: z.string().nullable().optional(),
          /**
           * The version the proposing sandbox had: `null` for none, absent
           * where its host could not tell.
           */
          onSandbox: z.string().nullable().optional(),
        }),
      ),
      /** Absent where the host could not read the sandbox's packages. */
      systemPackages: z.array(z.string()).optional(),
      checks: z.array(
        z.object({
          name: z.string(),
          // Shown as written, so a value a later service adds reads as itself.
          outcome: z.string(),
          detail: z.string().nullable(),
          /** `agent`, `host`, or a value a later service adds. */
          ranBy: z.string().optional(),
          command: z.string().nullable().optional(),
          output: z.string().nullable().optional(),
          /** What failed, and what fixed it, for a check that passes now. */
          earlierFailure: z.string().nullable().optional(),
        }),
      ),
      toCommit: z.array(z.string()),
      updates: z.array(z.string()),
      downloadUrls: z.array(z.string()),
    }),
  }),
});
export type SandboxSetupVersion = z.infer<typeof versionViewSchema>;

const proposalEnvelopeSchema = z.object({
  setup: setupSchema,
  version: z.looseObject({}),
});
export interface SandboxSetupProposalRead {
  readonly setup: z.infer<typeof setupSchema>;
  readonly version: SandboxSetupVersion | SandboxSetupVersionStatus;
}

/**
 * A version view carries its content and a status does not. They are told
 * apart by that field rather than by refusing unknown ones, so a field a later
 * service adds is ignored and a view whose content does not parse is refused,
 * never read as a status.
 */
function parseProposalRead(body: unknown): SandboxSetupProposalRead {
  const { setup, version } = proposalEnvelopeSchema.parse(body);
  return {
    setup,
    version:
      "content" in version
        ? versionViewSchema.parse(version)
        : sandboxSetupVersionStatusSchema.parse(version),
  };
}

const wrongVersionStateSchema = z.object({
  statusCode: z.literal(409),
  error: z.string(),
  code: z.literal("setup_wrong_state"),
  versionStatus: sandboxSetupVersionStatusSchema,
});

const versionDecisionResponses = {
  approve: approvalSchema,
  send: z.object({ versionId: z.uuid(), state: z.literal("sent") }),
  discard: z.object({ versionId: z.uuid(), state: z.literal("discarded") }),
  restore: z.object({ versionId: z.uuid(), state: z.literal("ready") }),
  "take-back": z.object({
    versionId: z.uuid(),
    /** `discarded` where the chat has proposed again since. */
    state: z.enum(["ready", "discarded"]),
  }),
  "decline-version": z.object({
    versionId: z.uuid(),
    state: z.literal("discarded"),
  }),
};

/** The longest note or reason the account service takes. */
export const SANDBOX_SETUP_MESSAGE_MAX_LENGTH = 500;

export type SandboxSetupVersionDecision = {
  readonly versionId: string;
  readonly turnOnCount: number;
} & (
  | {
      readonly action: "approve" | "discard";
      readonly expectedState: "ready" | "sent";
    }
  | {
      readonly action: "send";
      readonly expectedState: "ready";
      /** An account service that takes no note refuses a request with one. */
      readonly note: string | undefined;
    }
  | { readonly action: "restore" | "take-back" }
  | { readonly action: "decline-version"; readonly reason: string }
);

const approvedSummary = z.object({
  versionId: z.uuid(),
  approvalNumber: z.int().positive(),
  approvedAt: z.iso.datetime(),
  approver: authorSchema.nullable(),
  repositories: z.array(repositorySchema),
});
const settingsSchema = z.object({
  setup: setupSchema,
  canEdit: z.boolean(),
  waiting: z.array(
    z.object({
      versionId: z.uuid(),
      author: authorSchema.nullable(),
      repositories: z.array(repositorySchema),
      sentAt: z.iso.datetime(),
    }),
  ),
  waitingRepositories: z.array(repositorySchema).optional(),
  /** Who can save a setup, for a member who cannot. */
  savers: z.array(z.object({ displayName: z.string().nullable() })).optional(),
  approved: approvedSummary
    .extend({ script: z.string().nullable() })
    .nullable(),
  running: z
    .object({
      versionId: z.uuid(),
      approvalNumber: z.int().positive(),
      buildNumber: z.int().positive(),
      heldLock: z.unknown().nullable(),
      repositories: z.array(repositorySchema),
    })
    .nullable(),
  history: z.array(approvedSummary),
});
export type SandboxSetupSettings = z.infer<typeof settingsSchema>;

type AccountOperation =
  | "settings"
  | "version"
  | "read-decline"
  | "decline"
  | "approve"
  | "edit"
  | "go-back-mac"
  | "repositories"
  | "send"
  | "discard"
  | "restore"
  | "take-back"
  | "decline-version";

export class SandboxSetupAccountError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
  ) {
    super(`Setup request failed (HTTP ${status})`);
  }
}

/** The write named an approved version that is no longer the approved one. */
export function isStaleSetupError(error: unknown): boolean {
  return (
    error instanceof SandboxSetupAccountError &&
    error.code === "setup_out_of_date"
  );
}

function hasStringCode(body: unknown): boolean {
  return (
    typeof body === "object" &&
    body !== null &&
    "code" in body &&
    typeof body.code === "string"
  );
}

async function requestAccountSetup(
  cloud: EnvironmentCloud,
  operation: AccountOperation,
  input: object,
) {
  const { answer } = await sendEnvironmentRequestWithBearer(
    cloud,
    "settings",
    "POST",
    `/api/v3/sandbox-setup/${operation}`,
    input,
    null,
  );
  if (!cloud.onOriginSignIn()) throw new Error("The sign-in has changed.");
  return answer;
}

async function accountSetup<T>(
  cloud: EnvironmentCloud,
  operation: AccountOperation,
  input: object,
  schema: z.ZodType<T>,
): Promise<T> {
  const { status, body } = await requestAccountSetup(cloud, operation, input);
  if (status !== 200)
    throw new SandboxSetupAccountError(status, errorBodyCode(body));
  return schema.parse(body);
}

// A previous account service accepted just the two image systems in
// Settings and a strict two-field version request. A coded refusal always
// belongs to the requested setup and must survive negotiation.
function olderSetupRequest(status: number, body: unknown): boolean {
  return (
    status === 400 &&
    !hasStringCode(body) &&
    typeof body === "object" &&
    body !== null &&
    "error" in body &&
    body.error === "Sandbox setup request is invalid"
  );
}

export async function readSandboxSetupSettings(
  cloud: EnvironmentCloud,
  target: SandboxSetupTarget,
): Promise<SandboxSetupSettings | null> {
  const { status, body } = await requestAccountSetup(cloud, "settings", target);
  if (status === 404 && !hasStringCode(body)) return null;
  if (target.os === "macos" && olderSetupRequest(status, body)) return null;
  if (status !== 200)
    throw new SandboxSetupAccountError(status, errorBodyCode(body));
  return settingsSchema.parse(body);
}

export async function readSandboxSetupVersion(
  cloud: EnvironmentCloud,
  environmentId: string,
  versionId: string,
): Promise<SandboxSetupProposalRead | null> {
  const request = { environmentId, versionId };
  const negotiated = await requestAccountSetup(cloud, "version", {
    ...request,
    supportsMacOS: true,
  });
  const { status, body } = olderSetupRequest(negotiated.status, negotiated.body)
    ? await requestAccountSetup(cloud, "version", request)
    : negotiated;
  const code = errorBodyCode(body);
  if (
    status === 404 &&
    (!hasStringCode(body) || code === "setup_version_unavailable")
  )
    return null;
  if (status !== 200) throw new SandboxSetupAccountError(status, code);
  const read = parseProposalRead(body);
  if (read.version.versionId !== versionId)
    throw new SandboxSetupAccountError(status, null);
  return read;
}

export function restoreMacSetupScript(
  cloud: EnvironmentCloud,
  input: {
    readonly environmentId: string;
    readonly versionId: string;
    readonly baseVersionId: string;
    readonly turnOnCount: number;
  },
) {
  return accountSetup(
    cloud,
    "go-back-mac",
    input,
    approvalSchema.extend({ os: z.literal("macos") }),
  );
}

export function editSandboxSetupScript(
  cloud: EnvironmentCloud,
  input: SandboxSetupTarget & {
    readonly turnOnCount: number;
    readonly baseVersionId: string;
    readonly script: string;
    readonly needsSecrets: boolean;
  },
) {
  return accountSetup(cloud, "edit", input, approvalSchema);
}

const repositoriesSchema = z.object({ approvals: z.array(approvalSchema) });

export interface SandboxSetupRepositoriesChange {
  readonly environmentId: string;
  readonly turnOnCount: number;
  /** The approved version of every platform that has one. */
  readonly bases: readonly {
    readonly os: SandboxSetupOs;
    readonly baseVersionId: string;
  }[];
  readonly add: readonly SandboxSetupRepository[];
  readonly remove: readonly SandboxSetupRepository[];
}

/** Answers the version approved on each platform the change reached. */
export function changeSandboxSetupRepositories(
  cloud: EnvironmentCloud,
  input: SandboxSetupRepositoriesChange,
) {
  return accountSetup(cloud, "repositories", input, repositoriesSchema);
}

const declineSchema = z.object({ setup: setupSchema, declined: z.boolean() });

export function readSandboxSetupDecline(
  cloud: EnvironmentCloud,
  environmentId: string,
  repository: SandboxSetupRepository,
) {
  return accountSetup(
    cloud,
    "read-decline",
    { environmentId, repository },
    declineSchema,
  );
}

export function declineSandboxSetup(
  cloud: EnvironmentCloud,
  environmentId: string,
  repository: SandboxSetupRepository,
  turnOnCount: number,
) {
  return accountSetup(
    cloud,
    "decline",
    { environmentId, repository, turnOnCount },
    declineSchema,
  );
}

export async function actOnSandboxSetupVersion(
  cloud: EnvironmentCloud,
  environmentId: string,
  { action, ...input }: SandboxSetupVersionDecision,
): Promise<SandboxSetupVersionStatus | null> {
  const { status, body } = await requestAccountSetup(cloud, action, {
    environmentId,
    ...input,
  });
  const code = errorBodyCode(body);
  if (status === 409 && code === "setup_wrong_state") {
    const { versionStatus } = wrongVersionStateSchema.parse(body);
    if (versionStatus.versionId !== input.versionId)
      throw new SandboxSetupAccountError(status, code);
    return versionStatus;
  }
  if (status !== 200) throw new SandboxSetupAccountError(status, code);
  const decision = versionDecisionResponses[action].parse(body);
  if (decision.versionId !== input.versionId)
    throw new SandboxSetupAccountError(status, code);
  return null;
}
