import {
  NavigationContainer,
  NavigationIndependentTree,
  StackActions,
  createNavigationContainerRef,
  useFocusEffect,
  type RouteProp,
} from "@react-navigation/native";
import {
  createNativeStackNavigator,
  type NativeStackNavigationOptions,
} from "@react-navigation/native-stack";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { BackHandler, SectionList, Text, View } from "react-native";
import { settingsSearchResultKey } from "@/lib/settings-search/settings-search";
import { SETTINGS_SECTIONS } from "@/lib/settings-sections";
import type { ComputerClient } from "../../client";
import { useAppearance } from "../appearance";
import { runnerHost } from "../auth/session";
import { barOver, SheetBody } from "../shell/stack";
import { SkillsWaitingCount } from "../tools/skills/news";
import { accountPanels } from "./account/panels";
import { agentPanels } from "./agents/panels";
import { ReferenceRuntime } from "./agents/runtime";
import { appPanels } from "./app/panels";
import {
  GettingStarted,
  GuideProgress,
  guideComplete,
  useGuide,
  type Guide,
} from "./app/guide";
import {
  Card,
  Group,
  Note,
  Page,
  Pending,
  Row,
  ScopeContext,
  useGrouped,
  useListProps,
} from "./controls";
import { useEnvironments } from "./environments";
import {
  AnchorContext,
  SettingsFrameProvider,
  barOptions,
  usePageSearch,
  useSettings,
  type Routes,
  type SettingsFrame,
  type SettingsPanels,
  type SettingsSheet,
  type SettingsSubpage,
} from "./frame";
import { machinePanels } from "./machine/panels";
import { useHostChoice } from "./machine/worktrees/hosts";
import {
  findSettings,
  sectionGroups,
  sectionId,
  sectionLabel,
  symbols,
  type Section,
  type SettingsSectionId,
} from "./sections";

const panels: SettingsPanels = {
  ...appPanels,
  ...accountPanels,
  ...agentPanels,
  ...machinePanels,
};

const Stack = createNativeStackNavigator<Routes>();

interface Props {
  initialSection: Section | undefined;
  computer: ComputerClient;
  name: string;
  onSwitch: () => void;
  onSignOut: () => void;
  onStart: () => void;
  onClose: () => void;
}

export function SettingsPage(props: Props) {
  const { remote } = props.computer;
  return (
    <Settings
      key={remote ? `${remote.userId}/${remote.hostId}` : "sample"}
      {...props}
    />
  );
}

function isSheet(page: SettingsSubpage | SettingsSheet): page is SettingsSheet {
  return "detents" in page;
}

/** Pages and sheets are elements, so a route names one by key. */
class Pages {
  private readonly held = new Map<string, SettingsSubpage | SettingsSheet>();
  private count = 0;
  add(page: SettingsSubpage | SettingsSheet): string {
    const key = String(++this.count);
    this.held.set(key, page);
    return key;
  }
  get(key: string) {
    return this.held.get(key) ?? null;
  }
  remove(key: string) {
    this.held.delete(key);
  }
}

function Settings({
  initialSection,
  computer,
  name,
  onSwitch,
  onSignOut,
  onStart,
  onClose,
}: Props) {
  const { remote } = computer;
  const theme = useAppearance();
  const { colors, page } = useGrouped();
  const environments = useEnvironments(computer, name);
  const [navigation] = useState(() => createNavigationContainerRef<Routes>());
  const [pages] = useState(() => new Pages());
  const guide = useGuide(computer, environments);

  const frame = useMemo<SettingsFrame>(
    () => ({
      computer,
      remote,
      account: computer.accountReads ?? null,
      hostName: name,
      environments,
      open: (id, anchor) =>
        navigation.dispatch(
          StackActions.push("section", { id: sectionId(id), anchor }),
        ),
      push: (subpage) =>
        navigation.dispatch(
          StackActions.push("page", { key: pages.add(subpage) }),
        ),
      present: (sheet) =>
        navigation.dispatch(
          StackActions.push("sheet", { key: pages.add(sheet) }),
        ),
      back: () => {
        if (navigation.canGoBack()) navigation.goBack();
      },
      close: onClose,
      switchHost: onSwitch,
      signOut: onSignOut,
      startTask: onStart,
    }),
    [
      computer,
      remote,
      name,
      environments,
      navigation,
      pages,
      onClose,
      onSwitch,
      onSignOut,
      onStart,
    ],
  );

  const navigationTheme = useMemo(
    () => ({
      ...theme,
      colors: { ...theme.colors, background: page, card: page },
    }),
    [theme, page],
  );
  const options: NativeStackNavigationOptions = {
    contentStyle: { backgroundColor: page },
    ...barOver(false, page),
    headerShadowVisible: false,
    headerLargeTitleShadowVisible: false,
    headerTintColor: colors.text,
    headerTitleStyle: { color: colors.text },
    headerBackButtonDisplayMode: "minimal",
  };
  const held = useMemo(() => ({ guide, pages }), [guide, pages]);
  return (
    <SettingsFrameProvider value={frame}>
      <ReferenceRuntime />
      <NavigationIndependentTree>
        <NavigationContainer
          ref={navigation}
          theme={navigationTheme}
          initialState={
            initialSection && {
              index: 1,
              routes: [
                { name: "index" },
                {
                  name: "section",
                  params: { id: sectionId(initialSection), anchor: null },
                },
              ],
            }
          }
        >
          <Shared.Provider value={held}>
            <Stack.Navigator screenOptions={options}>
              <Stack.Screen
                name="index"
                component={IndexScreen}
                options={{
                  title: "Settings",
                  ...barOver(true, page),
                  ...barOptions("left", [
                    {
                      label: "Close settings",
                      symbol: "xmark",
                      onPress: onClose,
                      disabled: false,
                      menu: null,
                    },
                  ]),
                }}
              />
              <Stack.Screen
                name="section"
                component={SectionScreen}
                options={({ route }) => ({
                  title: sectionLabel(route.params.id, environments.pick),
                  ...barOver(true, page),
                })}
              />
              <Stack.Screen
                name="page"
                component={Held}
                options={({ route }) => ({
                  title: pages.get(route.params.key)?.title ?? "",
                })}
              />
              <Stack.Screen
                name="sheet"
                component={Held}
                options={({ route }) => {
                  const sheet = pages.get(route.params.key);
                  const detents =
                    sheet !== null && isSheet(sheet) ? sheet.detents : "fit";
                  return {
                    title: sheet?.title ?? "",
                    presentation: "formSheet",
                    sheetGrabberVisible: true,
                    sheetAllowedDetents:
                      detents === "fit" ? "fitToContents" : [...detents],
                    headerShown: detents !== "fit",
                  };
                }}
              />
            </Stack.Navigator>
          </Shared.Provider>
        </NavigationContainer>
      </NavigationIndependentTree>
    </SettingsFrameProvider>
  );
}

/**
 * What every screen shares. A screen is a component of its own, so a new answer
 * redraws only those that read it.
 */
const Shared = createContext<{
  readonly guide: Guide;
  readonly pages: Pages;
} | null>(null);

function useShared() {
  const shared = useContext(Shared);
  if (shared === null) throw new Error("A settings screen needs its stack");
  return shared;
}

function IndexScreen() {
  const { guide } = useShared();
  return (
    <SheetBody large>
      <Index guide={guide} />
    </SheetBody>
  );
}

function SectionScreen({ route }: { route: RouteProp<Routes, "section"> }) {
  const { guide } = useShared();
  const { id, anchor } = route.params;
  return (
    <AnchorContext.Provider value={anchor}>
      <SheetBody large>
        <SectionBody id={id} guide={guide} />
      </SheetBody>
    </AnchorContext.Provider>
  );
}

function Held({
  route,
}: {
  route: RouteProp<Routes, "page"> | RouteProp<Routes, "sheet">;
}) {
  const { pages } = useShared();
  const { key } = route.params;
  const [held] = useState(() => pages.get(key));
  useEffect(() => () => pages.remove(key), [pages, key]);
  const { colors } = useAppearance();
  if (held === null) return null;
  if (!isSheet(held) || held.detents !== "fit")
    return <SheetBody large={false}>{held.body}</SheetBody>;
  // A sheet sized to its content has no navigation bar, so it draws its title.
  return (
    <View style={{ paddingTop: 26, paddingBottom: 28, gap: 18 }}>
      <Text
        accessibilityRole="header"
        style={{
          color: colors.text,
          fontSize: 17,
          fontWeight: "600",
          textAlign: "center",
        }}
      >
        {held.title}
      </Text>
      <View style={{ paddingHorizontal: 16, gap: 20 }}>{held.body}</View>
    </View>
  );
}

/** What an environment's section is for, or null on any other section. */
function useScope(id: SettingsSectionId): string | null {
  const { environments, hostName } = useSettings();
  if (environments.selected === null || !ofEnvironment.has(id)) return null;
  return id === "host"
    ? hostScope(environments, hostName)
    : environments.selected.label;
}

function hostScope(
  { selected, bound }: SettingsFrame["environments"],
  hostName: string,
): string {
  const label = (bound ?? selected)?.label ?? hostName;
  return label === hostName ? label : `${label} › ${hostName}`;
}

/** Worktrees names the computer it shows, which may not be the connected one. */
function WorktreesScope({ children }: { children: ReactNode }) {
  const { environments, hostName } = useSettings();
  const { target } = useHostChoice();
  return (
    <ScopeContext.Provider
      value={hostScope(environments, target?.name ?? hostName)}
    >
      {children}
    </ScopeContext.Provider>
  );
}

const ofEnvironment: ReadonlySet<SettingsSectionId> = new Set(
  SETTINGS_SECTIONS.flatMap(({ id, group }) =>
    group === "personal" && id !== "environments" ? [id] : [],
  ),
);

function SectionBody({ id, guide }: { id: SettingsSectionId; guide: Guide }) {
  const { environments, remote } = useSettings();
  const scope = useScope(id);
  const Panel = panels[id];
  if (
    remote === null &&
    ["permissions", "agents", "fallback", "secrets"].includes(id)
  )
    return (
      <Page>
        <Note>Not available yet.</Note>
      </Page>
    );
  if (id === "getting-started") return <GettingStarted guide={guide} />;
  if (ofEnvironment.has(id) && environments.selected === null)
    return (
      <Page>
        <Pending
          label="environments"
          reading={{
            failed: environments.state === "failed",
            refresh: async () => environments.retry(),
          }}
        />
      </Page>
    );
  const body = Panel === undefined ? <Page>{null}</Page> : <Panel />;
  return id === "worktrees" ? (
    <WorktreesScope>{body}</WorktreesScope>
  ) : (
    <ScopeContext.Provider value={scope}>{body}</ScopeContext.Provider>
  );
}

function Index({ guide }: { guide: Guide }) {
  const { environments, open, close } = useSettings();
  const [query, setQuery] = useState("");
  usePageSearch("Search settings", setQuery);
  useFocusEffect(
    useCallback(() => {
      const back = BackHandler.addEventListener("hardwareBackPress", () => {
        close();
        return true;
      });
      return () => back.remove();
    }, [close]),
  );
  const canReview =
    environments.selected?.kind === "team" &&
    environments.selected.role === "admin";
  const groups = useMemo(
    () => sectionGroups(environments.pick, canReview, guideComplete(guide)),
    [environments.pick, canReview, guide],
  );
  if (query.trim())
    return <Results query={query} canReview={canReview} open={open} />;
  return (
    <Page>
      {groups.map((group) => (
        <Group
          key={group.id}
          title={group.id === "guide" ? undefined : group.label}
        >
          {group.id === "personal" && <EnvironmentRow />}
          {group.rows.map((row) => (
            <Row
              key={row.id}
              label={row.label}
              symbol={symbols[row.id]}
              onPress={() => open(row.id, null)}
            >
              {row.id === "getting-started" && <GuideProgress guide={guide} />}
              {row.id === "skills" && <SkillsWaitingCount />}
            </Row>
          ))}
        </Group>
      ))}
    </Page>
  );
}

function EnvironmentRow() {
  const { environments, open } = useSettings();
  const { selected, state, retry } = environments;
  if (selected === null)
    return state === "failed" ? (
      <Row
        label="Couldn’t load environments."
        detail="Try again"
        symbol="arrow.clockwise"
        chevron={false}
        onPress={retry}
      />
    ) : (
      <Row label="Loading environments…" symbol="cloud" busy />
    );
  const kinds = { personal: "Cloud", team: "Team", local: "Local" } as const;
  return (
    <Row
      label={selected.label}
      value={
        selected.kind === "team" && selected.role === "viewer"
          ? "Team · View only"
          : kinds[selected.kind]
      }
      symbol={
        selected.kind === "local"
          ? "laptopcomputer"
          : selected.kind === "team"
            ? "person.2.fill"
            : "cloud.fill"
      }
      onPress={() => open("environments", null)}
    />
  );
}

function Results({
  query,
  canReview,
  open,
}: {
  query: string;
  canReview: boolean;
  open: SettingsFrame["open"];
}) {
  const { environments } = useSettings();
  const props = useListProps();
  const results = useMemo(
    () => findSettings(query, runnerHost, environments.pick, canReview),
    [query, environments.pick, canReview],
  );
  return (
    <SectionList
      {...props}
      sections={results.length ? [{ data: results }] : []}
      keyExtractor={(result) => settingsSearchResultKey(result.entry)}
      renderItem={({ item, index }) => (
        <Card first={index === 0} last={index === results.length - 1}>
          <Row
            label={item.entry.label}
            detail={[item.scopeLabel, item.sectionLabel, item.entry.group]
              .filter(Boolean)
              .join(" › ")}
            symbol={symbols[item.entry.section]}
            onPress={() => open(item.entry.section, item.entry.anchor)}
          />
        </Card>
      )}
      ListEmptyComponent={
        <Note>{`Nothing in settings matches “${query.trim()}”.`}</Note>
      }
    />
  );
}
