import type { Environment } from "../runner/environment";
import { environmentKeySchema } from "@traycer/protocol/environment/directory";
import {
  reclaimSchema,
  previewReclaim,
  confirmReclaim,
  reclaimStatus,
} from "./environment-reclaim";
import { isDeepStrictEqual } from "node:util";
import type { EnvironmentVersion } from "@traycer/protocol/environment/directory";
import {
  denied,
  discover,
  invalid,
  missing,
  resolveEnvironment,
  stalePreview,
  version,
  type EnvironmentRow,
  type EnvironmentSession,
} from "../internal/environment-directory";
import { readSaved } from "../internal/environment-operations";
import {
  computerMove,
  computerConfirmationSchema,
  computerStatus,
} from "./environment-computer-move";
import type { EnvironmentCommand } from "./environment";

export type Endpoints = {
  source: EnvironmentRow;
  destination: EnvironmentRow;
  from: EnvironmentVersion;
  to: EnvironmentVersion;
};

function endpoints(
  session: EnvironmentSession,
  from: string,
  to: string,
): Endpoints {
  const source = resolveEnvironment(session, from);
  const destination = resolveEnvironment(session, to);
  if (session.actingAs !== null || !source.entry || !destination.entry)
    throw denied();
  // Authn knows which person gave the team this computer for its current tenure.
  if (
    !source.capabilities.includes("useComputer") ||
    (source.owner.kind !== "team" &&
      !source.capabilities.includes("moveComputerOut")) ||
    !destination.capabilities.includes("moveComputerIn")
  )
    throw denied();
  if (
    source.environmentId === destination.environmentId &&
    !(source.owner.kind === "personal" && source.entry.isDefault)
  )
    throw invalid("Check the source and destination.");
  return {
    source,
    destination,
    from: version(source.entry),
    to: version(destination.entry),
  };
}
export async function move(
  session: EnvironmentSession,
  input: Extract<EnvironmentCommand, { kind: "move" }>,
  freshInstall: Environment | null,
) {
  if (
    ![input.from, input.to].every(
      (selector) =>
        environmentKeySchema.safeParse(selector).success ||
        session.rows.some((row) => row.environmentId === selector),
    )
  )
    await discover(session);
  const source = environmentKeySchema.safeParse(input.from).success
    ? session.rows.find((row) => row.environmentId === input.from)
    : resolveEnvironment(session, input.from);
  if (!source?.entry || !source.capabilities.includes("useComputer"))
    return previewReclaim(session, {
      ...input,
      from: source?.environmentId ?? input.from,
    });
  const pair = endpoints(session, input.from, input.to);
  return computerMove(
    session,
    pair,
    input.id,
    freshInstall === null ? null : { install: freshInstall, reviewed: null },
  );
}
export async function confirmMove(
  session: EnvironmentSession,
  operationId: string,
) {
  const { identity, continuation } = await readSaved(session, operationId);
  const claim = reclaimSchema.safeParse(continuation);
  if (claim.success) return confirmReclaim(session, claim.data, identity);
  const saved = computerConfirmationSchema.safeParse(continuation);
  if (!saved.success) throw missing();
  if (saved.data.acceptanceId !== null)
    return computerStatus(session, saved.data, operationId);
  const { hostId, from, to } = saved.data;
  const pair = endpoints(session, from.environmentId, to.environmentId);
  if (!isDeepStrictEqual(pair.from, from) || !isDeepStrictEqual(pair.to, to))
    throw stalePreview();
  return computerMove(session, pair, hostId, { identity });
}
export async function moveStatus(
  session: EnvironmentSession,
  saved: { identity: { operationId: string }; continuation?: unknown },
) {
  const claim = reclaimSchema.safeParse(saved.continuation);
  if (claim.success)
    return reclaimStatus(session, claim.data, saved.identity.operationId);
  const host = computerConfirmationSchema.safeParse(saved.continuation);
  if (!host.success) throw missing();
  return computerStatus(session, host.data, saved.identity.operationId);
}
