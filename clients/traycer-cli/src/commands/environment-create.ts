import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "@traycer/protocol/config/data-bootstrap-records";
import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
import {
  ownerSchema,
  sameOwner,
} from "@traycer/protocol/environment/directory";
import {
  environmentCreatePreviewSchema,
  environmentStatusSchema,
  statusRequestSchema,
} from "@traycer/protocol/environment/operation-codecs";
import type {
  EnvironmentCreateDraft,
  Owner,
  StatusRequest,
} from "@traycer/protocol/environment/environment-operations";
import { config } from "../config";
import { cliHomeDir, ensurePrivateDir } from "../store/paths";
import { withCliScopedFileLock } from "../store/cli-lock";
import {
  CLI_ERROR_CODES,
  CliError,
  cliError,
  isErrnoException,
} from "../runner/errors";
import type { CommandResult } from "../runner/runner";
import {
  denied,
  labelForRole,
  missing,
  openDirectory,
  request,
  requireMethod,
  unavailable,
  type EnvironmentSession,
} from "../internal/environment-directory";
import type { EnvironmentCommand } from "./environment";

type Create = Extract<EnvironmentCommand, { kind: "create" }>;
type Status = Extract<EnvironmentCommand, { kind: "status" }>;
type Result = z.infer<typeof environmentStatusSchema>;
type Account = EnvironmentSession["owners"][number];
const savedSchema = z.strictObject({
  owner: ownerSchema,
  identity: statusRequestSchema,
});
type Saved = z.infer<typeof savedSchema>;

function invalid(message: string): CliError {
  return cliError({
    code: CLI_ERROR_CODES.INVALID_ARGUMENT,
    message,
    details: { kind: "invalidArgument" },
    exitCode: 1,
  });
}
function uncertain(operationId: string): CliError {
  return cliError({
    code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
    message: "traycer environment status " + operationId,
    details: { kind: "unknown", operationId },
    exitCode: 1,
  });
}

function accountFor(session: EnvironmentSession, input: Create): Account {
  if (input.members !== "me" || !input.name.trim())
    throw invalid("Choose a name and members.");
  const choices = session.owners.filter(({ owner }) =>
    owner.kind === "personal"
      ? input.team === null && owner.userId === session.personId
      : input.team !== null &&
        session.teams.get(owner.teamId)?.toLowerCase() ===
          input.team.toLowerCase(),
  );
  if (!choices.length) throw missing();
  if (choices.length !== 1) throw invalid("Choose a team.");
  const account = choices[0];
  if (
    !account.capabilities.includes("createEnvironment") ||
    (account.owner.kind === "team") !== (account.seatId !== null)
  )
    throw denied();
  return account;
}

function operationPath(session: EnvironmentSession, key: string): string {
  const hash = canonicalJsonSha256([
    session.cloud.authnBaseUrl,
    session.personId,
    session.actingAs,
    key,
  ]);
  return join(
    cliHomeDir(config.environment),
    "environment-operations",
    hash + ".json",
  );
}

async function readSaved(
  session: EnvironmentSession,
  operationId: string,
): Promise<Saved> {
  const text = await readFile(
    operationPath(session, operationId),
    "utf8",
  ).catch(() => {
    throw missing();
  });
  let saved: Saved;
  try {
    saved = savedSchema.parse(JSON.parse(text));
  } catch {
    throw unavailable();
  }
  const { identity, owner } = saved;
  if (identity.operationId !== operationId) throw unavailable();
  const account = session.owners.find((item) => sameOwner(owner, item.owner));
  if (
    !account ||
    account.seatId !== identity.actor.seatId ||
    session.personId !== identity.actor.personId ||
    identity.actor.actingAs !== null
  )
    throw denied();
  return saved;
}

function checked(result: Result, id: string): Result {
  if (result.operationId !== id) throw unavailable();
  if (
    result.kind === "applied" &&
    (!("environmentId" in result) ||
      result.effectIds.length !== 1 ||
      result.effectIds[0] !== result.environmentId)
  )
    throw unavailable();
  return result;
}

async function status(
  session: EnvironmentSession,
  identity: StatusRequest,
): Promise<Result> {
  const result = await request(
    session,
    "scoped.operation.status",
    { path: "api/v3/environments/operations/status", body: identity },
    environmentStatusSchema,
  );
  return checked(result, identity.operationId);
}

async function recover(
  session: EnvironmentSession,
  identity: StatusRequest,
): Promise<Result> {
  try {
    return await status(session, identity);
  } catch {
    throw uncertain(identity.operationId);
  }
}

async function submit(
  session: EnvironmentSession,
  draft: EnvironmentCreateDraft,
  pending: string,
): Promise<Result> {
  const { operationId, actor, fingerprint, owner } = draft;
  const identity = { operationId, actor, fingerprint };
  const preview = await request(
    session,
    "scoped.environment.previewCreate",
    { path: "api/v3/environments/preview", body: draft },
    environmentCreatePreviewSchema,
  );
  const role = owner.kind === "team" ? "editor" : "owner";
  if (
    preview.operationId !== operationId ||
    preview.peopleCount !== 1 ||
    preview.roleCounts[role] !== 1 ||
    preview.shared.length ||
    preview.copied.length
  )
    throw unavailable();
  // Write the recovery identity first. Neither the name nor the preview is needed on disk.
  await writeFileAtomic(
    operationPath(session, operationId),
    JSON.stringify({ owner, identity }),
  );
  await writeFileAtomic(pending, operationId);
  try {
    const result = await request(
      session,
      "scoped.environment.create",
      {
        path: "api/v3/environments",
        body: { ...draft, previewRef: preview.previewRef },
      },
      environmentStatusSchema,
    );
    return result.kind === "unknown"
      ? recover(session, identity)
      : checked(result, operationId);
  } catch (error) {
    if (
      error instanceof CliError &&
      error.code !== CLI_ERROR_CODES.CLOUD_UNREACHABLE &&
      error.code !== CLI_ERROR_CODES.AUTH_REJECTED
    ) {
      await rm(pending, { force: true });
      throw error;
    }
    return recover(session, identity);
  }
}

async function resumeOrCreate(
  session: EnvironmentSession,
  draft: EnvironmentCreateDraft,
  pending: string,
): Promise<Result> {
  const previous = await readFile(pending, "utf8").catch((error: unknown) => {
    if (isErrnoException(error) && error.code === "ENOENT") return null;
    throw unavailable();
  });
  if (previous === null) return submit(session, draft, pending);
  const saved = await readSaved(session, previous);
  if (!sameOwner(saved.owner, draft.owner)) throw denied();
  return recover(session, saved.identity);
}

async function createdResult(
  session: EnvironmentSession,
  owner: Owner,
  result: Result,
): Promise<CommandResult> {
  if (!("environmentId" in result)) throw uncertain(result.operationId);
  const current = await openDirectory().catch(() => {
    throw uncertain(result.operationId);
  });
  if (
    current.personId !== session.personId ||
    current.actingAs !== session.actingAs
  )
    throw denied();
  const row = current.rows.find(
    (item) => item.environmentId === result.environmentId,
  );
  if (!row) throw uncertain(result.operationId);
  if (
    !row.entry ||
    !row.capabilities.includes("read") ||
    !sameOwner(row.owner, owner)
  )
    throw denied();
  return {
    data: {
      environmentId: row.environmentId,
      operationId: result.operationId,
      role: row.entry.role,
      name: row.name,
      owner,
      peopleCount: 1,
    },
    human:
      row.environmentId +
      "   " +
      row.label +
      "    " +
      labelForRole(row.entry.role) +
      " · 1 member",
    exitCode: 0,
  };
}

async function create(
  session: EnvironmentSession,
  input: Create,
): Promise<CommandResult> {
  const { owner, seatId, directoryRevision } = accountFor(session, input);
  requireMethod(session, "scoped.environment.previewCreate");
  requireMethod(session, "scoped.environment.create");
  const actor = { personId: session.personId, seatId, actingAs: null };
  const body = {
    owner,
    name: input.name.trim(),
    expectedDirectoryRevision: directoryRevision,
    audience: owner.kind === "team" ? "chosen" : "personal",
    chosen: [],
    copyFrom: null,
    initialLimit: null,
  } as const;
  const draft = {
    ...body,
    actor,
    operationId: randomUUID(),
    fingerprint: canonicalJsonSha256({ actor, body }),
  };
  // A committed write advances the directory revision. A retry after a lost
  // response must still find it, before another preview or write.
  const pending = operationPath(
    session,
    "pending:create:" + canonicalJsonSha256([actor, owner, body.name]),
  );
  await ensurePrivateDir(dirname(pending));
  const locked = await withCliScopedFileLock(
    {
      lockPath: pending + ".lock",
      reason: "scoped.environment.create",
      waitMs: 0,
      pollIntervalMs: 50,
    },
    async () => {
      const result = await resumeOrCreate(session, draft, pending);
      if (
        result.kind === "unknown" ||
        result.kind === "pending" ||
        result.kind === "pendingRecovery"
      )
        throw uncertain(result.operationId);
      if (result.kind === "applied") {
        const output = await createdResult(session, owner, result);
        await rm(pending, { force: true });
        return output;
      }
      await rm(pending, { force: true });
      if (result.kind === "denied") throw denied();
      throw cliError({
        code: CLI_ERROR_CODES.INVALID_ARGUMENT,
        message: "Review the changes and try again.",
        details: result,
        exitCode: 1,
      });
    },
  );
  if (locked.kind === "busy")
    throw cliError({
      code: CLI_ERROR_CODES.CLI_LOCK_BUSY,
      message: "Review the changes and try again.",
      details: { kind: "pending" },
      exitCode: 75,
    });
  return locked.result;
}

export async function creationCommand(
  session: EnvironmentSession,
  input: Create | Status,
): Promise<CommandResult> {
  if (session.actingAs !== null) throw denied();
  requireMethod(session, "scoped.operation.status");
  if (input.kind === "create") return create(session, input);
  const saved = await readSaved(session, input.operationId);
  const data = await status(session, saved.identity);
  if (data.kind === "denied") throw denied();
  return { data, human: input.operationId + "   " + data.kind, exitCode: 0 };
}
