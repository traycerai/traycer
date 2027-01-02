import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { writeFileAtomic } from "@traycer/protocol/config/data-bootstrap-records";
import { ensurePrivateDir } from "../store/paths";
import { environmentPath } from "@traycer-clients/shared/environment/environment-cloud";
import {
  joinRequestListSchema,
  rosterListSchema,
} from "@traycer/protocol/environment/operation-codecs";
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
  { kind: "access" | "request" | "approve" | "requestStatus" }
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
    input.kind !== "access" ||
    !session.rows.some((row) => row.environmentId === input.environment)
  )
    await discover(session);
  if (input.kind === "requestStatus")
    return requestStatus(session, input.requestId);
  const row = resolveEnvironment(session, input.environment);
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

// Once a request succeeds the environment leaves discovery. Preserve only
// the exact request association, scoped to this sign-in and accepted seat.
function requestFile(
  session: EnvironmentSession,
  row: EnvironmentRow,
  requestId: string,
) {
  const { seatId } = actor(session, row.owner);
  return operationPath(
    session,
    JSON.stringify(["request", seatId, row.owner, requestId]),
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
  if (status === "pending") {
    const file = requestFile(session, row, requestId);
    await ensurePrivateDir(dirname(file));
    await writeFileAtomic(file, environmentId);
  }
  return {
    data: {
      environmentId,
      requestId,
      status,
      ...(operationId ? { operationId } : {}),
    },
    human:
      requestId +
      "   " +
      row.label +
      "    " +
      (status === "pending" ? "Waiting for an Editor" : labelForRole(status)),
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
    const row = session.rows.find(
      (item) => item.entry && sameOwner(owner, item.owner),
    );
    if (!row) continue;
    const environmentId = await readFile(
      requestFile(session, row, requestId),
      "utf8",
    ).catch(() => null);
    const joined = session.rows.find(
      (item) =>
        item.environmentId === environmentId &&
        sameOwner(owner, item.owner) &&
        item.entry &&
        item.capabilities.includes("readPeople"),
    );
    if (joined)
      return {
        data: { environmentId, requestId, status: "approved" },
        human: requestId + "   " + joined.label + "    Approved",
        exitCode: 0,
      };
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
      (role === "editor" ? "an Editor" : "a Viewer") +
      ". Revision " +
      next +
      ".",
    exitCode: 0,
  };
}
