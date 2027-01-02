import { version } from "@/hooks/environment/environment-version";
import { z } from "zod";
import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
import type {
  TaskMove,
  TaskMoveStatus,
  TaskPage,
} from "@traycer/protocol/environment/environment-operations";
import {
  bindingSchema,
  sameOwner,
  type DirectoryPage,
  type EnvironmentBinding,
} from "@traycer/protocol/environment/multi-environment";
import {
  taskMoveSchema,
  taskMoveStatusSchema,
  taskPageSchema,
} from "@traycer/protocol/environment/operation-codecs";
import { hostListResponseSchema } from "@traycer/protocol/host/host-status";
import {
  scopedAuthn,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import type { AuthService } from "@/lib/auth/auth-service";
import { verifiedSessionKey } from "@/lib/auth/sign-in-lifetime";
import { useAuthStore } from "@/stores/auth/auth-store";
export interface TargetOption {
  readonly hostId: string;
  readonly label: string;
  readonly sandbox: boolean;
  readonly statusLabel: string;
  readonly dotKind: "online" | "offline";
}

type Entry = DirectoryPage["authorized"][number];

export interface MoveSession {
  readonly identity: DirectoryIdentity;
  readonly auth: AuthService;
  readonly sessionKey: string;
}

export interface MoveRoute {
  readonly source: Entry;
  readonly destination: Entry;
  readonly taskId: string;
}

const path = "/api/tasks/move/scoped/";
const unavailable = "This move couldn't be checked. Check again in a moment.";
const placementsSchema = z.strictObject({ bindings: z.array(bindingSchema) });

export function currentMoveSession(session: MoveSession): boolean {
  const { identity, sessionKey, auth } = session;
  const live = useAuthStore.getState().contextMetadata;
  return (
    verifiedSessionKey(auth) === sessionKey &&
    live?.userId === identity.userId &&
    live.actingEnvironmentId === identity.actingEnvironmentId &&
    !live.directoryIncomplete &&
    live.directory === identity.directory &&
    live.scopedMethods === identity.scopedMethods &&
    identity.directory.nextCursor === null
  );
}

function checkRoute(session: MoveSession, route: MoveRoute) {
  const { source, destination } = route;
  const { directory } = session.identity;
  if (
    !currentMoveSession(session) ||
    source.environmentId === destination.environmentId ||
    !source.capabilities.includes("moveTaskOut") ||
    !destination.capabilities.includes("moveTaskIn") ||
    !destination.capabilities.includes("useComputer") ||
    ![source, destination].every(
      (entry) =>
        entry.capabilities.includes("read") &&
        directory.authorized.includes(entry) &&
        directory.owners.some(
          (row) =>
            sameOwner(row.owner, entry.owner) &&
            row.directoryRevision === entry.directoryRevision,
        ),
    )
  ) {
    throw new Error(unavailable);
  }
}

function acceptsBinding(binding: EnvironmentBinding, entry: Entry): boolean {
  return (
    binding.environmentId === entry.environmentId &&
    sameOwner(binding.owner, entry.owner) &&
    binding.generation === entry.generation &&
    binding.movingAcceptanceId === null &&
    binding.registrationGen !== undefined &&
    (binding.mode !== "local" || entry.isDefault)
  );
}

async function readBindings(session: MoveSession, route: MoveRoute) {
  checkRoute(session, route);
  const { destination } = route;
  const { bindings } = await scopedAuthn(
    session.auth.environmentCloud(),
    session.identity,
    {
      method: "scoped.host.directory",
      path:
        "api/v3/hosts/placements?environmentId=" +
        encodeURIComponent(destination.environmentId),
      schema: placementsSchema,
    },
  );
  if (
    new Set(bindings.map((binding) => binding.hostId)).size !== bindings.length
  )
    throw new Error(unavailable);
  return bindings.filter((binding) => acceptsBinding(binding, destination));
}

export async function readMoveComputers(
  session: MoveSession,
  route: MoveRoute,
) {
  checkRoute(session, route);
  const [bindings, inventory] = await Promise.all([
    readBindings(session, route),
    scopedAuthn(session.auth.environmentCloud(), session.identity, {
      method: "scoped.host.directory",
      path: "api/v3/hosts?include=sandboxState,owner",
      schema: hostListResponseSchema,
    }),
  ]);
  const options: TargetOption[] = [];
  const hosts = new Map(inventory.hosts.map((host) => [host.hostId, host]));
  for (const binding of bindings) {
    const host = hosts.get(binding.hostId);
    if (!host || host.kind !== binding.kind) continue;
    const online = host.status.connectivity === "connectable";
    options.push({
      hostId: binding.hostId,
      label: host.displayName ?? binding.hostId,
      sandbox: binding.kind === "sandbox",
      statusLabel: online ? "Online" : "Offline",
      dotKind: online ? "online" : "offline",
    });
  }
  return { bindings, options };
}

async function readHome(
  session: MoveSession,
  route: MoveRoute,
  operationId: string,
) {
  const { source, taskId } = route;
  const environmentId = source.environmentId;
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    checkRoute(session, route);
    const page: TaskPage = taskPageSchema.parse(
      await session.auth.scopedTaskRequest(
        "scoped.epic.list",
        "/api/tasks/scoped/list",
        { environmentId, cursor, limit: 100 },
        operationId,
      ),
    );
    for (const row of page.rows) {
      if (
        row.home.homeEnvironmentId !== environmentId ||
        !sameOwner(row.owner, source.owner)
      )
        throw new Error(unavailable);
      if (row.home.taskId === taskId && row.origin === "environment")
        return row.home;
    }
    cursor = page.nextCursor;
    if (cursor !== null) {
      if (seen.has(cursor)) throw new Error(unavailable);
      seen.add(cursor);
    }
  } while (cursor !== null);
  throw new Error(unavailable);
}

function same(a: unknown, b: unknown): boolean {
  return canonicalJsonSha256(a) === canonicalJsonSha256(b);
}

export async function previewTaskMove(
  session: MoveSession,
  route: MoveRoute,
  receiver: EnvironmentBinding,
): Promise<TaskMove> {
  if (!acceptsBinding(receiver, route.destination))
    throw new Error(unavailable);
  const operationId = crypto.randomUUID();
  const moveId = crypto.randomUUID();
  const home = await readHome(session, route, operationId);
  checkRoute(session, route);
  const from = version(route.source);
  const to = version(route.destination);
  const { identity } = session;
  const owner = identity.directory.owners.find((row) =>
    sameOwner(row.owner, to.owner),
  );
  if (!owner || (to.owner.kind === "team" && owner.seatId === null))
    throw new Error(unavailable);
  const actor = {
    personId: identity.userId,
    actingAs: identity.actingEnvironmentId ?? null,
    seatId: owner.seatId,
  };
  const fingerprint = canonicalJsonSha256({
    actor,
    body: { home, from, to, receiver, moveId },
  });
  const operation = { operationId, actor, fingerprint, target: to };
  const response = await session.auth.scopedTaskRequest(
    "scoped.epic.move",
    path + "preview",
    { home, operation, receiver, moveId },
    operationId,
  );
  checkRoute(session, route);
  const preview = taskMoveSchema.parse(response);
  // A transforming parser must never silently change what is confirmed.
  if (
    !same(preview, response) ||
    preview.moveId !== moveId ||
    !same(preview.operation, operation) ||
    !same(preview.home, home) ||
    !same(preview.source, from) ||
    !same(preview.receiver, receiver)
  )
    throw new Error(unavailable);
  return preview;
}

export function canConfirmMove(preview: TaskMove): boolean {
  return (
    preview.taskAllowed &&
    preview.canAdopt &&
    preview.sourceCapabilities.includes("moveTaskOut") &&
    preview.destinationCapabilities.includes("moveTaskIn")
  );
}

function checkedStatus(preview: TaskMove, response: unknown): TaskMoveStatus {
  const result = taskMoveStatusSchema.parse(response);
  if (
    result.operationId !== preview.operation.operationId ||
    result.moveId !== preview.moveId
  )
    throw new Error(unavailable);
  if ("home" in result) {
    if (
      result.home.taskId !== preview.home.taskId ||
      BigInt(result.home.homeRevision) <= BigInt(preview.home.homeRevision) ||
      result.home.homeEnvironmentId !==
        preview.operation.target.environmentId ||
      !same(result.receiver, preview.receiver)
    )
      throw new Error(unavailable);
    if (result.state === "ready") {
      // A retired receiver leaves chats at rest in the destination.
      const reported = new Set(result.chats.map((chat) => chat.chatId));
      if (
        reported.size !== result.chats.length ||
        !preview.chats.every((id) => reported.has(id))
      )
        throw new Error(unavailable);
    }
  }
  return result;
}

export async function confirmTaskMove(
  session: MoveSession,
  route: MoveRoute,
  preview: TaskMove,
): Promise<TaskMoveStatus | null> {
  if (
    !canConfirmMove(preview) ||
    !same(preview.source, version(route.source)) ||
    !same(preview.operation.target, version(route.destination)) ||
    preview.home.taskId !== route.taskId ||
    preview.operation.actor.seatId !==
      session.identity.directory.owners.find((row) =>
        sameOwner(row.owner, route.destination.owner),
      )?.seatId ||
    preview.operation.actor.personId !== session.identity.userId ||
    preview.operation.actor.actingAs !==
      (session.identity.actingEnvironmentId ?? null)
  )
    throw new Error(unavailable);
  const bindings = await readBindings(session, route);
  checkRoute(session, route);
  if (!bindings.some((binding) => same(binding, preview.receiver)))
    throw new Error(unavailable);
  try {
    return checkedStatus(
      preview,
      await session.auth.scopedTaskRequest(
        "scoped.epic.move",
        path + "confirm",
        preview,
        preview.operation.operationId,
      ),
    );
  } catch {
    // The write may already be durable. Only status can resolve it now.
    return null;
  }
}

export async function readMoveStatus(
  session: MoveSession,
  preview: TaskMove,
): Promise<TaskMoveStatus> {
  const {
    operation: { operationId, target },
    moveId,
  } = preview;
  if (
    !currentMoveSession(session) ||
    preview.operation.actor.personId !== session.identity.userId ||
    preview.operation.actor.actingAs !==
      (session.identity.actingEnvironmentId ?? null) ||
    !session.identity.directory.authorized.some(
      (row) =>
        row.environmentId === target.environmentId &&
        row.generation === target.generation &&
        sameOwner(row.owner, target.owner) &&
        row.capabilities.includes("read"),
    )
  )
    throw new Error(unavailable);
  const response = await session.auth.scopedTaskRequest(
    "scoped.epic.move",
    path + "status",
    { operationId, moveId },
    operationId,
  );
  if (!currentMoveSession(session)) throw new Error(unavailable);
  return checkedStatus(preview, response);
}
