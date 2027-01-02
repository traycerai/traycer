import {
  DirectoryActions,
  DirectoryDetail,
  type DirectoryAction,
} from "./directory-actions";
import { OutsidePeople } from "./directory-people";
import { CreateEnvironmentButton } from "./create-environment-button";
import type { HostOwnership } from "@traycer-clients/shared/host-client/host-ownership";
import { use, useState, type ReactNode } from "react";
import { queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import { environmentCountsListSchema } from "@traycer/protocol/environment/operation-codecs";
import type { EnvironmentCounts } from "@traycer/protocol/environment/environment-operations";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { useHostOwnership } from "@/hooks/auth/use-host-ownership";
import { listedPlacements } from "@/hooks/environment/computer-placement";
import { environmentLabel } from "@/components/environments/environment-view";
import {
  negotiated,
  scopedIdentity,
  scopedAuthn,
  countsKey,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import {
  openCloud,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { configurationForHome } from "./configuration-for-home";
import type { ConfigurationPick } from "@/lib/settings-environment-pages";
import {
  SettingsDirectoryContext,
  type SettingsDirectory,
} from "./settings-picker-context";
import { EnvironmentDirectory } from "./environment-directory";
import type { SettingsPickerProps } from "./environment-picker";

type Group = SettingsPickerProps["groups"][number];

function description(
  personal: boolean,
  everyone: boolean,
  counts: EnvironmentCounts | undefined,
  localLabel: string | null,
) {
  const words: string[] = [];
  if (personal) words.push("Only you");
  else {
    if (everyone) words.push("Everyone");
    if (counts)
      words.push(
        counts.peopleCount === 1 ? "1 person" : counts.peopleCount + " people",
      );
  }
  const n = counts?.computerCount;
  if (localLabel) words.push(localLabel);
  else if (n === 0) words.push("No computers");
  else if (n) words.push(n === 1 ? "1 computer" : n + " computers");
  return words.join(" · ");
}

async function readCounts({
  cloud,
  identity,
  group,
}: {
  cloud: EnvironmentCloud;
  identity: DirectoryIdentity;
  group: Group;
}) {
  const counts = new Map<string, EnvironmentCounts>();
  const query = group.personal ? "" : "?teamId=" + encodeURIComponent(group.id);
  const rows = await scopedAuthn(cloud, identity, {
    method: "scoped.environment.counts",
    path: "api/v3/environments/counts" + query,
    schema: environmentCountsListSchema,
  }).catch(() => []);
  for (const row of rows)
    if (
      row.directoryRevision === group.directoryRevision &&
      group.choices.some((item) => item.id === row.environmentId)
    )
      counts.set(row.environmentId, row);
  return counts;
}

function useDirectoryFacts(
  identity: DirectoryIdentity,
  picker: SettingsDirectory,
) {
  const source = useEnvironmentCloud();
  const scope = [
    ...countsKey(identity.userId),
    identity.actingEnvironmentId,
    currentViewerGeneration(),
  ];
  const enabled =
    source !== null && negotiated(identity, "scoped.environment.counts");
  const countQueries = useQueries({
    queries: picker.groups.map((group) => {
      const queryFn = () =>
        readCounts({ cloud: openCloud(source), identity, group });
      return queryOptions({
        queryKey: [
          ...scope,
          group.personal,
          group.id,
          group.directoryRevision,
          group.choices.map((row) => row.id),
        ],
        queryFn,
        enabled,
        gcTime: 0,
        retry: false,
      });
    }),
  });
  const counts = new Map<string, EnvironmentCounts>();
  if (enabled)
    for (const result of countQueries)
      if (result.data && !result.isError)
        for (const [key, value] of result.data) counts.set(key, value);
  return counts;
}

interface LocalComputer {
  readonly hostId: string;
  readonly localLabel: string;
}

function computerHome(host: HostOwnership | null, picker: SettingsDirectory) {
  if (!host) return undefined;
  const { owner } = host;
  const group = picker.groups.find(
    (item) => item.id === owner.id && item.personal === (owner.kind === "user"),
  );
  // An unbound computer stays in its owner's original Default until Move commits.
  return group?.choices.find((home) =>
    host.environmentId ? home.id === host.environmentId : home.isDefault,
  );
}

function useThisComputer(
  computer: LocalComputer | null,
  identity: DirectoryIdentity,
  picker: SettingsDirectory,
) {
  const cloud = useEnvironmentCloud();
  const ownership = useHostOwnership(computer?.hostId ?? null, !!computer);
  const host = ownership.isSuccess ? ownership.data : null;
  const candidate = computerHome(host, picker);
  const enabled =
    !!computer &&
    !!cloud &&
    !!candidate &&
    candidate.capabilities.includes("useComputer") &&
    negotiated(identity, "scoped.host.directory");
  const queryFn = async () => {
    if (!candidate || !computer || !host) return null;
    const rows = await listedPlacements(
      openCloud(cloud),
      identity,
      candidate.id,
    );
    const matches = rows.filter(
      (row) =>
        row.kind === "personal" &&
        row.hostId === computer.hostId &&
        row.boundEnvironmentId === host.environmentId &&
        (host.sharingGeneration === null ||
          row.sharingGeneration === host.sharingGeneration),
    );
    return matches.length === 1 ? candidate.id : null;
  };
  const result = useQuery(
    queryOptions({
      queryKey: [
        "this-computer-home",
        identity.userId,
        identity.actingEnvironmentId,
        currentViewerGeneration(),
        identity.directory.owners,
        computer?.hostId,
        host?.sharingGeneration,
        host?.environmentId,
        candidate?.id,
        candidate?.generation,
      ],
      queryFn,
      gcTime: 0,
      retry: false,
      enabled,
    }),
  );
  if (!enabled || !result.data || result.isError) return null;
  return {
    id: result.data,
    label: computer.localLabel,
    location: computer.localLabel + " is in " + environmentLabel(candidate),
  };
}

interface DirectoryControls {
  readonly query: string;
  readonly preview: (pick: ConfigurationPick) => void;
  readonly localRow: ReactNode;
  readonly remainingLocal: (placed: boolean) => ReactNode;
}
function NamedDirectory({
  controls,
  identity,
  picker,
  computer,
}: {
  controls: DirectoryControls;
  identity: DirectoryIdentity;
  picker: SettingsDirectory;
  computer: LocalComputer | null;
}) {
  const counts = useDirectoryFacts(identity, picker);
  const here = useThisComputer(computer, identity, picker);
  const [active, setActive] = useState<DirectoryAction | null>(null);
  const groups = picker.groups
    .map((group) => {
      const matches = (name: string) =>
        (group.name + " / " + name).toLowerCase().includes(controls.query);
      const outside = group.outside?.filter((row) => matches(row.name)) ?? [];
      return {
        outside: outside.length ? (
          <OutsidePeople identity={identity} teamId={group.id} rows={outside} />
        ) : null,
        ownerId: group.id,
        createAction: (
          <CreateEnvironmentButton identity={identity} group={group} />
        ),
        name: group.name,
        personal: group.personal,
        rows: group.choices
          .filter((home) => matches(home.name))
          .map((home) => ({
            id: home.id,
            name: home.name,
            actions: (
              <DirectoryActions
                identity={identity}
                picker={picker}
                home={home}
                onAction={(kind) =>
                  setActive((current) =>
                    current?.kind === kind && current.id === home.id
                      ? null
                      : { id: home.id, kind },
                  )
                }
              />
            ),
            detail: active?.id === home.id && (
              <DirectoryDetail
                kind={active.kind}
                identity={identity}
                picker={picker}
                home={home}
                close={() =>
                  setActive((current) => (current === active ? null : current))
                }
              />
            ),
            isDefault: home.isDefault,
            description: description(
              group.personal,
              home.everyone,
              counts.get(home.id),
              here?.id === home.id ? here.label : null,
            ),
          })),
      };
    })
    .filter((group) => group.rows.length || group.outside);
  return (
    <>
      <EnvironmentDirectory
        computerRow={
          here
            ? {
                id: here.id,
                content: controls.query ? null : controls.localRow,
              }
            : null
        }
        location={here?.location ?? null}
        groups={groups}
        selectedId={picker.selected?.id ?? null}
        onSelect={(id) => {
          const home = picker.groups
            .flatMap((group) => group.choices)
            .find((entry) => entry.id === id);
          if (home) controls.preview(configurationForHome(home));
        }}
      />
      {controls.remainingLocal(!!here && !controls.query)}
    </>
  );
}

export function LiveEnvironmentDirectory({
  computer,
  controls,
}: {
  controls: DirectoryControls;
  computer: LocalComputer | null;
}) {
  const metadata = useAuthStore((state) => state.contextMetadata);
  const picker = use(SettingsDirectoryContext);
  const identity = scopedIdentity(metadata);
  if (!picker || !identity) return null;
  return (
    <NamedDirectory
      key={identity.userId}
      controls={controls}
      picker={picker}
      identity={identity}
      computer={computer}
    />
  );
}
