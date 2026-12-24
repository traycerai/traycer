import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import { planesHaveLocal } from "@/components/settings/move/cohort-rows";
import { planesFromStatus } from "@/components/settings/move/status-planes";
import type { ThisComputer } from "@/components/settings/move/this-computer";
import { teamOwnsHost } from "@/components/settings/environment/environment-picker-model";
import { useRegisteredHosts } from "@/hooks/auth/use-registered-hosts-query";
import {
  type EnvironmentRead,
  useEnvironmentStatusRead,
  useEnvironmentStatusReadOnFocus,
} from "@/hooks/environment/use-environment-reads";
import { moveIsPastTheAccept } from "@/lib/environment/move-in-progress";

/**
 * Where this computer's own settings stand against Personal, from its own
 * `environment.status`:
 *
 * - `pending`: the status is still being read.
 * - `unknown`: this computer cannot answer - no local host, a host without
 *   the method or its planes, or a first read that failed. Nothing is claimed
 *   from it; a surface that invites the move leaves the invitation out.
 * - `not_moved`: a plane is still this computer's own, or stopped, and no
 *   move is running: there is something to invite.
 * - `moving`: a move is past the accept and not finished (setup says
 *   `moving_settings`, running or stopped), whatever the planes say and
 *   whichever way it goes.
 * - `moved`: the settings are in Personal.
 * - `team`: this computer runs a team's settings, or the account's host list
 *   names a team as its owner before its status does. It is the team's, so
 *   there is nothing of the person's to move and nothing is invited, whatever
 *   its planes read (a team-owned computer that never moved reports them
 *   local).
 *
 * The planes answer this, NOT `status.consent`. The consent on the wire is
 * the migration marker's, and `Stop sharing from this computer` keeps that
 * marker while first start waits to be asked again
 * (`lib/environment/move-in-progress.ts` has the host references): keyed on
 * the consent, a computer that stopped sharing would read `moved` and the
 * Getting started card would say Complete over a computer sharing nothing.
 *
 * A move that stopped partway is past the accept, so it reads `moved` and
 * this invitation stays quiet: the Overview is already asking that person to
 * Retry, and two surfaces asking differently for the same thing is noise.
 *
 * A move waiting for consent reads `not_moved` whatever its planes say: a
 * failed upload can leave every plane moved while the host waits to be
 * asked, and this invitation is the one surface that asks.
 *
 * A re-read that fails keeps the last answer, which is what the status read
 * does: otherwise one failed read would take an unpressed invitation away.
 */
export type ThisComputersMove =
  | "pending"
  | "unknown"
  | "not_moved"
  | "moving"
  | "moved"
  | "team";

export function useThisComputersMove(
  computer: ThisComputer,
  enabled: boolean,
): ThisComputersMove {
  const status = useEnvironmentStatusRead(
    computer.client,
    computer.hostId,
    enabled,
  );
  return useMoveFromStatus(computer, enabled, status);
}

/**
 * {@link useThisComputersMove} for a reader mounted as long as the window is.
 * A move made in this window re-reads the shared entry itself.
 */
export function useThisComputersMoveUnpolled(
  computer: ThisComputer,
  enabled: boolean,
): ThisComputersMove {
  const status = useEnvironmentStatusReadOnFocus(
    computer.client,
    computer.hostId,
    enabled,
  );
  return useMoveFromStatus(computer, enabled, status);
}

function useMoveFromStatus(
  computer: ThisComputer,
  enabled: boolean,
  status: EnvironmentRead<EnvironmentStatusResponseV14>,
): ThisComputersMove {
  const teamOwned = useTeamOwnedOnAccount(computer.hostId);
  if (!enabled || computer.hostId === null) return "unknown";
  if (teamOwned) return "team";
  if (status.supported === false) return "unknown";
  if (status.data === null) return status.isError ? "unknown" : "pending";
  if (status.data.principal?.kind === "team") return "team";
  const planes = planesFromStatus(status.data);
  if (planes === null) return "unknown";
  if (moveIsPastTheAccept(status.data)) return "moving";
  const setup = status.data.setup;
  if (
    setup !== null &&
    setup.stage === "moving_settings" &&
    setup.state === "awaiting_consent"
  )
    return "not_moved";
  return planesHaveLocal(planes) ? "not_moved" : "moved";
}

/** The account's host list names a team as `hostId`'s owner. */
function useTeamOwnedOnAccount(hostId: string | null): boolean {
  const item =
    useRegisteredHosts().data?.hosts.find((host) => host.hostId === hostId) ??
    null;
  return item !== null && teamOwnsHost({ kind: item.kind, item });
}
