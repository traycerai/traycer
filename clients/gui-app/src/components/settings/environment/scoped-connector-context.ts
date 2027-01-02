import { createContext, use, type ReactNode } from "react";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type {
  ConnectorInventory,
  ConnectorSetupStart,
} from "@traycer/protocol/environment/environment-settings";
import type { GithubListAsker } from "@/stores/settings/github-accounts-store";
import type { ConnectorPress } from "./connector-return-broker";
import type { ItemContext } from "./scoped-items";
import { connectFromSettings } from "./unified-connector-connect";

export interface ConnectorTrip {
  cloud: EnvironmentCloud;
  start: ConnectorSetupStart;
}

export const ScopedInstallation = createContext(false);

export const ConnectorScope = createContext<{
  ctx: ItemContext;
  inventory: ConnectorInventory;
  picker: ReactNode;
  prepare: (
    provider: string,
    origin: EnvironmentCloud | null,
  ) => Promise<ConnectorTrip | null>;
  openCustom: () => Promise<ConnectorTrip | null>;
  clearChoice: () => void;
  finish: (trip: ConnectorTrip) => Promise<void>;
} | null>(null);

// The broker can end at sign-in and pass the account list to a different
// view. Keep the reservation with the list until a link actually commits.
interface GithubSetupAsker extends GithubListAsker {
  readonly setup?: ConnectorTrip;
}

function githubAskers(
  askers: readonly GithubSetupAsker[],
  trip: ConnectorTrip,
  finish: (trip: ConnectorTrip) => Promise<void>,
): GithubSetupAsker[] {
  return [
    ...askers.filter((asker) => !asker.setup),
    Object.assign(() => void finish(trip), { setup: trip }),
  ];
}

export function useGithubAccountSetup() {
  const scope = use(ConnectorScope);
  return async (
    {
      environmentId,
      cloud,
    }: { environmentId: string; cloud: EnvironmentCloud },
    askers: readonly GithubSetupAsker[],
    current: () => boolean,
    connect: (
      origin: EnvironmentCloud,
      waiting: readonly GithubListAsker[],
    ) => Promise<void>,
  ): Promise<boolean> => {
    const prior = askers.find((asker) => asker.setup)?.setup;
    if (!scope) {
      if (prior) return false;
      await connect(cloud, askers);
      return true;
    }
    if (scope.ctx.home.id !== environmentId || !current()) return false;
    const trip = prior ?? (await scope.prepare("github", cloud));
    if (
      !trip ||
      trip.start.environmentId !== environmentId ||
      !trip.cloud.onOriginSignIn() ||
      !current()
    )
      return false;
    await connect(
      trip.cloud,
      prior ? askers : githubAskers(askers, trip, scope.finish),
    );
    return true;
  };
}

/** Preserve the released broker's browser trips, including account picks,
 * approval and sign-in fences. Only the initiating press carries the setup. */
export function useSettingsConnect() {
  const scope = use(ConnectorScope);
  return async (
    press: ConnectorPress & { onPrepared?: (trip: ConnectorTrip) => void },
    prepared: ConnectorTrip | undefined,
  ) => {
    if (!scope) return connectFromSettings(press);
    const { target } = press;
    const provider =
      target.kind === "service" ? target.row.catalogueId : target.kind;
    const trip =
      press.environmentId === scope.ctx.home.id && press.current()
        ? (prepared ?? (await scope.prepare(provider, press.cloud)))
        : null;
    if (
      !trip ||
      !press.current() ||
      !press.lifetime() ||
      !trip.cloud.onOriginSignIn()
    ) {
      press.refused("connector_return_unavailable", null, null);
      return;
    }
    press.onPrepared?.(trip);
    return connectFromSettings({
      ...press,
      target:
        target.kind === "github"
          ? {
              ...target,
              askers: githubAskers(target.askers, trip, scope.finish),
            }
          : target,
      cloud: trip.cloud,
      ended: (end, cancelled) => {
        press.ended?.(end, cancelled);
        if (target.kind !== "github" && end === "connected")
          void scope.finish(trip);
      },
    });
  };
}
