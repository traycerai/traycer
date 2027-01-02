import type { HostListItem } from "@traycer/protocol/host/host-status";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { formatSpend } from "../internal/environment-credits";
import { cliError, CLI_ERROR_CODES } from "../runner/errors";
import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
import {
  sameOwner,
  type EnvironmentBinding,
} from "@traycer/protocol/environment/multi-environment";
import {
  sendPreviewSchema,
  taskPageSchema,
  operationOutcomeSchema,
} from "@traycer/protocol/environment/operation-codecs";
import type {
  TaskCreate,
  OperationOutcome,
  TaskPage,
} from "@traycer/protocol/environment/environment-operations";
import { getLatestContract } from "@traycer/protocol/framework/versioned-rpc";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  denied,
  actor as environmentActor,
  version,
  stalePreview,
  missing,
  type EnvironmentRow,
  type EnvironmentSession,
  discover,
  requireMethod,
  openDirectory,
  request,
  resolveEnvironment,
  taskServer,
  unavailable,
  unsupported,
} from "../internal/environment-directory";
import { placements } from "./environment";

const previewResult = z.union([sendPreviewSchema, operationOutcomeSchema]);

function previewError(
  result: OperationOutcome,
  operationId: string,
  name: string | null,
) {
  if (result.operationId !== operationId) return unavailable();
  switch (result.kind) {
    case "denied":
      return denied();
    case "upgradeRequired":
      return unsupported(result.capability);
    case "totalsUnavailable":
    case "authorityUnavailable":
      return unavailable();
    case "spendLimit": {
      const { human, creditsLine } = formatSpend(result.totals, "refusal");
      const contacts = result.contacts.join(", ");
      return cliError({
        code: CLI_ERROR_CODES.FORBIDDEN,
        message:
          name === null
            ? human
            : `${name} has reached its spending limit for this month.${contacts ? ` ${contacts} can raise it.` : ""}\n${creditsLine}`,
        details: result,
        exitCode: 1,
      });
    }
    case "stalePreview":
    case "bindingMismatch":
    case "intentConflict":
      return cliError({
        code: CLI_ERROR_CODES.INVALID_ARGUMENT,
        message: "Review the changes and try again.",
        details: result,
        exitCode: 1,
      });
    default:
      return unavailable();
  }
}

function same(a: unknown, b: unknown) {
  return canonicalJsonSha256(a) === canonicalJsonSha256(b);
}

export async function hostPlacement(
  session: EnvironmentSession,
  row: EnvironmentRow,
  hostId: string,
) {
  const binding = (await placements(session, row)).find(
    (item) => item.hostId === hostId,
  );
  if (!binding) throw missing();
  if (
    binding.registrationGen === undefined ||
    binding.movingAcceptanceId !== null
  )
    throw unavailable();
  return binding;
}

export function matchesInventory(
  binding: EnvironmentBinding,
  host: HostListItem,
) {
  if ((host.kind === "sandbox") !== (binding.kind === "sandbox")) return false;
  return binding.owner.kind === "team"
    ? host.owner?.kind === "team" && host.owner.id === binding.owner.teamId
    : host.owner?.kind === "user" && host.owner.id === binding.owner.userId;
}

export async function findVisibleTask(
  server: EnvironmentSession,
  source: EnvironmentRow,
  taskId: string,
) {
  if (!source.capabilities.includes("read")) throw denied();
  let cursor: string | null = null;
  const seen = new Set<string>();
  do {
    const page: TaskPage = await request(
      server,
      "scoped.epic.list",
      {
        path: "api/tasks/scoped/list",
        body: { environmentId: source.environmentId, cursor, limit: 100 },
      },
      taskPageSchema,
    );
    for (const row of page.rows) {
      if (
        row.home.homeEnvironmentId !== source.environmentId ||
        !sameOwner(row.owner, source.owner)
      )
        throw unavailable();
      if (row.home.taskId === taskId) return row.home;
    }
    cursor = page.nextCursor;
    if (cursor !== null) {
      if (seen.has(cursor)) throw unavailable();
      seen.add(cursor);
    }
  } while (cursor !== null);
  return null;
}

async function requireVisibleTask(
  server: EnvironmentSession,
  source: EnvironmentRow,
  taskId: string,
) {
  if (!(await findVisibleTask(server, source, taskId))) throw missing();
}

export async function selectTaskEnvironment(
  selector: string,
  host: HostListItem,
  userId: string,
) {
  const session = await openDirectory();
  if (session.personId !== userId || session.actingAs !== null) throw denied();
  if (!session.rows.some((row) => row.environmentId === selector))
    await discover(session);
  const row = resolveEnvironment(session, selector);
  if (!row.entry || !row.capabilities.includes("createWork")) throw denied();
  const contract = getLatestContract(hostRpcRegistry["epic.create"], undefined);
  if (contract.schemaVersion.major !== 1 || contract.schemaVersion.minor < 8)
    throw unsupported("epic.create");
  const target = version(row.entry);
  const actor = environmentActor(session, row.owner);
  const audience = row.entry.audience;
  const { hostId } = host;
  const execution = await hostPlacement(session, row, hostId);
  if (!matchesInventory(execution, host)) throw denied();
  const server = await taskServer(session);
  return {
    target,
    execution,
    async replay(taskId: string, saved: TaskEnvironmentReceipt | undefined) {
      if (
        !saved ||
        saved.create.taskId !== taskId ||
        saved.create.operation.target.environmentId !== target.environmentId ||
        !sameOwner(saved.create.operation.target.owner, target.owner) ||
        saved.create.operation.target.generation !== target.generation ||
        saved.create.execution?.hostId !== execution.hostId ||
        !same(saved.create.operation.actor, actor)
      )
        throw denied();
      await requireVisibleTask(server, row, taskId);
      return { ...saved, label: row.label };
    },
    async retry(taskId: string, saved: TaskEnvironmentReceipt) {
      requireMethod(server, "scoped.epic.create");
      const { create } = saved;
      if (
        create.taskId !== taskId ||
        create.itemId !== taskId ||
        create.creationId !== create.operation.operationId ||
        !same(create.operation.actor, actor) ||
        !same(create.operation.target, target) ||
        !same(create.execution, execution)
      )
        throw stalePreview();
      // An expired quote cannot authorize a new task. Recover an existing
      // registration only when the task is still visible at this exact home.
      const registered = saved.expiresAtMs <= Date.now();
      if (registered) await requireVisibleTask(server, row, taskId);
      return {
        ...saved,
        registered,
        label: row.label,
        current: () => session.cloud.onOriginSignIn(),
      };
    },
    async preview(
      taskId: string,
      agentId: string,
      inputFingerprint: string,
      json: boolean,
    ) {
      requireMethod(server, "scoped.work.createTarget");
      requireMethod(server, "scoped.epic.create");
      const operation = {
        actor,
        operationId: randomUUID(),
        target,
        fingerprint: canonicalJsonSha256({
          actor,
          target,
          execution,
          taskId,
          agentId,
          inputFingerprint,
        }),
      };
      const preview = await request(
        server,
        "scoped.work.createTarget",
        {
          path: "api/environments/" + target.environmentId + "/send-preview",
          body: { operation, hostId, sandboxShape: null },
        },
        previewResult,
      );
      if ("kind" in preview)
        throw previewError(
          preview,
          operation.operationId,
          json ? null : row.name,
        );
      if (
        !same(preview.operation, operation) ||
        !same(preview.selected, target) ||
        !same(preview.implied, target) ||
        !same(preview.execution, execution) ||
        preview.audience !== audience ||
        preview.quote !== null ||
        preview.expiresAtMs <= Date.now()
      )
        throw stalePreview();
      const create: TaskCreate = {
        operation,
        itemId: taskId,
        taskId,
        type: "epic",
        parent: null,
        execution,
        payerId: preview.payerId,
        confirmationRef: preview.confirmationRef,
        creationId: operation.operationId,
        receiverNamespace: null,
        restoreEpoch: null,
      };
      return {
        create,
        registered: false,
        readerCount: preview.readerCount,
        payerName: preview.payerName,
        label: row.label,
        expiresAtMs: preview.expiresAtMs,
        current: () => session.cloud.onOriginSignIn(),
      };
    },
  };
}

export interface TaskEnvironmentReceipt {
  create: TaskCreate;
  readerCount: number;
  payerName: string;
  expiresAtMs: number;
}
export interface TaskEnvironmentPreview extends TaskEnvironmentReceipt {
  label: string;
  registered: boolean;
  current: () => boolean;
}

export function verifyTaskTarget(
  preview: TaskEnvironmentPreview,
  hostId: string,
  teamId: string | null,
) {
  const { execution, operation } = preview.create;
  if (
    !execution ||
    execution.hostId !== hostId ||
    (execution.owner.kind === "team" ? execution.owner.teamId : null) !==
      teamId ||
    execution.environmentId !== operation.target.environmentId ||
    (!preview.registered && preview.expiresAtMs <= Date.now()) ||
    !preview.current()
  )
    throw unavailable();
}
