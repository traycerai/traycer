import { environmentKeySchema } from "@traycer/protocol/environment/directory";
import {
  reclaimSchema,
  previewReclaim,
  confirmReclaim,
  reclaimStatus,
} from "./environment-reclaim";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
import {
  sameOwner,
  environmentVersionSchema,
} from "@traycer/protocol/environment/multi-environment";
import {
  taskMoveSchema,
  taskMoveStatusSchema,
} from "@traycer/protocol/environment/operation-codecs";
import {
  denied,
  discover,
  stalePreview,
  invalid,
  missing,
  request,
  requireMethod,
  resolveEnvironment,
  taskServer,
  unavailable,
  version,
  type EnvironmentRow,
  type EnvironmentSession,
} from "../internal/environment-directory";
import {
  identify,
  outcomeUncertain,
  readSaved,
  saveOperation,
  uncertain,
} from "../internal/environment-operations";
import type { CommandResult } from "../runner/runner";
import { hostInventory } from "./environment";
import {
  hostPlacement,
  matchesInventory,
  requireVisibleTask,
} from "./environment-task";
import type { EnvironmentCommand } from "./environment";

const previewPath = "api/tasks/move/scoped/";
const taskConfirmation = z.strictObject({
  kind: z.literal("task"),
  preview: taskMoveSchema,
});
export type Endpoints = {
  source: EnvironmentRow;
  destination: EnvironmentRow;
  from: z.infer<typeof environmentVersionSchema>;
  to: z.infer<typeof environmentVersionSchema>;
};

function endpoints(
  session: EnvironmentSession,
  resource: "task" | "host",
  { from, to }: { from: string; to: string },
): Endpoints {
  const source = resolveEnvironment(session, from);
  const destination = resolveEnvironment(session, to);
  if (session.actingAs !== null || !source.entry || !destination.entry)
    throw denied();
  if (resource === "task") {
    if (
      !source.capabilities.includes("moveTaskOut") ||
      !destination.capabilities.includes("moveTaskIn")
    )
      throw denied();
  } else if (
    !source.capabilities.includes("useComputer") ||
    (source.owner.kind !== "team" &&
      !source.capabilities.includes("moveComputerOut")) ||
    !destination.capabilities.includes("moveComputerIn")
  )
    throw denied();
  if (
    source.environmentId === destination.environmentId &&
    !(
      resource === "host" &&
      source.owner.kind === "personal" &&
      source.entry.isDefault
    )
  )
    throw invalid("Check the source and destination.");
  return {
    source,
    destination,
    from: version(source.entry),
    to: version(destination.entry),
  };
}

function same(left: unknown, right: unknown) {
  return canonicalJsonSha256(left) === canonicalJsonSha256(right);
}

export async function move(
  session: EnvironmentSession,
  input: Extract<EnvironmentCommand, { kind: "move" }>,
): Promise<CommandResult> {
  if (
    ![input.from, input.to].every(
      (selector) =>
        environmentKeySchema.safeParse(selector).success ||
        session.rows.some((row) => row.environmentId === selector),
    )
  )
    await discover(session);
  if (input.resource === "host") {
    const source = environmentKeySchema.safeParse(input.from).success
      ? session.rows.find((row) => row.environmentId === input.from)
      : resolveEnvironment(session, input.from);
    if (!source?.entry || !source.capabilities.includes("useComputer"))
      return previewReclaim(session, {
        ...input,
        from: source?.environmentId ?? input.from,
      });
  }
  const pair = endpoints(session, input.resource, input);
  if (input.resource === "host")
    return (await import("./environment-computer-move")).computerMove(
      session,
      pair,
      input.id,
      null,
    );
  return reviewTask(session, pair, input);
}
async function reviewTask(
  session: EnvironmentSession,
  pair: Endpoints,
  input: Extract<EnvironmentCommand, { kind: "move" }>,
): Promise<CommandResult> {
  if (!input.host) throw missing();
  const { source, destination, from, to } = pair;
  const server = await taskServer(session);
  requireMethod(server, "scoped.epic.move");
  const receiver = await hostPlacement(session, destination, input.host);
  if (
    receiver.kind === "sandbox" ||
    !z.uuid().safeParse(receiver.hostId).success
  )
    throw denied();
  const host = (await hostInventory(session)).get(receiver.hostId);
  if (!host || !matchesInventory(receiver, host)) throw missing();
  const home = await requireVisibleTask(server, source, input.id);
  const moveId = randomUUID();
  const identity = identify(session, to.owner, {
    home,
    from,
    to,
    receiver,
    moveId,
  });
  const operation = { ...identity, target: to };
  const preview = await request(
    server,
    "scoped.epic.move",
    {
      path: previewPath + "preview",
      body: { home, operation, receiver, moveId },
    },
    taskMoveSchema,
  );
  if (
    !same(preview.operation, operation) ||
    !same(preview.home, home) ||
    !same(preview.source, from) ||
    !same(preview.receiver, receiver) ||
    preview.moveId !== moveId
  )
    throw unavailable();
  checkRights(preview);
  const { gained, lost } = audience(preview);
  await saveOperation(session, to.owner, identity, { kind: "task", preview });
  return showReview(session, pair, {
    preview,
    gained,
    lost,
    hostName: host.displayName ?? receiver.hostId,
  });
}
function checkRights(preview: z.infer<typeof taskMoveSchema>) {
  if (
    !preview.taskAllowed ||
    !preview.canAdopt ||
    !preview.sourceCapabilities.includes("moveTaskOut") ||
    !preview.destinationCapabilities.includes("moveTaskIn")
  )
    throw denied();
}
function showReview(
  session: EnvironmentSession,
  pair: Endpoints,
  display: {
    preview: z.infer<typeof taskMoveSchema>;
    gained: number;
    lost: number;
    hostName: string;
  },
): CommandResult {
  const { preview, gained, lost, hostName } = display;
  const { source, destination, from, to } = pair;
  const {
    operation: { operationId },
    receiver,
    moveId,
    home,
  } = preview;
  const count = preview.pausedBots.length;
  const bots =
    count +
    " " +
    (count === 1 ? "bot pauses" : "bots pause") +
    (preview.pausedChannels.length
      ? " in " + preview.pausedChannels.join(", ")
      : "");
  const payer =
    preview.payerId === session.personId
      ? "Personal"
      : (session.teams.get(preview.payerId) ?? preview.payerId);
  const lines = [
    source.label + " → " + destination.label + " · " + hostName,
    gained +
      (gained === 1 ? " more reader · " : " more readers · ") +
      preview.chats.length +
      (preview.chats.length === 1 ? " chat moves" : " chats move") +
      " · " +
      bots,
    ...(lost
      ? [lost === 1 ? "1 person loses access." : lost + " people lose access."]
      : []),
    "Sandboxes stay in " + source.name + ". " + payer + " pays.",
    "Confirm with traycer task move --confirm " + operationId,
  ];
  return {
    data: {
      operationId,
      moveId,
      taskId: home.taskId,
      from,
      to,
      receiver,
      readerCount: gained,
      lostReaderCount: lost,
      chatCount: preview.chats.length,
      pausedBotCount: count,
      pausedChannels: preview.pausedChannels,
      payerId: preview.payerId,
    },
    human: lines.join("\n"),
    exitCode: 0,
  };
}

function audience(preview: z.infer<typeof taskMoveSchema>) {
  const { gainedReaders, lostReaders, previousAudienceSize, changedReaders } =
    preview;
  if (
    !gainedReaders ||
    !lostReaders ||
    previousAudienceSize === undefined ||
    lostReaders.length > previousAudienceSize ||
    gainedReaders.length + lostReaders.length !== changedReaders.length
  )
    throw unavailable();
  return { gained: gainedReaders.length, lost: lostReaders.length };
}
function checkStatus(
  preview: z.infer<typeof taskMoveSchema>,
  result: z.infer<typeof taskMoveStatusSchema>,
) {
  const {
    operation: { operationId, target },
    moveId,
    receiver,
    home: { taskId },
  } = preview;
  if (result.operationId !== operationId || result.moveId !== moveId)
    throw uncertain(operationId);
  if (
    "home" in result &&
    (result.home.taskId !== taskId ||
      result.home.homeEnvironmentId !== target.environmentId ||
      BigInt(result.home.homeRevision) !==
        BigInt(preview.home.homeRevision) + 1n ||
      !same(receiver, result.receiver) ||
      (result.state === "ready" && result.chats.some((chat) => !chat.adopted)))
  )
    throw uncertain(operationId);

  if (result.state === "ready") {
    const ids = new Set(result.chats.map((chat) => chat.chatId));
    if (preview.chats.some((id) => !ids.has(id))) throw uncertain(operationId);
  }
}
async function taskResult(
  session: EnvironmentSession,
  preview: z.infer<typeof taskMoveSchema>,
  confirm: boolean,
): Promise<CommandResult> {
  const {
    operation: { operationId, target },
    moveId,
    home: { taskId },
    receiver,
  } = preview;
  const row = resolveEnvironment(session, target.environmentId);
  if (
    !row.entry ||
    !row.capabilities.includes("read") ||
    row.entry.generation !== target.generation ||
    !sameOwner(row.owner, target.owner)
  )
    throw denied();
  const server = await taskServer(session);
  requireMethod(server, "scoped.epic.move");
  const read = () =>
    request(
      server,
      "scoped.epic.move",
      { path: previewPath + "status", body: { operationId, moveId } },
      taskMoveStatusSchema,
    );
  const result = confirm
    ? await request(
        server,
        "scoped.epic.move",
        { path: previewPath + "confirm", body: preview },
        taskMoveStatusSchema,
      ).catch((error: unknown) => {
        if (!outcomeUncertain(error)) throw error;
        return read().catch(() => {
          throw uncertain(operationId);
        });
      })
    : await read();
  checkStatus(preview, result);
  return {
    data: result,
    human:
      operationId +
      "   " +
      (result.state === "ready"
        ? "Committed · " +
          taskId +
          " is in " +
          row.label +
          " on " +
          receiver.hostId
        : result.state),
    exitCode: 0,
  };
}

export async function confirmMove(
  session: EnvironmentSession,
  resource: "host" | "task",
  operationId: string,
): Promise<CommandResult> {
  const { identity, continuation } = await readSaved(session, operationId);
  if (resource === "host") {
    const claim = reclaimSchema.safeParse(continuation);
    if (claim.success) return confirmReclaim(session, claim.data, identity);
    const { computerMove, computerConfirmationSchema, computerStatus } =
      await import("./environment-computer-move");
    const saved = computerConfirmationSchema.safeParse(continuation);
    if (!saved.success) throw missing();
    if (saved.data.acceptanceId !== null)
      return computerStatus(session, saved.data, operationId);
    const { hostId, from, to } = saved.data;
    const pair = endpoints(session, "host", {
      from: from.environmentId,
      to: to.environmentId,
    });
    if (!same(pair.from, from) || !same(pair.to, to)) throw stalePreview();
    return computerMove(session, pair, hostId, { identity, saved: saved.data });
  }
  const saved = taskConfirmation.safeParse(continuation);
  if (!saved.success) throw missing();
  const { preview } = saved.data;
  const { source, operation, receiver } = preview;
  audience(preview);
  const pair = endpoints(session, "task", {
    from: source.environmentId,
    to: operation.target.environmentId,
  });
  if (
    identity.fingerprint !==
      canonicalJsonSha256({
        actor: identity.actor,
        body: {
          home: preview.home,
          from: source,
          to: operation.target,
          receiver,
          moveId: preview.moveId,
        },
      }) ||
    !same(pair.from, source) ||
    !same(operation, { ...identity, target: pair.to }) ||
    !same(
      receiver,
      await hostPlacement(session, pair.destination, receiver.hostId),
    )
  )
    throw stalePreview();
  return taskResult(session, preview, true);
}

export async function moveStatus(
  session: EnvironmentSession,
  saved: { identity: { operationId: string }; continuation?: unknown },
): Promise<CommandResult> {
  const { operationId } = saved.identity;
  const task = taskConfirmation.safeParse(saved.continuation);
  if (task.success) {
    if (task.data.preview.operation.operationId !== operationId)
      throw missing();
    return taskResult(session, task.data.preview, false);
  }
  const { computerStatus, computerConfirmationSchema } =
    await import("./environment-computer-move");
  const claim = reclaimSchema.safeParse(saved.continuation);
  if (claim.success) return reclaimStatus(session, claim.data, operationId);
  const host = computerConfirmationSchema.safeParse(saved.continuation);
  if (!host.success) throw missing();
  return computerStatus(session, host.data, operationId);
}
