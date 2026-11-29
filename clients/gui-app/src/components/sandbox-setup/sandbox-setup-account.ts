import { z } from "zod";
import {
  errorBodyCode,
  sendEnvironmentRequestWithBearer,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { SandboxSetupServerResult } from "@traycer-clients/shared/platform/sandbox-setup-builds";

const osSchema = z.enum(["linux", "windows"]);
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

export const sandboxSetupVersionStatusSchema = z.object({
  versionId: z.uuid(),
  os: osSchema,
  state: z.enum(["ready", "sent", "approved", "discarded"]),
  current: z.boolean(),
  replaced: z.boolean(),
  sender: authorSchema.nullable(),
  approver: authorSchema.nullable(),
  discarder: authorSchema.nullable(),
});
export type SandboxSetupVersionStatus = z.infer<
  typeof sandboxSetupVersionStatusSchema
>;

const versionViewSchema = z.object({
  ...sandboxSetupVersionStatusSchema.shape,
  baseVersionId: z.uuid().nullable(),
  sourceHostId: z.uuid().nullable(),
  author: authorSchema.nullable(),
  proposalRepositories: z.array(repositorySchema),
  baseScript: z.string().nullable(),
  content: z.object({
    script: z.string(),
    needsSecrets: z.boolean(),
    repositories: z.array(repositorySchema),
    card: z.object({
      summary: z.string(),
      installed: z.array(z.object({ tool: z.string(), version: z.string() })),
      checks: z.array(
        z.object({
          name: z.string(),
          // Shown as written, so a value a later service adds reads as itself.
          outcome: z.string(),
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
};

export interface SandboxSetupVersionDecision {
  readonly environmentId: string;
  readonly versionId: string;
  readonly turnOnCount: number;
  readonly expectedState: "ready" | "sent";
}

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
  | "send"
  | "discard";

export class SandboxSetupAccountError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
  ) {
    super(`Setup request failed (HTTP ${status})`);
  }
}

/** A builds list read that the server did not answer with a list. */
export class SandboxSetupBuildsReadError extends Error {
  constructor(
    readonly failure: Exclude<
      SandboxSetupServerResult<unknown>,
      { readonly kind: "ok" } | { readonly kind: "route-missing" }
    >,
  ) {
    super("Could not load setup builds.");
  }
}

/** A 401 is an expired bearer, which the next read's fresh token clears. */
function statusCanPass(status: number): boolean {
  return status >= 500 || status === 401 || status === 408 || status === 429;
}

/**
 * Whether a failed setup read can pass when sent again unchanged: no answer
 * came (a network failure or an abort), or the service answered a 401, 408,
 * 429 or 5xx. Builds' `unauthorized` (a 401 or 403 it does not tell apart)
 * can pass too. Any other answer, or one the app cannot parse, would be the
 * same again, so a setup read stops its interval on it
 * (`sandboxSetupReadInterval`).
 */
export function sandboxSetupReadFailureCanPass(error: unknown): boolean {
  if (error instanceof SandboxSetupBuildsReadError) {
    const { failure } = error;
    if (failure.kind === "no-response" || failure.kind === "unauthorized")
      return true;
    return failure.kind === "refused" && statusCanPass(failure.status);
  }
  if (error instanceof SandboxSetupAccountError)
    return statusCanPass(error.status);
  return !(error instanceof z.ZodError);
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

export async function readSandboxSetupSettings(
  cloud: EnvironmentCloud,
  target: SandboxSetupTarget,
): Promise<SandboxSetupSettings | null> {
  const { status, body } = await requestAccountSetup(cloud, "settings", target);
  if (status === 404 && !hasStringCode(body)) return null;
  if (status !== 200)
    throw new SandboxSetupAccountError(status, errorBodyCode(body));
  return settingsSchema.parse(body);
}

export async function readSandboxSetupVersion(
  cloud: EnvironmentCloud,
  environmentId: string,
  versionId: string,
): Promise<SandboxSetupProposalRead | null> {
  const { status, body } = await requestAccountSetup(cloud, "version", {
    environmentId,
    versionId,
  });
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
  action: "approve" | "send" | "discard",
  input: SandboxSetupVersionDecision,
): Promise<SandboxSetupVersionStatus | null> {
  const { status, body } = await requestAccountSetup(cloud, action, input);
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
