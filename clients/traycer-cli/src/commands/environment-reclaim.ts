import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
import {
  type EnvironmentActor,
  environmentVersionSchema,
  referenceSchema,
} from "@traycer/protocol/environment/multi-environment";
import {
  personalClaimOffer,
  claimForPersonal,
  claimPlacement,
} from "@traycer-clients/shared/environment/team-computer-claim";
import { readClaimableHostOwnershipViaHttp } from "@traycer-clients/shared/host-client/host-ownership";
import {
  identify,
  saveOperation,
  uncertain,
} from "../internal/environment-operations";
import {
  denied,
  missing,
  resolveEnvironment,
  stalePreview,
  unavailable,
  version,
  type EnvironmentSession,
} from "../internal/environment-directory";

export const reclaimSchema = z.strictObject({
  kind: z.literal("reclaim"),
  hostId: referenceSchema,
  from: referenceSchema,
  teamId: referenceSchema,
  personalAt: z.number().int().nonnegative(),
  to: environmentVersionSchema,
});
type Reclaim = z.infer<typeof reclaimSchema>;

function destination(session: EnvironmentSession, selector: string) {
  const row = resolveEnvironment(session, selector);
  if (
    session.actingAs !== null ||
    row.owner.kind !== "personal" ||
    row.owner.userId !== session.personId ||
    !row.entry?.isDefault ||
    !row.capabilities.includes("moveComputerIn")
  )
    throw denied();
  return { label: row.label, to: version(row.entry) };
}

async function ownership(session: EnvironmentSession, hostId: string) {
  const { cloud } = session;
  const token = cloud.bearer.getBearerToken();
  if (!token || !cloud.onOriginSignIn()) throw denied();
  const answer = await readClaimableHostOwnershipViaHttp(
    cloud.authnBaseUrl,
    token,
    hostId,
  );
  if (!cloud.onOriginSignIn() || answer.kind === "unauthorized") throw denied();
  if (answer.kind === "network-error") throw unavailable();
  if (
    answer.kind !== "ok" ||
    answer.host.hostId !== hostId ||
    answer.host.kind === "sandbox"
  )
    throw missing();
  return answer.host;
}

// A giver may no longer have access to the team directory or a connection
// to the host. The offer binds this release to a single team tenure.
async function offer(
  session: EnvironmentSession,
  hostId: string,
  from: string,
) {
  const host = await ownership(session, hostId);
  if (host.owner.kind !== "team" || host.environmentId !== from)
    throw missing();
  const personalAt = await personalClaimOffer(
    session.cloud,
    hostId,
    from,
  ).catch(() => {
    throw unavailable();
  });
  if (!session.cloud.onOriginSignIn() || personalAt === null) throw denied();
  if (host.sharingGeneration !== personalAt) throw stalePreview();
  return { teamId: host.owner.id, teamName: host.owner.name, personalAt };
}

export async function previewReclaim(
  session: EnvironmentSession,
  input: { id: string; from: string; to: string },
) {
  const { label, to } = destination(session, input.to);
  const { id: hostId, from } = input;
  const { teamId, teamName, personalAt } = await offer(session, hostId, from);
  const row = session.rows.find((item) => item.environmentId === from);
  if (row && (row.owner.kind !== "team" || row.owner.teamId !== teamId))
    throw stalePreview();
  const source = row?.label ?? teamName + " / " + from;
  const saved: Reclaim = {
    kind: "reclaim",
    hostId,
    from,
    teamId,
    personalAt,
    to,
  };
  const identity = identify(session, to.owner, saved);
  await saveOperation(session, to.owner, identity, saved);
  return {
    data: { hostId, from, to, operationId: identity.operationId },
    human: [
      hostId +
        " · " +
        source +
        " → " +
        label +
        ". Files stay on this computer.",
      "This computer will become yours. The team will lose access to it.",
      "Confirm with traycer host move --confirm " + identity.operationId,
    ].join("\n"),
    exitCode: 0,
  };
}

export async function reclaimStatus(
  session: EnvironmentSession,
  saved: Reclaim,
  operationId: string,
) {
  const { to } = destination(session, saved.to.environmentId);
  if (to.generation !== saved.to.generation) throw stalePreview();
  const { hostId, from, personalAt } = saved;
  const placement = await claimPlacement(session.cloud, hostId, null).catch(
    () => {
      throw uncertain(operationId);
    },
  );
  if (!session.cloud.onOriginSignIn()) throw denied();
  let status = "closed";
  if (placement === null) {
    const host = await ownership(session, hostId);
    if (host.environmentId === from && host.sharingGeneration === personalAt)
      status = "waiting";
  } else if (
    placement.state === "wanted" &&
    placement.generation === personalAt + 1
  )
    status = "waiting";
  else if (
    placement.state === "personal" &&
    placement.generation === personalAt + 2
  ) {
    const host = await ownership(session, hostId);
    if (
      host.owner.kind === "user" &&
      host.owner.id === session.personId &&
      host.environmentId === to.environmentId &&
      host.sharingGeneration === placement.generation
    )
      status = "committed";
  }
  return {
    data: { operationId, hostId, from, to: saved.to, status },
    human: operationId + "   " + status,
    exitCode: 0,
  };
}

export async function confirmReclaim(
  session: EnvironmentSession,
  saved: Reclaim,
  identity: {
    operationId: string;
    fingerprint: string;
    actor: EnvironmentActor;
  },
) {
  const { operationId, actor, fingerprint } = identity;
  const { to } = destination(session, saved.to.environmentId);
  if (
    !isDeepStrictEqual(saved.to, to) ||
    canonicalJsonSha256({ actor, body: saved }) !== fingerprint
  )
    throw stalePreview();
  const { hostId, from, personalAt } = saved;
  const current = await offer(session, hostId, from);
  if (current.teamId !== saved.teamId || current.personalAt !== personalAt)
    throw stalePreview();
  const result = await claimForPersonal(
    session.cloud,
    hostId,
    from,
    personalAt,
  ).catch(() => {
    throw uncertain(operationId);
  });
  if (result.kind === "unauthorized") throw denied();
  if (result.kind === "not-found") throw missing();
  if (result.kind !== "ok" || !session.cloud.onOriginSignIn())
    throw uncertain(operationId);
  return reclaimStatus(session, saved, operationId);
}
