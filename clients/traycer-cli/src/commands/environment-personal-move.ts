import { randomUUID } from "node:crypto";
import { z } from "zod";
import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
import {
  bindingSchema,
  environmentVersionSchema,
  sameOwner,
} from "@traycer/protocol/environment/multi-environment";
import {
  taskMovePreviewResponseSchema,
  type TaskMovePlan,
  type TaskMove,
} from "@traycer/protocol/host/epic/task-move-cloud";
import {
  taskMoveViaHttp,
  type TaskMoveCall,
} from "@traycer-clients/shared/host-client/task-move";
import {
  unavailable,
  denied,
  missing,
  request,
  resolveEnvironment,
  stalePreview,
  taskServer,
  type EnvironmentSession,
  version,
} from "../internal/environment-directory";
import {
  identify,
  saveOperation,
  uncertain,
} from "../internal/environment-operations";
import type { CommandResult } from "../runner/runner";
import type { Endpoints } from "./environment-move";
import { hostPlacement } from "./environment-task";

export const personalMoveSchema = z.strictObject({
  kind: z.literal("personalTask"),
  taskId: z.string().min(1),
  moveId: z.uuid(),
  from: environmentVersionSchema,
  to: environmentVersionSchema,
  receiver: bindingSchema,
  preview: taskMovePreviewResponseSchema,
});
type Saved = z.infer<typeof personalMoveSchema>;

async function releasedMove(server: EnvironmentSession, call: TaskMoveCall) {
  const { cloud } = server;
  const token = cloud.onOriginSignIn() && cloud.bearer.getBearerToken();
  if (!token) throw denied();
  const answer = await taskMoveViaHttp(
    cloud.authnBaseUrl,
    token,
    null,
    cloud.transport,
    call,
  );
  if (!cloud.onOriginSignIn()) throw denied();
  if (answer.kind === "refused") throw stalePreview();
  return answer;
}

function plan(to: Saved["to"], receiver: Saved["receiver"]): TaskMovePlan {
  return {
    to: { kind: "team", environmentId: to.environmentId },
    targetHostId: receiver.hostId,
    privateChatIds: [],
    leaveChatIds: [],
    cloudCopyChatIds: [],
  };
}

async function previewPersonal(
  server: EnvironmentSession,
  taskId: string,
  pair: Endpoints,
  receiver: Saved["receiver"],
) {
  const { source, destination, to } = pair;
  if (
    source.owner.kind !== "personal" ||
    source.owner.userId !== server.personId ||
    !source.entry?.isDefault ||
    destination.owner.kind !== "team" ||
    !destination.entry?.isDefault ||
    destination.entry.role !== "editor"
  )
    throw missing();
  if (
    !source.capabilities.includes("moveTaskOut") ||
    !destination.capabilities.includes("moveTaskIn")
  )
    throw denied();

  // A miss in the scoped list alone proves neither ownership nor a missing stamp.
  const { task } = await request(
    server,
    "scoped.epic.move",
    { path: "api/tasks/context", body: { taskId, discoveryVersion: 1 } },
    z.object({
      task: z
        .object({
          taskHome: z.unknown().optional(),
          ownerTeamId: z.unknown().optional(),
          ownerEnvironmentId: z.string().optional(),
          epic: z
            .object({
              light: z.object({ id: z.string() }).nullish(),
              permission: z
                .object({
                  role: z.string(),
                  accessType: z.string(),
                  userId: z.string().optional(),
                })
                .nullish(),
            })
            .nullish(),
        })
        .nullable(),
    }),
  );
  const permission = task?.epic?.permission;
  if (
    task?.epic?.light?.id !== taskId ||
    task.taskHome !== undefined ||
    task.ownerTeamId !== undefined ||
    (task.ownerEnvironmentId !== undefined &&
      task.ownerEnvironmentId !== source.environmentId) ||
    permission?.role !== "owner" ||
    permission.accessType !== "direct" ||
    permission.userId !== server.personId
  )
    throw missing();
  const answer = await releasedMove(server, {
    op: "preview",
    body: { taskId, plan: plan(to, receiver) },
  });
  if (answer.kind !== "preview") throw unavailable();
  const { preview } = answer;
  if (preview.refusals.length) throw denied();
  // The preview also lists blockers on unticked private trees. Only start
  // knows which blockers apply to the shared chats in this plan.
  return preview;
}

export async function reviewPersonal(
  session: EnvironmentSession,
  server: EnvironmentSession,
  pair: Endpoints,
  taskId: string,
  receiver: Saved["receiver"],
  hostName: string,
): Promise<CommandResult> {
  const { source, destination, from, to } = pair;
  const preview = await previewPersonal(server, taskId, pair, receiver);
  const saved: Saved = {
    kind: "personalTask",
    taskId,
    moveId: randomUUID(),
    from,
    to,
    receiver,
    preview,
  };
  const identity = identify(session, to.owner, saved);
  await saveOperation(session, to.owner, identity, saved);
  const { operationId } = identity;
  const lost = preview.losesAccess.map((loss) => {
    switch (loss.kind) {
      case "person":
        return loss.userId;
      case "team":
        return (
          session.rows.find((row) => row.environmentId === loss.environmentId)
            ?.label ?? loss.environmentId
        );
      case "organization":
        return session.teams.get(loss.organizationId) ?? loss.organizationId;
      default:
        return loss.kind;
    }
  });
  const channels = preview.bindingImpacts.filter((item) => !item.keepsRunning);
  return {
    data: { operationId, ...saved },
    human: [
      source.label + " → " + destination.label + " · " + hostName,
      ...lost.map((name) => name + " loses access."),
      ...channels.map(
        (item) =>
          (item.scopeLabel ?? item.provider) +
          (item.outcome === "will_pause" ? " pauses." : " may pause."),
      ),
      "Confirm with traycer task move --confirm " + operationId,
    ].join("\n"),
    exitCode: 0,
  };
}

export async function personalResult(
  session: EnvironmentSession,
  saved: Saved,
  operationId: string,
  confirm: boolean,
): Promise<CommandResult> {
  const { taskId, moveId, from, to, receiver } = saved;
  const destination = resolveEnvironment(session, to.environmentId);
  if (
    !destination.entry ||
    !destination.capabilities.includes("read") ||
    destination.entry.generation !== to.generation ||
    !sameOwner(destination.owner, to.owner) ||
    destination.owner.kind !== "team" ||
    from.owner.kind !== "personal" ||
    from.owner.userId !== session.personId
  )
    throw denied();
  const server = await taskServer(session);
  const read = async () => {
    const answer = await releasedMove(server, { op: "get", body: { taskId } });
    if (answer.kind !== "move") throw uncertain(operationId);
    return answer;
  };
  function result(move: TaskMove | null): CommandResult {
    if (
      !move ||
      move.moveId !== moveId ||
      move.from.kind !== "personal" ||
      move.from.userId !== session.personId ||
      move.to.kind !== "team" ||
      move.to.environmentId !== to.environmentId ||
      move.targetHostId !== receiver.hostId
    )
      throw uncertain(operationId);
    return {
      data: { operationId, move },
      human:
        operationId +
        "   " +
        (move.state === "done"
          ? "Committed · " +
            taskId +
            " is in " +
            destination.label +
            " on " +
            receiver.hostId
          : move.state),
      exitCode: 0,
    };
  }
  const prior = await read();
  if (!confirm || prior.move?.moveId === moveId) return result(prior.move);
  if (!prior.startsAllowed) throw denied();
  const source = resolveEnvironment(session, from.environmentId);
  if (
    !source.entry ||
    canonicalJsonSha256(version(source.entry)) !== canonicalJsonSha256(from) ||
    canonicalJsonSha256(version(destination.entry)) !==
      canonicalJsonSha256(to) ||
    canonicalJsonSha256(
      await hostPlacement(session, destination, receiver.hostId),
    ) !== canonicalJsonSha256(receiver)
  )
    throw stalePreview();
  const fresh = await previewPersonal(
    server,
    taskId,
    { source, destination, from, to },
    receiver,
  );
  if (canonicalJsonSha256(fresh) !== canonicalJsonSha256(saved.preview))
    throw stalePreview();
  const answer = await releasedMove(server, {
    op: "start",
    body: { taskId, moveId, plan: plan(to, receiver) },
  });
  return result(answer.kind === "move" ? answer.move : (await read()).move);
}
