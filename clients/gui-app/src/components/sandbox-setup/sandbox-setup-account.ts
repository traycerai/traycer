import { z } from "zod";
import type { SandboxSetupTaskCard } from "@traycer/protocol/host/sandbox-setup";
import {
  errorBodyCode,
  sendEnvironmentRequestWithBearer,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";

export type SandboxSetupOs = "linux" | "windows";
export type SandboxSetupRepository = SandboxSetupTaskCard["repository"];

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
const approvalSchema = z.object({
  environmentId: z.string(),
  os: z.enum(["linux", "windows"]),
  versionId: z.uuid(),
  turnOnCount: z.int().nonnegative(),
  approvalNumber: z.int().positive(),
});

const versionViewSchema = z.object({
  versionId: z.uuid(),
  baseVersionId: z.uuid().nullable(),
  sourceHostId: z.uuid().nullable(),
  state: z.enum(["ready", "sent", "approved", "discarded"]),
  current: z.boolean(),
  author: authorSchema,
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
          outcome: z.enum(["passed", "failed", "skipped"]),
        }),
      ),
      toCommit: z.array(z.string()),
      updates: z.array(z.string()),
      downloadUrls: z.array(z.string()),
    }),
  }),
});
export type SandboxSetupVersion = z.infer<typeof versionViewSchema>;

const approvedSummary = z.object({
  versionId: z.uuid(),
  approvalNumber: z.int().positive(),
  approvedAt: z.iso.datetime(),
  approver: authorSchema,
  repositories: z.array(repositorySchema),
});
const settingsSchema = z.object({
  setup: setupSchema,
  canEdit: z.boolean(),
  waiting: z.array(
    z.object({
      versionId: z.uuid(),
      author: authorSchema,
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
  | "continue"
  | "start"
  | "read-decline"
  | "decline"
  | "approve"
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
) {
  try {
    return await accountSetup(
      cloud,
      "version",
      { environmentId, versionId },
      z.object({
        setup: setupSchema,
        version: versionViewSchema,
      }),
    );
  } catch (error) {
    if (
      error instanceof SandboxSetupAccountError &&
      error.status === 404 &&
      error.code === "setup_version_unavailable"
    )
      return null;
    throw error;
  }
}

export function readContinuableSandboxSetup(
  cloud: EnvironmentCloud,
  target: SandboxSetupTarget,
  repository: SandboxSetupRepository,
) {
  return accountSetup(
    cloud,
    "continue",
    { ...target, repository },
    z.object({
      setup: setupSchema,
      version: versionViewSchema.nullable(),
    }),
  );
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

export function startSandboxSetup(
  cloud: EnvironmentCloud,
  hostId: string,
  repository: SandboxSetupRepository,
  turnOnCount: number,
) {
  return accountSetup(
    cloud,
    "start",
    { hostId, repository, turnOnCount },
    z.object({ setupId: z.uuid() }),
  );
}

export function actOnSandboxSetupVersion(
  cloud: EnvironmentCloud,
  action: "approve" | "send" | "discard",
  input: {
    readonly environmentId: string;
    readonly versionId: string;
    readonly turnOnCount: number;
  },
) {
  return accountSetup(
    cloud,
    action,
    input,
    z.union([
      approvalSchema,
      z.object({ versionId: z.uuid(), state: z.enum(["sent", "discarded"]) }),
    ]),
  );
}
