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
  if (source.environmentId === destination.environmentId)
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
) {
  if (
    ![input.from, input.to].every((selector) =>
      session.rows.some((row) => row.environmentId === selector),
    )
  )
    await discover(session);
  const pair = endpoints(session, input.from, input.to);
  return computerMove(session, pair, input.id, null);
}
export async function confirmMove(
  session: EnvironmentSession,
  operationId: string,
) {
  const { identity, continuation } = await readSaved(session, operationId);
  const saved = computerConfirmationSchema.safeParse(continuation);
  if (!saved.success) throw missing();
  if (saved.data.acceptanceId !== null)
    return computerStatus(session, saved.data, operationId);
  const { hostId, from, to } = saved.data;
  const pair = endpoints(session, from.environmentId, to.environmentId);
  if (!isDeepStrictEqual(pair.from, from) || !isDeepStrictEqual(pair.to, to))
    throw stalePreview();
  return computerMove(session, pair, hostId, { identity, saved: saved.data });
}
export async function moveStatus(
  session: EnvironmentSession,
  saved: { identity: { operationId: string }; continuation?: unknown },
) {
  const host = computerConfirmationSchema.safeParse(saved.continuation);
  if (!host.success) throw missing();
  return computerStatus(session, host.data, saved.identity.operationId);
}
