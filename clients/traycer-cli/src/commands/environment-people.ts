import { z } from "zod";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { writeFileAtomic } from "@traycer/protocol/config/data-bootstrap-records";
import { ensurePrivateDir } from "../store/paths";
import { environmentPath } from "@traycer-clients/shared/environment/environment-cloud";
import {
  historyEntrySchema,
  joinRequestSchema,
  joinRequestListSchema,
  rosterListSchema,
} from "@traycer/protocol/environment/operation-codecs";
import type {
  JoinRequest,
  Owner,
} from "@traycer/protocol/environment/environment-operations";
import { sameOwner } from "@traycer/protocol/environment/directory";
import {
  actor,
  denied,
  discover,
  invalid,
  labelForRole,
  missing,
  openDirectory,
  request,
  requireMethod,
  resolveEnvironment,
  stalePreview,
  unavailable,
  version,
  type EnvironmentSession,
  type EnvironmentRow,
} from "../internal/environment-directory";
import {
  operationPath,
  submitRequest,
  uncertain,
} from "../internal/environment-operations";
import type { CommandResult } from "../runner/runner";
import type { EnvironmentCommand } from "./environment";

type People = Extract<
  EnvironmentCommand,
  { kind: "history" | "access" | "request" | "approve" | "requestStatus" }
>;
export async function people(
  session: EnvironmentSession,
  input: People,
): Promise<CommandResult> {
  if (session.actingAs !== null) throw denied();
  if (input.kind === "approve")
    return approve(session, input.requestId, input.role, input.revision);
  if (input.kind === "request" || input.kind === "requestStatus")
    requireMethod(session, "scoped.directory.discovery");
  if (
    (input.kind !== "access" && input.kind !== "history") ||
    !session.rows.some((row) => row.environmentId === input.environment)
  )
    await discover(session);
  if (input.kind === "requestStatus")
    return requestStatus(session, input.requestId);
  const row = resolveEnvironment(session, input.environment);
  if (input.kind === "history") return history(session, row);
  if (input.kind === "access") return access(session, row);
  if (row.discovery?.ownRequest === "pending")
    return showRequest(session, row, null);
  if (!row.discovery || !row.capabilities.includes("askToJoin")) throw denied();
  const { environmentId } = row;
  const receipt = await submitRequest(session, {
    owner: row.owner,
    environmentId,
    path: environmentPath(environmentId) + "/discovery",
    body: { kind: "askToJoin", environmentId },
    asking: true,
  });
  // Discovery replaces rows. Never read the request ID from the pre-write entry.
  await discover(session).catch(() => {
    throw uncertain(receipt.operationId);
  });
  const current = session.rows.find(
    (candidate) => candidate.environmentId === environmentId,
  );
  if (!current?.discovery?.ownRequestId || !sameOwner(current.owner, row.owner))
    throw uncertain(receipt.operationId);
  return showRequest(session, current, receipt.operationId);
}

// Discovery shows only the latest request and omits admitted members.
// Remember where to look up an ID, never the decision itself.
function requestFile(
  session: EnvironmentSession,
  owner: Owner,
  requestId: string,
) {
  const { seatId } = actor(session, owner);
  return operationPath(
    session,
    JSON.stringify(["request", seatId, owner, requestId]),
  );
}

async function showRequest(
  session: EnvironmentSession,
  row: EnvironmentRow,
  operationId: string | null,
): Promise<CommandResult> {
  const { environmentId, discovery } = row;
  if (!discovery?.ownRequestId) throw missing();
  const { ownRequestId: requestId, ownRequest: status } = discovery;
  const file = requestFile(session, row.owner, requestId);
  await ensurePrivateDir(dirname(file));
  await writeFileAtomic(file, environmentId);
  const decision =
    status === "approved"
      ? await readOwnRequest(session, row, requestId)
      : { requestId, state: status };
  return requestResult(row, decision, operationId);
}

async function readOwnRequest(
  session: EnvironmentSession,
  row: EnvironmentRow,
  requestId: string,
): Promise<JoinRequest> {
  const { environmentId } = row;
  const result = await request(
    session,
    "scoped.environment.request",
    environmentPath(environmentId) +
      "/requests/" +
      encodeURIComponent(requestId),
    joinRequestSchema,
  );
  if (
    result.environmentId !== environmentId ||
    result.requestId !== requestId ||
    result.seatId !== actor(session, row.owner).seatId
  )
    throw unavailable();
  return result;
}

function roleWithArticle(role: "viewer" | "editor") {
  return role === "editor" ? "an Editor" : "a Viewer";
}

function requestResult(
  row: EnvironmentRow,
  decision:
    | JoinRequest
    | { requestId: string; state: Exclude<JoinRequest["state"], "approved"> },
  operationId: string | null,
): CommandResult {
  const { requestId, state: status } = decision;
  const role = decision.state === "approved" ? decision.role : null;
  if (role !== null && role !== "viewer" && role !== "editor")
    throw unavailable();
  const label =
    role !== null
      ? "Approved as " + roleWithArticle(role)
      : status === "pending"
        ? "Waiting for an Editor"
        : labelForRole(status);
  return {
    data: {
      environmentId: row.environmentId,
      requestId,
      status,
      ...(role !== null ? { role } : {}),
      ...(operationId ? { operationId } : {}),
    },
    human: requestId + "   " + row.label + "    " + label,
    exitCode: 0,
  };
}

async function requestStatus(
  session: EnvironmentSession,
  requestId: string,
): Promise<CommandResult> {
  const rows = session.rows.filter(
    (row) => row.discovery?.ownRequestId === requestId,
  );
  if (rows.length === 1) return showRequest(session, rows[0], null);
  if (rows.length > 1) throw unavailable();
  for (const { owner } of session.owners) {
    if (owner.kind !== "team") continue;
    const environmentId = await readFile(
      requestFile(session, owner, requestId),
      "utf8",
    ).catch(() => null);
    if (!environmentId) continue;
    const row = session.rows.find(
      (item) =>
        item.environmentId === environmentId && sameOwner(owner, item.owner),
    );
    if (!row) throw missing();
    const result = await readOwnRequest(session, row, requestId);
    return requestResult(row, result, null);
  }
  throw missing();
}

async function readRequests(session: EnvironmentSession, row: EnvironmentRow) {
  const requests = await request(
    session,
    "scoped.environment.request",
    environmentPath(row.environmentId) + "/requests",
    joinRequestListSchema,
  );
  if (requests.some((item) => item.environmentId !== row.environmentId))
    throw unavailable();
  return requests.filter((item) => item.state === "pending");
}

async function access(
  session: EnvironmentSession,
  row: EnvironmentRow,
): Promise<CommandResult> {
  if (!row.entry || !row.capabilities.includes("readPeople")) throw denied();
  const members = await request(
    session,
    "scoped.environment.members",
    environmentPath(row.environmentId) + "/roster",
    rosterListSchema,
  );
  const pending = row.capabilities.includes("answerRequests")
    ? await readRequests(session, row)
    : [];
  const names = (role: string) =>
    members
      .filter((member) => member.role === role)
      .map((member) => member.name ?? member.memberId)
      .join(", ");
  const revision = row.entry.rosterRevision;
  const lines = [
    row.label +
      " · " +
      members.length +
      (members.length === 1 ? " person" : " people") +
      " · revision " +
      revision,
    ...(row.owner.kind === "personal"
      ? ["Owner   " + names("owner")]
      : ["Editors   " + names("editor"), "Viewers   " + names("viewer")]),
  ];
  if (pending.length)
    lines.push(
      "Pending   " +
        pending
          .map(
            (item) => (item.name ?? item.seatId) + " (" + item.requestId + ")",
          )
          .join(", "),
    );
  return {
    data: { environmentId: row.environmentId, revision, members, pending },
    human: lines.join("\n"),
    exitCode: 0,
  };
}

async function approve(
  session: EnvironmentSession,
  requestId: string,
  role: string,
  revision: string,
): Promise<CommandResult> {
  if (role !== "viewer" && role !== "editor")
    throw invalid("Choose Editor or Viewer.");
  const candidates = session.rows.filter(
    (row) => row.entry && row.capabilities.includes("answerRequests"),
  );
  if (!candidates.length) throw denied();
  const matches = [];
  for (const row of candidates) {
    const pending = await readRequests(session, row);
    for (const item of pending)
      if (item.requestId === requestId) matches.push({ item, row });
  }
  if (matches.length !== 1) throw missing();
  const { row, item } = matches[0];
  if (!row.entry || row.entry.rosterRevision !== revision) throw stalePreview();
  const payload = {
    target: version(row.entry),
    requestId,
    answer: "approve",
    role,
  };

  const path =
    environmentPath(row.environmentId) +
    "/requests/" +
    encodeURIComponent(requestId);
  const receipt = await submitRequest(session, {
    owner: row.owner,
    environmentId: row.environmentId,
    path,
    body: payload,
    asking: false,
  });
  const refreshed = await openDirectory().catch(() => {
    throw uncertain(receipt.operationId);
  });
  if (
    refreshed.personId !== session.personId ||
    refreshed.actingAs !== session.actingAs
  )
    throw denied();
  const now = resolveEnvironment(refreshed, row.environmentId);
  if (
    !now.entry ||
    !now.capabilities.includes("answerRequests") ||
    !sameOwner(row.owner, now.owner) ||
    now.entry.generation !== row.entry.generation ||
    actor(refreshed, now.owner).seatId !== actor(session, row.owner).seatId
  )
    throw denied();
  if (BigInt(now.entry.rosterRevision) <= BigInt(revision))
    throw uncertain(receipt.operationId);
  const next = now.entry.rosterRevision;
  return {
    data: {
      requestId,
      environmentId: row.environmentId,
      role,
      revision: next,
      operationId: receipt.operationId,
    },
    human:
      (item.name ?? item.seatId) +
      " joined " +
      now.label +
      " as " +
      roleWithArticle(role) +
      ". Revision " +
      next +
      ".",
    exitCode: 0,
  };
}

async function history(
  session: EnvironmentSession,
  row: EnvironmentRow,
): Promise<CommandResult> {
  if (!row.entry || !row.capabilities.includes("read")) throw denied();
  const records = await request(
    session,
    "scoped.directory.history",
    environmentPath(row.environmentId) + "/activity",
    z.array(historyEntrySchema),
  );
  const full = row.capabilities.includes("readHistory");
  const entries = records
    .filter(
      (event) =>
        full ||
        [
          "environment.create",
          "environment.rename",
          "environment.audience",
        ].includes(event.action),
    )
    .map((event) => {
      const changes = event.visibleChanges.filter(
        (item) => item.environmentId === row.environmentId,
      );
      if (changes.length !== 1 || event.atMs > 8640000000000000)
        throw unavailable();
      const { before, after } = changes[0];
      const revision = (n: string | null) =>
        n !== null && Number.isSafeInteger(Number(n)) ? Number(n) : n;
      return {
        id: event.eventId,
        operationId: event.operationId,
        actorId: full ? event.actorRef : null,
        action: event.action,
        ...(full && event.action === "setSpendLimit"
          ? {
              ...(event.title ? { title: event.title } : {}),
              ...(event.detail ? { detail: event.detail } : {}),
            }
          : {}),
        ...(!full || event.itemId === undefined
          ? {}
          : { itemId: event.itemId }),
        beforeRevision: revision(before),
        afterRevision: revision(after),
        at: new Date(event.atMs).toISOString().replace(".000Z", "Z"),
      };
    });
  return {
    data: { environmentId: row.environmentId, entries, nextCursor: null },
    human: entries
      .map((e) =>
        [
          e.at,
          e.actorId,
          e.title ?? e.action,
          e.detail,
          e.itemId,
          e.operationId,
        ]
          .filter(Boolean)
          .join("   "),
      )
      .join("\n"),
    exitCode: 0,
  };
}
