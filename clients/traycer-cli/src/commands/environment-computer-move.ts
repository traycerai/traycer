import { cliError, CLI_ERROR_CODES } from "../runner/errors";
import { z } from "zod";
import {
  onePlanMovePlanSchema,
  readOnePlanMoveVerdict,
  recordOnePlanMoveAcceptance,
} from "@traycer-clients/shared/environment/one-plan-move";
import {
  type MoveRow,
  moveDisclosureSchema,
  moveDirectionSchema,
} from "@traycer/protocol/environment/move-plan";
import {
  bindingSchema,
  environmentVersionSchema,
  referenceSchema,
  sameOwner,
  type EnvironmentActor,
} from "@traycer/protocol/environment/multi-environment";
import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
import { resolveHostAuth } from "../internal/host-auth";
import { PLAIN_DISPATCH, hostRpcToCliError } from "../internal/host-rpc";
import {
  readTaskCloud,
  readTaskHosts,
  openTaskPlacement,
} from "../internal/task-placement";
import {
  invalid,
  denied,
  stalePreview,
  missing,
  request,
  requireMethod,
  resolveEnvironment,
  unavailable,
  type EnvironmentSession,
} from "../internal/environment-directory";
import {
  identify,
  saveOperation,
  uncertain,
} from "../internal/environment-operations";
import type { CommandResult } from "../runner/runner";
import type { Endpoints } from "./environment-move";
import { hostPlacement } from "./environment-task";

function settingLine(row: MoveRow) {
  const display = (value: string | null, detail: string | null) =>
    [value, detail].filter((part) => part !== null).join(" · ") || "—";
  return (
    row.label +
    " · " +
    display(row.before, row.beforeDetail) +
    " → " +
    display(row.after, row.afterDetail)
  );
}

function stillWorking() {
  return cliError({
    code: CLI_ERROR_CODES.INVALID_ARGUMENT,
    message: "Still working.",
    details: { kind: "still_working" },
    exitCode: 1,
  });
}

const executionFloor = {
  method: "environment.move.execute",
  version: { major: 1, minor: 1 },
} as const;

export const computerConfirmationSchema = z.strictObject({
  kind: z.literal("host"),
  from: environmentVersionSchema,
  to: environmentVersionSchema,
  hostId: referenceSchema,
  binding: bindingSchema,
  direction: moveDirectionSchema,
  planHash: referenceSchema,
  disclosure: moveDisclosureSchema,
  activeTurns: z.number().int().nonnegative().optional(),
  acceptanceId: referenceSchema.nullable(),
});
type Confirmation = z.infer<typeof computerConfirmationSchema>;

export async function computerStatus(
  session: EnvironmentSession,
  saved: Confirmation,
  operationId: string,
): Promise<CommandResult> {
  const destination = resolveEnvironment(session, saved.to.environmentId);
  if (
    !destination.capabilities.includes("read") ||
    destination.entry?.generation !== saved.to.generation ||
    !sameOwner(destination.owner, saved.to.owner)
  )
    throw denied();
  requireMethod(session, "scoped.host.settle");
  const result =
    saved.acceptanceId === null
      ? { kind: "waiting" as const }
      : await readOnePlanMoveVerdict(session.cloud, {
          hostId: saved.hostId,
          acceptanceId: saved.acceptanceId,
          direction: saved.direction,
          sourceEnvironmentId: saved.binding.boundEnvironmentId,
          targetEnvironmentId: saved.to.environmentId,
          commitGeneration: saved.binding.sharingGeneration + 1,
        }).catch(() => {
          throw uncertain(operationId);
        });
  if (!session.cloud.onOriginSignIn()) throw denied();
  if (
    result.kind === "committed" &&
    result.environmentId !== saved.to.environmentId
  )
    throw uncertain(operationId);
  return {
    data: {
      operationId,
      hostId: saved.hostId,
      from: saved.from,
      to: saved.to,
      status: result.kind,
    },
    human: operationId + "   " + result.kind,
    exitCode: 0,
  };
}

export async function computerMove(
  session: EnvironmentSession,
  pair: Endpoints,
  hostId: string,
  confirm: {
    identity: {
      operationId: string;
      fingerprint: string;
      actor: EnvironmentActor;
    };
    saved: Confirmation;
  } | null,
): Promise<CommandResult> {
  const { source, destination, from, to } = pair;
  requireMethod(session, "scoped.host.plan");
  requireMethod(session, "scoped.host.accept");
  requireMethod(session, "scoped.host.settle");
  const binding = await hostPlacement(session, source, hostId);
  if (binding.kind === "sandbox") throw denied();
  if (binding.mode !== "local" && from.environmentId === to.environmentId)
    throw invalid("Check the source and destination.");
  const auth = await resolveHostAuth("required");
  if (
    !auth ||
    auth.userId !== session.personId ||
    !session.cloud.onOriginSignIn()
  )
    throw denied();
  const taskCloud = await readTaskCloud(auth);
  const host = (await readTaskHosts(taskCloud)).find(
    (row) => row.hostId === hostId,
  );
  if (!host || host.kind === "sandbox") throw missing();
  const hostVersion = host.status.appVersion;
  if (!hostVersion) throw unavailable();
  const placement = await openTaskPlacement(taskCloud, host);
  try {
    const snapshot = await placement
      .request(
        "host.effectiveSettings.read",
        {},
        {
          ...PLAIN_DISPATCH,
          // Refuse before preparing an acceptance on a computer that cannot
          // execute the reviewed destination. Recheck on the write itself.
          requiredHostMethodVersion: executionFloor,
        },
      )
      .catch((error: unknown) => {
        throw hostRpcToCliError(error);
      });
    if (
      snapshot.hostId !== hostId ||
      snapshot.bindingKind !== binding.mode ||
      snapshot.environmentId !== binding.boundEnvironmentId ||
      snapshot.sharingGeneration !== binding.sharingGeneration
    )
      throw unavailable();
    const direction = moveDirectionSchema.safeParse(
      binding.mode + "_to_" + to.owner.kind,
    );
    if (!direction.success) throw unavailable();
    const { activeTurns } = await placement
      .request(
        "environment.previewLocalFacts",
        { environmentId: from.environmentId, subject: { kind: "computer" } },
        {
          ...PLAIN_DISPATCH,
          requiredHostMethodVersion: {
            method: "environment.previewLocalFacts",
            version: { major: 1, minor: 0 },
          },
        },
      )
      .catch((error: unknown) => {
        throw hostRpcToCliError(error);
      });
    if (activeTurns === null) throw unavailable();
    if (confirm && activeTurns > 0) throw stillWorking();
    const activity = { activeTurns };
    const target = {
      ...activity,
      direction: direction.data,
      targetEnvironmentId: to.environmentId,
      targetTeamId: to.owner.kind === "team" ? to.owner.teamId : null,
      sourceSnapshot: snapshot,
      isThisHost: placement.sentFromHostId === hostId,
    };
    const plan = await request(
      session,
      "scoped.host.plan",
      {
        path: "api/v3/hosts/" + encodeURIComponent(hostId) + "/move-plan",
        body: target,
      },
      onePlanMovePlanSchema.extend({ disclosure: moveDisclosureSchema }),
    );
    if (
      plan.direction !== target.direction ||
      plan.targetTeamId !== target.targetTeamId ||
      plan.targetEnvironmentId !== to.environmentId ||
      plan.sharingGeneration !== binding.sharingGeneration ||
      plan.sourceSnapshotHash !== snapshot.snapshotHash
    )
      throw unavailable();
    const { additionalReaderCount, stoppedChatCount } = plan.disclosure;
    if (activeTurns !== stoppedChatCount) throw unavailable();
    // Keep only identifiers and the reviewed hash. A confirmation obtains
    // the settings from the computer again and refuses a changed plan.
    const saved: Confirmation = {
      kind: "host",
      from,
      to,
      hostId,
      binding,
      direction: plan.direction,
      planHash: plan.planHash,
      disclosure: plan.disclosure,
      ...activity,
      acceptanceId: null,
    };
    if (!confirm) {
      const identity = identify(session, to.owner, saved);
      await saveOperation(session, to.owner, identity, saved);
      const sourceName = binding.mode === "local" ? "Local" : source.label;
      const human = [
        (host.displayName ?? hostId) +
          " · " +
          sourceName +
          " → " +
          destination.label +
          ". Files stay on this computer.",
        additionalReaderCount +
          (additionalReaderCount === 1 ? " more person" : " more people") +
          " can use it. " +
          stoppedChatCount +
          (stoppedChatCount === 1 ? " chat stops. " : " chats stop. ") +
          destination.label +
          "’s settings replace " +
          sourceName +
          "’s.",
        ...plan.rows.map(settingLine),
        "Confirm with traycer host move --confirm " + identity.operationId,
      ].join("\n");
      return {
        data: {
          hostId,
          from,
          to,
          operationId: identity.operationId,
          rows: plan.rows,
          ...plan.disclosure,
        },
        human,
        exitCode: 0,
      };
    }
    const { identity } = confirm;
    if (
      canonicalJsonSha256({ actor: identity.actor, body: saved }) !==
      identity.fingerprint
    )
      throw stalePreview();
    if (!session.cloud.onOriginSignIn()) throw denied();
    const acceptance = await recordOnePlanMoveAcceptance(
      session.cloud,
      hostId,
      {
        target,
        plan,
        attemptId: identity.operationId,
        hostVersion,
        profileMode: null,
        commitNow: false,
      },
    ).catch(() => {
      throw uncertain(identity.operationId);
    });
    if (
      acceptance.planHash !== plan.planHash ||
      !session.cloud.onOriginSignIn()
    )
      throw uncertain(identity.operationId);
    const accepted = { ...saved, acceptanceId: acceptance.acceptanceId };
    await saveOperation(session, to.owner, identity, accepted);
    const result = await placement
      .request(
        "environment.move.execute",
        {
          ...activity,
          planId: plan.planId,
          planHash: plan.planHash,
          acceptanceId: acceptance.acceptanceId,
          direction: target.direction,
          targetEnvironmentId: to.environmentId,
          targetTeamId: target.targetTeamId,
          expectedSourceSnapshotHash: plan.sourceSnapshotHash,
          expectedSharingGeneration: plan.sharingGeneration,
          profileMode: null,
          profileSignIns: [],
        },
        {
          ...PLAIN_DISPATCH,
          requiredHostMethodVersion: executionFloor,
          idempotencyKey: identity.operationId,
          failFast: true,
          reauthenticate: "before-request",
        },
      )
      .catch(() => null);
    if (result === null)
      return computerStatus(session, accepted, identity.operationId);
    if (result.outcome === "conflict" && result.reason === "still_working")
      throw stillWorking();
    if (
      result.outcome !== "completed" ||
      result.newEnvironmentId !== to.environmentId
    )
      throw stalePreview();
    return computerStatus(session, accepted, identity.operationId);
  } finally {
    placement.close();
  }
}
