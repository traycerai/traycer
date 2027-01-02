import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "@traycer/protocol/config/data-bootstrap-records";
import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";

import {
  ownerSchema,
  sameOwner,
} from "@traycer/protocol/environment/multi-environment";
import {
  statusRequestSchema,
  operationOutcomeSchema,
} from "@traycer/protocol/environment/operation-codecs";
import type { Owner } from "@traycer/protocol/environment/environment-operations";
import { config } from "../config";
import { cliHomeDir, ensurePrivateDir } from "../store/paths";
import { withCliScopedFileLock } from "../store/cli-lock";
import {
  CLI_ERROR_CODES,
  CliError,
  cliError,
  isErrnoException,
} from "../runner/errors";
import {
  actor,
  denied,
  missing,
  request,
  requireMethod,
  unavailable,
  type EnvironmentSession,
} from "./environment-directory";

type Identity = z.infer<typeof statusRequestSchema>;
export function identify(
  session: EnvironmentSession,
  owner: Owner,
  body: unknown,
): Identity {
  const subject = actor(session, owner);
  return {
    operationId: randomUUID(),
    actor: subject,
    fingerprint: canonicalJsonSha256({ actor: subject, body }),
  };
}

// The key on disk carries only recovery data. A result is always read anew
// from its owner, even after a command saw an applied receipt.
export function operationPath(
  session: EnvironmentSession,
  operationId: string,
): string {
  const hash = canonicalJsonSha256([
    session.cloud.authnBaseUrl,
    session.personId,
    session.actingAs,
    operationId,
  ]);
  return join(
    cliHomeDir(config.environment),
    "environment-operations",
    hash + ".json",
  );
}

const savedSchema = z.strictObject({
  owner: ownerSchema,
  identity: statusRequestSchema,
  continuation: z.unknown().optional(),
  requestEnvironmentId: z.string().min(1).optional(),
});
type Saved = z.infer<typeof savedSchema>;

export async function readSaved(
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

export function uncertain(operationId: string): CliError {
  return cliError({
    code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
    message: "traycer environment status " + operationId,
    details: { kind: "unknown", operationId },
    exitCode: 1,
  });
}

export function outcomeUncertain(error: unknown): boolean {
  return (
    !(error instanceof CliError) ||
    error.code === CLI_ERROR_CODES.CLOUD_UNREACHABLE ||
    error.code === CLI_ERROR_CODES.AUTH_REJECTED ||
    error.code === CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN
  );
}

async function requestReceipt(
  session: EnvironmentSession,
  identity: Identity,
  environmentId: string,
) {
  const receipt = await request(
    session,
    "scoped.operation.status",
    { path: "api/v3/environments/operations/status", body: identity },
    operationOutcomeSchema,
  );
  if (
    receipt.operationId !== identity.operationId ||
    (receipt.kind === "applied" &&
      (receipt.effectIds.length !== 1 ||
        receipt.effectIds[0] !== environmentId))
  )
    throw unavailable();
  return receipt;
}

function checkedRequest(result: z.infer<typeof operationOutcomeSchema>) {
  if (result.kind === "unknown" || result.kind === "pendingRecovery")
    throw uncertain(result.operationId);
  if (result.kind === "denied") throw denied();
  if (result.kind !== "pending" && result.kind !== "applied")
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: "Review the changes and try again.",
      details: result,
      exitCode: 1,
    });
  return result;
}

export async function requestStatus(
  session: EnvironmentSession,
  identity: Identity,
  environmentId: string,
) {
  return checkedRequest(await requestReceipt(session, identity, environmentId));
}

export async function submitRequest(
  session: EnvironmentSession,
  input: {
    owner: Owner;
    environmentId: string;
    body: object;
    path: string;
    asking: boolean;
  },
) {
  const method = "scoped.environment.request";
  requireMethod(session, method);
  requireMethod(session, "scoped.operation.status");
  const { owner, environmentId, path, body, asking } = input;
  const identity = identify(session, owner, body);
  const pending = operationPath(
    session,
    "pending:" + method + ":" + identity.fingerprint,
  );
  await ensurePrivateDir(dirname(pending));
  const locked = await withCliScopedFileLock(
    {
      lockPath: pending + ".lock",
      reason: method,
      waitMs: 0,
      pollIntervalMs: 50,
    },
    async () => {
      const previous = await readFile(pending, "utf8").catch(
        (error: unknown) => {
          if (isErrnoException(error) && error.code === "ENOENT") return null;
          throw unavailable();
        },
      );
      const saved =
        previous === null ? null : await readSaved(session, previous);
      if (
        saved &&
        (saved.requestEnvironmentId !== environmentId ||
          saved.identity.fingerprint !== identity.fingerprint)
      )
        throw unavailable();
      const intent = saved?.identity ?? identity;
      const { operationId } = intent;
      const lookup = () =>
        requestReceipt(session, intent, environmentId).catch(
          (error: unknown) => {
            if (
              error instanceof CliError &&
              error.code === CLI_ERROR_CODES.NOT_FOUND
            )
              return null;
            throw uncertain(operationId);
          },
        );
      if (!saved) {
        await writeFileAtomic(
          operationPath(session, operationId),
          JSON.stringify({
            owner,
            identity,
            requestEnvironmentId: environmentId,
          }),
        );
        await writeFileAtomic(pending, operationId);
      }
      // Only a missing receipt on a later invocation authorizes replay.
      // A failed status read leaves the original operation pending.
      let result = saved ? await lookup() : null;
      if (result === null) {
        try {
          result = await request(
            session,
            method,
            { path, body: { ...intent, ...body } },
            operationOutcomeSchema,
          );
          if (result.operationId !== operationId || result.kind === "unknown")
            throw unavailable();
        } catch (error) {
          if (!outcomeUncertain(error)) {
            await rm(pending, { force: true });
            throw error;
          }
          result = await lookup();
        }
      }
      if (
        !result ||
        result.kind === "unknown" ||
        result.kind === "pendingRecovery" ||
        (!asking && result.kind === "pending")
      )
        throw uncertain(operationId);
      if (
        result.kind === "applied" &&
        (result.effectIds.length !== 1 || result.effectIds[0] !== environmentId)
      )
        throw uncertain(operationId);
      await rm(pending, { force: true });
      return checkedRequest(result);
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

export async function saveOperation(
  session: EnvironmentSession,
  owner: Owner,
  identity: Identity,
  continuation: unknown,
): Promise<void> {
  const path = operationPath(session, identity.operationId);
  await ensurePrivateDir(dirname(path));
  await writeFileAtomic(
    path,
    JSON.stringify({ owner, identity, continuation }),
  );
}
