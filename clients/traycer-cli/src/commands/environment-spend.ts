import { readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "@traycer/protocol/config/data-bootstrap-records";

import type {
  MonthlyTotals,
  DiscoveryAction,
} from "@traycer/protocol/environment/environment-operations";
import { isErrnoException, cliError, CLI_ERROR_CODES } from "../runner/errors";
import { withCliScopedFileLock } from "../store/cli-lock";
import { ensurePrivateDir } from "../store/paths";
import {
  monthlyTotalsSchema,
  operationOutcomeSchema,
} from "@traycer/protocol/environment/operation-codecs";
import { UNIT, used, formatSpend } from "../internal/environment-credits";
import { revisionSchema } from "@traycer/protocol/environment/multi-environment";
import {
  stalePreview,
  invalid,
  discover,
  denied,
  requireMethod,
  request,
  resolveEnvironment,
  unavailable,
  type EnvironmentSession,
} from "../internal/environment-directory";
import {
  operationPath,
  outcomeUncertain,
  identify,
} from "../internal/environment-operations";
import type { CommandResult } from "../runner/runner";

export async function spend(
  session: EnvironmentSession,
  selector: string,
  change: { credits: string; revision: string } | null,
): Promise<CommandResult> {
  if (!session.rows.some((row) => row.environmentId === selector))
    await discover(session);
  const row = resolveEnvironment(session, selector);
  if (
    !row.capabilities.includes("readSpendSummary") ||
    (change &&
      (session.actingAs !== null ||
        !row.capabilities.includes("setSpendLimit")))
  )
    throw denied();
  const { environmentId, label } = row;
  const path =
    "api/environments/" + encodeURIComponent(environmentId) + "/spend";
  const read = () =>
    request(
      session,
      "scoped.credit.usage",
      path + "/month",
      monthlyTotalsSchema,
    );
  if (change) {
    const parts = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,6}))?$/u.exec(change.credits);
    if (!parts || !revisionSchema.safeParse(change.revision).success)
      throw invalid("Check the limit and revision.");
    const limit = (
      BigInt(parts[1]) * UNIT +
      BigInt((parts[2] ?? "").padEnd(6, "0"))
    ).toString();
    requireMethod(session, "scoped.credit.usage");
    requireMethod(session, "scoped.credit.policy");
    const payload = {
      kind: "setSpendLimit",
      environmentId,
      spendPolicyRevision: change.revision,
      limit,
    } as const;
    const identity = identify(session, row.owner, payload);
    const { totals, operationId } = await changeLimit(
      session,
      { ...identity, ...payload },
      { path, read },
    );
    return {
      data: { environmentId, totals, operationId },
      human:
        label +
        " · " +
        used(totals) +
        " · revision " +
        totals.spendPolicyRevision +
        " · " +
        operationId,
      exitCode: 0,
    };
  }
  const totals = await read();
  const { remaining, overshoot, human } = formatSpend(totals, "spend");
  return {
    data: { environmentId, totals, remaining, overshoot },
    human: label + " · " + human,
    exitCode: 0,
  };
}

type Limit = Extract<DiscoveryAction, { kind: "setSpendLimit" }>;
async function changeLimit(
  session: EnvironmentSession,
  intent: Limit,
  source: { path: string; read: () => Promise<MonthlyTotals> },
) {
  const pending = operationPath(session, "pending:limit:" + intent.fingerprint);
  await ensurePrivateDir(dirname(pending));
  const locked = await withCliScopedFileLock(
    {
      lockPath: pending + ".lock",
      reason: "scoped.credit.policy",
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
      if (previous === null) {
        if (
          (await source.read()).spendPolicyRevision !==
          intent.spendPolicyRevision
        )
          throw stalePreview();
        await writeFileAtomic(pending, intent.operationId);
      } else if (!z.uuid().safeParse(previous).success) throw unavailable();
      const operationId = previous ?? intent.operationId;
      await applyLimit(session, source.path + "/limit", {
        ...intent,
        operationId,
      });
      const totals = await source.read();
      if (
        totals.limit !== intent.limit ||
        BigInt(totals.spendPolicyRevision) !==
          BigInt(intent.spendPolicyRevision) + 1n
      )
        throw stalePreview();
      await rm(pending, { force: true });
      return { totals, operationId };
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

// Spend has no generic status endpoint. Recovery repeats the same intent,
// including its original revision, even if the first POST already advanced it.
async function applyLimit(
  session: EnvironmentSession,
  path: string,
  body: Limit,
) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const receipt = await request(
      session,
      "scoped.credit.policy",
      { path, body },
      operationOutcomeSchema,
    ).catch((error: unknown) => {
      if (!outcomeUncertain(error)) throw error;
      return null;
    });
    if (
      !receipt ||
      receipt.kind === "pendingRecovery" ||
      receipt.kind === "unknown"
    )
      continue;
    if (receipt.operationId !== body.operationId) break;
    if (receipt.kind === "denied") throw denied();
    if (receipt.kind !== "applied") throw stalePreview();
    if (
      receipt.effectIds.length === 1 &&
      receipt.effectIds[0] === body.environmentId
    )
      return;
    break;
  }
  throw cliError({
    code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
    message: "Review the changes and try again.",
    details: { kind: "unknown", operationId: body.operationId },
    exitCode: 1,
  });
}
