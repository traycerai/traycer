import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { Text, View } from "react-native";
import {
  configurationKeyOf,
  rowInConfiguration,
  sandboxRowName,
  type SandboxPageConfiguration,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  clearRequestedSandboxesConfiguration,
  filterSandboxesList,
  selectSandboxesTab,
  useSandboxesPageStore,
  useSandboxesPageView,
  type SandboxesPageRequest,
} from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useAppearance } from "../../../appearance";
import { Segments } from "../../controls";
import { useSettings, useWantedAnchor } from "../../frame";
import { useCell } from "../cell";
import { SandboxDefaults } from "./defaults";
import { SandboxPage } from "./detail";
import { SandboxList } from "./list";
import {
  environmentOf,
  useConfigurations,
  usePageConfiguration,
  useSandboxService,
  useUnstartedAutomations,
  type Configurations,
} from "./model";
import { SandboxSetup } from "./setup";
import { setupStoreOf, useUnsaved } from "./setup/store";

export { SandboxHostGroups } from "./detail";
export { RemoveOfflineSheet, removeOfflineTitle } from "./sheets";

const TABS = ["list", "setup", "defaults"] as const;
type Tab = (typeof TABS)[number];
const PERSONAL: SandboxPageConfiguration = { kind: "personal" };

/** What a notice opened one environment's setup at, until the person moves on. */
interface Landing {
  readonly key: string;
  readonly anchor: string | null;
}

/** The picked environment's sandboxes, their setup, and what new ones start with. */
export function SandboxesPanel() {
  const configurations = useConfigurations();
  const configuration = usePageConfiguration(configurations);
  const keyOf = useViewKey();
  const key = keyOf(configuration);
  const { tab } = useSandboxesPageView(key);
  const wanted = useWantedAnchor();
  const [landing, setLanding] = useState<Landing | null>(null);
  const land = useEffectEvent(() => {
    const asked = TABS.find((name) => wanted === `sandboxes-tab-${name}`);
    if (asked !== undefined) selectSandboxesTab(key, asked);
  });
  useLayoutEffect(() => land(), []);
  useRequested(configurations, setLanding);
  return (
    <Tabs
      // A selection is one environment's own.
      key={key}
      viewKey={key}
      configuration={configuration}
      configurations={configurations}
      tab={tab}
      anchor={landing?.key === key ? landing.anchor : null}
      onTab={(next) => {
        setLanding(null);
        selectSandboxesTab(key, next);
      }}
    />
  );
}

/**
 * Names what the person last had open of one environment's page, which stays
 * until the app restarts. Another account on this phone has its own.
 */
function useViewKey(): (configuration: SandboxPageConfiguration) => string {
  const userId = useSettings().remote?.userId ?? "";
  return (configuration) => `${userId}/${configurationKeyOf(configuration)}`;
}

/** The environment a request is about, or null while it is none they have. */
function requestedConfiguration(
  request: SandboxesPageRequest,
  configurations: Configurations,
): SandboxPageConfiguration | null {
  const { teams, personalEnvironmentId } = configurations;
  const ofEnvironment = (id: string) =>
    id === personalEnvironmentId
      ? PERSONAL
      : (teams.find((team) => team.environmentId === id) ?? null);
  switch (request.kind) {
    case "personal":
      return PERSONAL;
    case "team":
      return teams.find((team) => team.teamId === request.teamId) ?? null;
    case "setup":
      return ofEnvironment(request.environmentId);
    case "sandbox": {
      const { environmentId, createdBy } = request.summary;
      // The list also has older Personal rows that carry no environment id.
      return environmentId === null
        ? createdBy === null
          ? PERSONAL
          : null
        : ofEnvironment(environmentId);
    }
  }
}

/**
 * Follows what a notice or another page opened Settings for, once the
 * environments are read: that environment, on its setup at the build or review
 * named, or on its list with the sandbox named opened from it.
 */
function useRequested(
  configurations: Configurations,
  onLanding: (landing: Landing) => void,
) {
  const keyOf = useViewKey();
  const service = useSandboxService();
  const { environments, push } = useSettings();
  const { select } = environments;
  const read = useCell(service.fleet.environments).data !== null;
  const requested = useSandboxesPageStore(
    (state) => state.requestedConfiguration,
  );
  const open = useEffectEvent((summary: { readonly id: string }) => {
    void service.fleet.sandboxes.value().then(
      (rows) => {
        const row = rows.find(({ id }) => id === summary.id);
        if (row !== undefined)
          push({
            title: sandboxRowName(row, null),
            body: <SandboxPage sandboxId={row.id} />,
          });
      },
      // The list says that it could not be read.
      () => undefined,
    );
  });
  const follow = useEffectEvent((request: SandboxesPageRequest) => {
    const { requestedConfiguration: held, requestedAct } =
      useSandboxesPageStore.getState();
    if (held !== request) return;
    clearRequestedSandboxesConfiguration();
    // The account changed since.
    if (requestedAct !== useSettingsEnvironmentPickStore.getState().acts)
      return;
    const configuration = requestedConfiguration(request, configurations);
    if (configuration === null) return;
    const environment = environmentOf(configurations, configuration);
    if (environment !== null) select(environment.environmentId);
    const key = keyOf(configuration);
    selectSandboxesTab(key, request.kind === "setup" ? "setup" : "list");
    onLanding({
      key,
      anchor: request.kind === "setup" ? request.anchor : null,
    });
    if (request.kind === "sandbox") open(request.summary);
  });
  useEffect(() => {
    if (read && requested !== null) follow(requested);
  }, [read, requested]);
}

function Tabs({
  viewKey,
  configuration,
  configurations,
  tab,
  anchor,
  onTab,
}: {
  viewKey: string;
  configuration: SandboxPageConfiguration;
  configurations: Configurations;
  tab: Tab;
  anchor: string | null;
  onTab: (tab: Tab) => void;
}) {
  const service = useSandboxService();
  const { filter } = useSandboxesPageView(viewKey);
  const environmentId =
    environmentOf(configurations, configuration)?.environmentId ?? null;
  const unsaved = useUnsaved(
    environmentId === null ? null : setupStoreOf(service, environmentId),
  );
  const tabs = (
    <TabBar
      configuration={configuration}
      configurations={configurations}
      unsaved={unsaved}
      tab={tab}
      onChange={onTab}
    />
  );
  switch (tab) {
    case "list":
      return (
        <SandboxList
          tabs={tabs}
          configuration={configuration}
          configurations={configurations}
          state={{
            filter,
            setFilter: (next) => filterSandboxesList(viewKey, next),
          }}
        />
      );
    case "setup":
      return (
        <SandboxSetup
          tabs={tabs}
          environmentId={environmentId}
          anchor={anchor}
        />
      );
    case "defaults":
      return (
        <SandboxDefaults
          tabs={tabs}
          configuration={configuration}
          configurations={configurations}
        />
      );
  }
}

function TabBar({
  configuration,
  configurations,
  unsaved,
  tab,
  onChange,
}: {
  configuration: SandboxPageConfiguration;
  configurations: Configurations;
  unsaved: boolean;
  tab: Tab;
  onChange: (tab: Tab) => void;
}): ReactNode {
  const { colors } = useAppearance();
  const service = useSandboxService();
  const { data } = useCell(service.fleet.sandboxes);
  const rows =
    data?.filter((row) =>
      rowInConfiguration(row, configuration, configurations.teamEnvironmentIds),
    ) ?? [];
  const unstarted = useUnstartedAutomations(configuration, rows);
  const count = data === null ? null : rows.length + (unstarted ? 1 : 0);
  const label = (name: Tab) => {
    switch (name) {
      case "list":
        return count === null ? "Sandboxes" : `Sandboxes ${count}`;
      case "setup":
        return unsaved ? "Setup •" : "Setup";
      case "defaults":
        return "Defaults";
    }
  };
  return (
    <View style={{ gap: 12 }}>
      <Text
        style={{
          color: colors.muted,
          fontSize: 15,
          lineHeight: 20,
          paddingHorizontal: 16,
        }}
      >
        {configuration.kind === "team"
          ? "Cloud machines your team's agents and shells run on."
          : "Cloud machines your agents and shells run on."}
      </Text>
      <Segments
        label="Sandboxes"
        options={TABS}
        value={tab}
        display={label}
        onChange={onChange}
      />
    </View>
  );
}
