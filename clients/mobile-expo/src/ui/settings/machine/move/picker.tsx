import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useEffect, useMemo, useState } from "react";
import { buildCloudDetailMetaLine } from "@/components/settings/environments/environments-page-model";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import { Group, Note, Row } from "../../controls";
import { usePageSearch, type Routes } from "../../frame";
import { useCell } from "../cell";
import { useFleet, usePersonal, useScopeHosts } from "../inventory";
import { Failed, Loading, SIDE_SYMBOLS, Step } from "./parts";
import type { ComputerSide, MoveDestination } from "./reference/routes";

const SEARCH_THRESHOLD = 8;
const EDITING_ROLES: ReadonlySet<string | null> = new Set([
  "owner",
  "admin",
  "editor",
]);

interface Option {
  readonly id: string;
  readonly destination: MoveDestination;
  readonly title: string;
  readonly detail: string;
}

function hostsCount(count: number): string {
  if (count === 0) return "No hosts yet";
  return count === 1 ? "1 host" : `${String(count)} hosts`;
}

function teamOption(team: SettingsEnvironment): Option {
  const { environmentId, label, effectiveRole, hostCount } = team;
  const { envName, metaLine } = buildCloudDetailMetaLine({
    env: { kind: "team", environmentId },
    team: { environmentId, label, effectiveRole, hostCount },
    hosts: [],
    memberCount: team.memberCount ?? null,
  });
  return {
    id: `team:${team.ownerId}`,
    destination: { kind: "team", teamId: team.ownerId },
    title: envName,
    detail: metaLine,
  };
}

function Search({ onChange }: { onChange: (query: string) => void }) {
  const navigation = useNavigation<NativeStackNavigationProp<Routes>>();
  usePageSearch("Search destinations", onChange);
  useEffect(
    () => () => navigation.setOptions({ headerSearchBarOptions: undefined }),
    [navigation],
  );
  return null;
}

/** Where a computer's settings can move to from the side it is on. */
export function DestinationPicker({
  hostName,
  from,
  currentTeamId,
  onSelect,
  onClose,
}: {
  hostName: string;
  from: ComputerSide;
  currentTeamId: string | null;
  onSelect: (destination: MoveDestination) => void;
  onClose: () => void;
}) {
  const fleet = useFleet();
  const environments = useCell(fleet.environments);
  const personal = usePersonal(useScopeHosts().hosts);
  const [query, setQuery] = useState("");
  const personalDetail =
    personal.state === "ready"
      ? hostsCount(personal.running.length)
      : "Shared settings";
  const options = useMemo(() => {
    const items: Option[] = [];
    if (from !== "local")
      items.push({
        id: "local",
        destination: { kind: "local" },
        title: "Local",
        detail: `${hostName}'s own settings`,
      });
    if (from !== "personal")
      items.push({
        id: "personal",
        destination: { kind: "personal" },
        title: "Personal",
        detail: personalDetail,
      });
    // Without the team it is on, that team cannot be left out.
    if (from === "team" && currentTeamId === null) return items;
    return [
      ...items,
      ...(environments.data ?? [])
        .filter(
          (row) =>
            row.kind === "team" &&
            row.ownerId !== currentTeamId &&
            EDITING_ROLES.has(row.effectiveRole),
        )
        .map(teamOption),
    ];
  }, [from, hostName, personalDetail, currentTeamId, environments.data]);
  const searches = options.length > SEARCH_THRESHOLD;
  const typed = searches ? query.trim().toLowerCase() : "";
  const visible = options.filter(
    ({ title, detail }) =>
      title.toLowerCase().includes(typed) ||
      detail.toLowerCase().includes(typed),
  );
  return (
    <Step
      title={`Move ${hostName} to…`}
      leave={{ label: "Not now", onPress: onClose }}
      locked={false}
      main={null}
      problem={null}
    >
      {searches && <Search onChange={setQuery} />}
      {environments.failed && (
        <Failed
          message="Couldn't load teams."
          action="Retry"
          busy={environments.loading}
          onRetry={() => void environments.refresh()}
        />
      )}
      {visible.length > 0 ? (
        <Group>
          {visible.map((option) => (
            <Row
              key={option.id}
              label={option.title}
              detail={option.detail}
              symbol={SIDE_SYMBOLS[option.destination.kind]}
              onPress={() => onSelect(option.destination)}
            />
          ))}
        </Group>
      ) : (
        <Note>No matching destinations.</Note>
      )}
      {environments.data === null && !environments.failed && (
        <Loading label="Loading teams" />
      )}
    </Step>
  );
}
