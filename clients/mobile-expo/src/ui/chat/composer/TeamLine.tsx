import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { Alert, Pressable, StyleSheet } from "react-native";
import {
  teamEpicContinueCaution,
  teamEpicContinueLabel,
  teamEpicPersonalNotice,
  teamEpicSettingsLine,
} from "@/components/chat/composer/team-epic-personal-line-model";
import { hostOptionTeamOwner } from "@/components/settings/host-scope/host-option-model";
import { queryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  teamContinueCautionSeen,
  useTeamContinueCautionSeenStore,
} from "@/stores/chats/team-continue-caution-seen-store";
import type { ComputerClient } from "../../../client";
import { tasksById } from "../../../live/directory/tasks-by-id";
import { useReadable } from "../../../live/directory/use-readable";
import { AppText, haptic } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { useHostList } from "../../task/live";
import type { Source } from "../../task/place/ChangeComputer";
import { ForkChat } from "../../task/place/ForkChat";
import { Surface } from "../Chrome";
import type { Remote } from "../../../live/directory/rpc";
import { ask } from "./ask";

const STATUS_FOR_MS = 60_000;

interface Offer {
  readonly source: Source;
  readonly teamId: string;
  readonly slug: string;
  readonly viewerId: string;
  readonly teamHostIds: readonly string[];
  /** Null where the team has no computer to continue on. */
  readonly firstHostId: string | null;
}

/**
 * In a team's task, for a chat on a computer no team owns: whose settings it
 * runs on, and a way to continue on one of the team's computers.
 */
export function TeamLine({
  source,
  owner,
}: {
  source: Source;
  /** The connection the chat runs over. */
  owner: ComputerClient;
}) {
  const { computer, task, hostId } = source;
  const { hosts, viewerId } = useHostList(computer);
  const teams = useAuthStore((state) => state.shareableTeams);
  const lookup = useReadable(
    useMemo(() => tasksById(computer, [task.id]), [computer, task.id]),
  ).get(task.id);
  const host = hosts.find((option) => option.hostId === hostId);
  if (lookup?.state !== "found" || host === undefined) return null;
  const { accessType, permissionRole, organizationId } = lookup.row;
  const notice = teamEpicPersonalNotice({
    epicTeamId:
      accessType === "organization" && permissionRole === "owner"
        ? organizationId || null
        : null,
    tabHostTeamId: hostOptionTeamOwner(host)?.teamId ?? null,
    teams,
  });
  if (notice === null) return null;
  const teamHosts = hosts.filter(
    (option) => hostOptionTeamOwner(option)?.teamId === notice.teamId,
  );
  const offer: Offer = {
    source,
    teamId: notice.teamId,
    slug: notice.slug,
    viewerId: viewerId ?? "",
    teamHostIds: teamHosts.map((option) => option.hostId),
    firstHostId:
      (teamHosts.find((option) => option.connectable) ?? teamHosts[0])
        ?.hostId ?? null,
  };
  // Only the chat's own computer can say whose settings it runs on.
  return owner.remote?.hostId === hostId ? (
    <Answered offer={offer} remote={owner.remote} />
  ) : (
    <Line offer={offer} says={null} />
  );
}

function Answered({ offer, remote }: { offer: Offer; remote: Remote }) {
  const { data } = useQuery(
    {
      ...ask(remote, "environment.status", {}, STATUS_FOR_MS),
      enabled: remote.unaryVersion("environment.status") !== null,
    },
    queryClient,
  );
  return (
    <Line
      offer={offer}
      says={data === undefined ? null : teamEpicSettingsLine(data)}
    />
  );
}

function Line({ offer, says }: { offer: Offer; says: string | null }) {
  const { source, teamId, slug, viewerId, teamHostIds, firstHostId } = offer;
  const go = useNavigator();
  const seen = useTeamContinueCautionSeenStore((state) => state.seen);
  if (firstHostId === null && says === null) return null;
  const label = teamEpicContinueLabel(slug);
  const open = (initialHostId: string) => {
    const onlyHostIds = new Set(teamHostIds);
    go.present({
      title: label,
      detents: "full",
      render: () => (
        <ForkChat
          source={source}
          boundary={null}
          initialHostId={initialHostId}
          onlyHostIds={onlyHostIds}
        />
      ),
    });
  };
  const press = (initialHostId: string) => {
    haptic("tap");
    if (teamContinueCautionSeen(seen, viewerId, teamId))
      return open(initialHostId);
    Alert.alert(label, teamEpicContinueCaution(slug, source.kind), [
      { text: "Cancel", style: "cancel" },
      {
        text: "Continue",
        onPress: () => {
          useTeamContinueCautionSeenStore.getState().markSeen(viewerId, teamId);
          open(initialHostId);
        },
      },
    ]);
  };
  return (
    <Surface style={styles.frame}>
      {says !== null && <AppText kind="footnote">{says}</AppText>}
      {firstHostId !== null && (
        <Pressable
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => press(firstHostId)}
        >
          <AppText kind="footnote" weight="600" tone="accent">
            {label}
          </AppText>
        </Pressable>
      )}
    </Surface>
  );
}

const styles = StyleSheet.create({
  frame: {
    borderRadius: 19,
    marginBottom: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 10,
    rowGap: 4,
  },
});
