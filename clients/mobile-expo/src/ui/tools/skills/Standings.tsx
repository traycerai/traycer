import { QueryClientProvider, useQueries } from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";
import type {
  AgentSkillChange,
  SkillChangeStanding,
  SkillHome,
} from "@/components/chat/segments/skill-change-standing";
import { useSkillChangeStandings } from "@/components/chat/segments/use-skill-change-standings";
import {
  skillListQueryOptions,
  useSkillStoreViewer,
} from "@/hooks/skill-store/use-skill-store-reads";
import { HostRuntimeContext } from "@/lib/host";
import { queryClient } from "@/lib/query-client";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import type { SkillOpened } from "@/stores/tabs/settings-open-intent-store";
import type { ComputerClient } from "../../../client";
import { usePeek } from "../../settings/machine/cell";
import { fleetOf } from "../../settings/machine/fleet";
import { useNavigator } from "../../shell/navigator";
import { openSkill } from "./open";
import { signInBinding } from "./sign-in";

interface StandingsProps {
  readonly computer: ComputerClient;
  /** In order, and all made in one environment. */
  readonly changes: readonly AgentSkillChange[];
  readonly children: (
    standings: readonly SkillChangeStanding[],
    /** Opens a skill where its changes say, null when nothing is there to open. */
    openerOf: (skill: {
      readonly skillId: string;
      readonly opens: SkillOpened | null;
    }) => (() => void) | null,
  ) => ReactNode;
}

/**
 * Where skill changes made in a chat stand now, for the person looking: still
 * waiting, accepted, declined, renamed since. Draws from the changes alone
 * until the store has answered.
 */
export function SkillStandings(props: StandingsProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <HostRuntimeContext value={signInBinding}>
        <Homed {...props} />
      </HostRuntimeContext>
    </QueryClientProvider>
  );
}

function Homed(props: StandingsProps) {
  const home = useSkillHome(props.computer, props.changes);
  return (
    <Standings {...props} key={home?.environment.environmentId} home={home} />
  );
}

function Standings({
  computer,
  changes,
  children,
  home,
}: StandingsProps & { home: SkillHome | null }) {
  const go = useNavigator();
  const standings = useSkillChangeStandings(changes, home);
  return children(standings, ({ skillId, opens }) =>
    home === null || opens === null
      ? null
      : () =>
          openSkill(go, computer, home.environment.environmentId, {
            skillId,
            opens,
          }),
  );
}

const NONE: readonly SettingsEnvironment[] = [];

/**
 * The person's environment the changes were made in or, for changes another
 * person made in their own Personal, one whose list as last read holds a skill
 * of theirs. Null until known, and when there is neither.
 */
function useSkillHome(
  computer: ComputerClient,
  changes: readonly AgentSkillChange[],
): SkillHome | null {
  const cell = fleetOf(computer).environments;
  const environments = usePeek(cell) ?? NONE;
  const { auth, userId } = useSkillStoreViewer();
  useEffect(() => {
    if (userId !== null) void cell.value().catch(() => undefined);
  }, [cell, userId]);
  const madeIn = environments.find(
    ({ environmentId }) => environmentId === changes[0].environmentId,
  );
  const others = madeIn === undefined ? environments : NONE;
  const lists = useQueries({
    queries: others.map(({ environmentId }) => ({
      ...skillListQueryOptions(auth, userId, environmentId),
      enabled: false,
    })),
  });
  const home =
    madeIn ??
    others.find((_, index) =>
      lists[index]?.data?.skills.some(({ skillId }) =>
        changes.some((change) => change.skillId === skillId),
      ),
    );
  return home === undefined
    ? null
    : {
        madeIn: madeIn !== undefined,
        environment: {
          environmentId: home.environmentId,
          name: home.label,
          personal: home.kind === "personal",
        },
      };
}
