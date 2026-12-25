import { useEffect, useMemo, useRef, useState } from "react";
import { SectionList, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  buildFocusModel,
  EMPTY_FOCUS_MODEL,
} from "@/lib/home-focus/build-focus-model";
import type {
  FocusDegradedReason,
  FocusModel,
} from "@/lib/home-focus/focus-model";
import { focusTaskTitleOf } from "@/lib/home-focus/focus-row-labels";
import type { ComputerClient } from "../../../client";
import type { Remote } from "../../../live/directory/rpc";
import { useReadable } from "../../../live/directory/use-readable";
import { useAppearance } from "../../appearance";
import {
  AppText,
  Chip,
  EmptyState,
  PrimaryButton,
  Row,
  SkeletonRows,
  Symbol,
  toast,
} from "../../parts";
import { guideComplete, useGuide } from "../../settings/app/guide";
import { useEnvironments } from "../../settings/environments";
import { useBar } from "../../shell/bar";
import { useNavigator } from "../../shell/navigator";
import { useScreenActive } from "../../shell/stack";
import { openBrowser } from "../../tools/browser/open";
import { feedOf } from "../feed";
import { useHosts } from "../hosts";
import { useOpenNotice } from "../useOpenNotice";
import { fleetActivity } from "./fleet";
import { HomeRow, type HomeActions } from "./HomeRow";
import {
  homeLines,
  hostTitle,
  keepLines,
  type HomeLine,
  type HomeLines,
  type HomeSection,
} from "./lines";
import { useHomeModel } from "./model";
import { useStops } from "./stop";

const reasonWords: Readonly<
  Record<FocusDegradedReason, (computer: string) => string>
> = {
  "host-lost": (computer) =>
    `Lost connection to ${computer}. Its tasks aren’t shown.`,
  "cloud-disconnected": (computer) =>
    `${computer} isn’t connected to Traycer, so tasks from your other computers may be missing.`,
  "host-reconnecting": (computer) => `Reconnecting to ${computer}…`,
  "cloud-reconnecting": (computer) =>
    `${computer} is reconnecting to Traycer, so tasks from your other computers may be missing.`,
};
/** The worst first. */
const reasonOrder = Object.keys(reasonWords);

/** Every task with something happening in it, what waits on the person first. */
export function HomePage({ computer }: { computer: ComputerClient }) {
  const { remote } = computer;
  const active = useScreenActive();
  const go = useNavigator();
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const [model, setModel] = useState<FocusModel | null>(null);
  const { hosts } = useHosts(computer);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const { stopping, stopAgents, stopJob } = useStops(computer);
  const openNotice = useOpenNotice();

  const hostNames = useMemo(
    () => new Map(hosts.map((host) => [host.hostId, host.name])),
    [hosts],
  );
  const drawn = useRef<HomeLines>({ sections: [], degradedShown: false });
  const lines = useMemo(
    () =>
      keepLines(
        drawn.current,
        homeLines(model ?? EMPTY_FOCUS_MODEL, {
          activeHostId: remote?.hostId ?? null,
          hostOrder: hosts.map((host) => host.hostId),
          opened,
        }),
      ),
    [model, remote, hosts, opened],
  );
  useEffect(() => {
    drawn.current = lines;
  }, [lines]);
  const { sections, degradedShown } = lines;

  const actions = useMemo<HomeActions>(() => {
    const cannot = () => toast({ message: "This can’t be opened here." });
    return {
      stopAgents,
      stopJob,
      toggle: (key) =>
        setOpened((held) => {
          const next = new Set(held);
          if (!next.delete(key)) next.add(key);
          return next;
        }),
      openTask: (id, title) =>
        go.openTask({ id, title: focusTaskTitleOf(title) }),
      openAgent: (id, title, chatId) =>
        go.openChatId({ id, title: focusTaskTitleOf(title) }, chatId, null),
      openPrompt: ({ activation }) => {
        const { payload, originHostId } = activation;
        if (payload === null) cannot();
        else
          void openNotice(payload, originHostId).then((done) => {
            if (!done) cannot();
            else
              void feedOf(computer)
                .markRead(activation)
                .catch(() => undefined);
          });
      },
      openBrowser: ({ epicId, hostId, sessionId, tabId, title }) =>
        openBrowser(go, title, {
          computer,
          taskId: epicId,
          hostId,
          sessionId,
          tabId,
        }),
    };
  }, [computer, go, openNotice, stopAgents, stopJob]);

  const list = useRef<SectionList<HomeLine, HomeSection>>(null);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    feedOf(computer)
      .refresh()
      .catch(() => toast({ message: "Couldn’t refresh Home.", tone: "error" }))
      .finally(() => setRefreshing(false));
  };
  useBar({ title: "Home", large: true });

  return (
    <View style={styles.fill}>
      {active &&
        (remote ? (
          <Live computer={computer} remote={remote} onModel={setModel} />
        ) : (
          <Sample computer={computer} onModel={setModel} />
        ))}
      <SectionList<HomeLine, HomeSection>
        ref={list}
        sections={sections}
        keyExtractor={(line) => line.key}
        extraData={stopping}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[styles.content, { paddingBottom: bottom + 96 }]}
        stickySectionHeadersEnabled
        initialNumToRender={14}
        windowSize={7}
        refreshing={refreshing}
        onRefresh={refresh}
        ListHeaderComponent={
          <View style={styles.top}>
            {sections.length > 1 && (
              <View style={styles.chips}>
                {sections.map(({ key, title, count }, sectionIndex) => (
                  <Chip
                    key={key}
                    label={`${count} ${title.toLowerCase()}`}
                    onPress={() =>
                      list.current?.scrollToLocation({
                        sectionIndex,
                        itemIndex: 0,
                      })
                    }
                  />
                ))}
              </View>
            )}
            {model !== null && !degradedShown && (
              <Coverage coverage={model.coverage} hostNames={hostNames} />
            )}
            {active && remote !== null && (
              <GettingStarted computer={computer} />
            )}
          </View>
        }
        renderSectionHeader={({ section }) => (
          <View style={[styles.header, { backgroundColor: colors.background }]}>
            <AppText
              kind="footnote"
              tone="muted"
              weight="600"
              accessibilityRole="header"
            >
              {section.title} · {section.count}
            </AppText>
          </View>
        )}
        renderItem={({ item: line }) =>
          line.kind === "host" ? (
            <View style={styles.host}>
              <AppText kind="footnote" weight="600" accessibilityRole="header">
                {hostTitle(line.hostId, hostNames)} · {line.count}
              </AppText>
              {line.degraded && (
                <AppText kind="footnote" tone="muted">
                  Some activity may be missing
                </AppText>
              )}
            </View>
          ) : (
            <HomeRow
              line={line}
              stopping={stopping}
              hostNames={hostNames}
              actions={actions}
            />
          )
        }
        ListEmptyComponent={
          model === null ? (
            <SkeletonRows count={6} />
          ) : (
            <EmptyState
              symbol="checkmark.circle"
              title="Nothing needs you"
              detail="Start a new task or open a recent one."
              action={{
                label: "Start a new task",
                onPress: () => go.newTask(null),
              }}
            >
              <PrimaryButton
                kind="secondary"
                label="Open History"
                onPress={() => go.openHistory()}
              />
            </EmptyState>
          )
        }
      />
    </View>
  );
}

type OnModel = (model: FocusModel) => void;

function Live({
  computer,
  remote,
  onModel,
}: {
  computer: ComputerClient;
  remote: Remote;
  onModel: OnModel;
}) {
  const model = useHomeModel(computer, remote);
  useEffect(() => onModel(model), [model, onModel]);
  return null;
}

/** The sample workspace has notices, and nothing running. */
function Sample({
  computer,
  onModel,
}: {
  computer: ComputerClient;
  onModel: OnModel;
}) {
  const { attention, recent } = useReadable(feedOf(computer));
  useEffect(() => {
    let ended = false;
    void computer.tasks().then((tasks) => {
      if (ended) return;
      const { byEpic, hostIds, health } = fleetActivity(new Map(), {
        connectableHostCount: 1,
        connectableHostsResolved: true,
      });
      onModel(
        buildFocusModel(
          {
            notificationRows: [...attention, ...recent],
            tasks: {
              byEpic,
              taskTitles: new Map(tasks.map(({ id, title }) => [id, title])),
              mountedEpicIds: new Set(),
              agentIdentities: new Map(),
              activityHostIds: hostIds,
              indicatorEpics: {},
              coldEpicHostIds: new Map(),
              activeHostId: null,
              reachableHostIds: new Set(),
            },
            backgroundChats: [],
            browsers: { epics: [], agentIdentities: new Map() },
            activity: {
              ...health,
              connectionStatus: "open",
              stateFrameSeenThisEpoch: true,
            },
            degradedHosts: [],
            feedMode: "cloud",
          },
          EMPTY_FOCUS_MODEL,
        ),
      );
    });
    return () => {
      ended = true;
    };
  }, [computer, attention, recent, onModel]);
  return null;
}

function Coverage({
  coverage: { activity, degradedHosts },
  hostNames,
}: {
  coverage: FocusModel["coverage"];
  hostNames: ReadonlyMap<string, string>;
}) {
  const { colors } = useAppearance();
  if (activity !== "reconnecting" && activity !== "disconnected") return null;
  const lines = [...degradedHosts]
    .sort(
      (a, b) => reasonOrder.indexOf(a.reason) - reasonOrder.indexOf(b.reason),
    )
    .map(({ hostId, reason }) =>
      reasonWords[reason](hostTitle(hostId, hostNames)),
    );
  return (
    <View
      accessibilityLiveRegion="polite"
      style={[styles.notice, { backgroundColor: colors.fill }]}
    >
      <Symbol name="wifi.exclamationmark" size={15} color={colors.notice} />
      <View style={styles.fill}>
        <AppText kind="footnote" weight="600">
          Some activity may be missing
        </AppText>
        <AppText kind="footnote" tone="muted">
          {lines.join("\n") || "Connecting to your computers…"}
        </AppText>
      </View>
    </View>
  );
}

function GettingStarted({ computer }: { computer: ComputerClient }) {
  const go = useNavigator();
  const guide = useGuide(computer, useEnvironments(computer, computer.name));
  const { steps } = guide;
  if (!steps?.length || guideComplete(guide)) return null;
  return (
    <Row
      title="Getting started"
      symbol="checklist"
      value={`${steps.filter(({ done }) => done).length} of ${steps.length}`}
      trailing="chevron"
      onPress={() => go.openSettings("getting-started")}
    />
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { flexGrow: 1 },
  top: { gap: 8, paddingBottom: 4 },
  chips: { flexDirection: "row", gap: 8, paddingHorizontal: 16, paddingTop: 8 },
  header: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6 },
  host: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 4, gap: 2 },
  notice: {
    flexDirection: "row",
    gap: 8,
    marginHorizontal: 16,
    marginTop: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderCurve: "continuous",
  },
});
