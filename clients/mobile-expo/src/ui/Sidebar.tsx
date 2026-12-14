import Feather from "@expo/vector-icons/Feather";
import { useEffect, useState } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  RefreshControl,
} from "react-native";
import type { Chat, ComputerClient, Task } from "../client";
import { Action, common, Loading, useAppearance } from "./appearance";
import {
  environmentSwitchLabel,
  groupInputInEnvironment,
  groupTaskList,
  taskListEnvironments,
  tickedEnvironmentIds,
} from "../../../gui-app/src/components/layout/tabs/side-strip/task-list-grouping";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { request } from "./create/creation";
import { readOpenTasks } from "./openTasks";
import { listHistory } from "../live/tasks";
import { Button, Choices, layout } from "./parts";
import {
  Control,
  Glyph,
  Surface,
  selection,
  nativeActions,
} from "./chat/Chrome";
import { Mascot } from "./Mascot";

interface Props {
  computer: ComputerClient;
  tabs: readonly Task[];
  unresolved: readonly string[];
  recover: (tasks: readonly Task[], remaining: readonly string[]) => void;
  excluded: string[];
  exclude: (ids: string[]) => void;
  current: string | null;
  needs: ReadonlyMap<string, number>;
  back: (() => void) | null;
  forward: (() => void) | null;
  history: () => void;
  notifications: () => void;
  settings: () => void;
  switchHost: () => void;
  signOut: () => void;
  create: (kind: "task" | "factory") => void;
  close: (task: Task) => void;
  open: (task: Task, chat: Chat | null) => void;
  showPanels: (task: Task) => void;
}
function Summary({ task, actions }: { task: Task; actions: Props }) {
  const { colors } = useAppearance();
  const [rows, setRows] = useState<readonly Chat[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void actions.computer.chats(task.id).then(
      (value) => {
        if (active) setRows(value);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [task.id, actions.computer]);
  return (
    <View
      style={{
        borderRadius: 12,
        backgroundColor: colors.surface,
        borderColor: colors.border,
        borderWidth: StyleSheet.hairlineWidth,
        padding: 6,
        marginVertical: 5,
      }}
    >
      <View style={[layout.row, { paddingLeft: 7 }]}>
        <Text
          numberOfLines={3}
          style={[layout.sub, { color: colors.muted, flex: 1 }]}
        >
          {task.title}
        </Text>
        <Button
          icon="maximize-2"
          label="In this task"
          onPress={() => actions.showPanels(task)}
        />
        {actions.tabs.some((item) => item.id === task.id) && (
          <Button
            icon="x"
            label="Close task"
            onPress={() => actions.close(task)}
          />
        )}
      </View>
      {failed ? (
        <Text style={{ color: colors.error }}>Couldn’t load bots.</Text>
      ) : !rows ? (
        <Loading label="Loading bots…" />
      ) : (
        rows
          .filter((c) => c.kind === "bot" || !c.kind)
          .map((chat) => (
            <Pressable
              accessibilityRole="button"
              key={chat.id}
              onPress={() => actions.open(task, chat)}
              style={({ pressed }) => [layout.line, pressed && common.pressed]}
            >
              <Mascot chat={chat} />
              <Text
                numberOfLines={1}
                style={[layout.label, { color: colors.text, flex: 1 }]}
              >
                {chat.title}
              </Text>
              <Feather name="plus" color={colors.muted} size={15} />
            </Pressable>
          ))
      )}
      <Action label="In this task" onPress={() => actions.showPanels(task)} />
    </View>
  );
}
export function Sidebar(props: Props) {
  const { colors, dark } = useAppearance();
  const { computer, tabs, current, needs, history, create } = props;

  const [listed, setListed] = useState<readonly Task[]>([]);
  const [directory, setDirectory] = useState<
    readonly EnvironmentDescriptorV11[]
  >([]);
  const [loading, setLoading] = useState(true);
  const [failedList, setFailedList] = useState(false);
  const [refresh, retry] = useState(0);

  const [expanded, setExpanded] = useState<string | null>(null);
  const [choice, setChoice] = useState<"account" | "scope" | null>(null);

  const [name, setName] = useState(
    computer.remote ? "My account" : "Sample workspace",
  );
  useEffect(() => {
    let active = true;
    void computer.accountReads?.user().then(
      ({ user }) => {
        if (active) setName(user.name || user.providerHandle || "My account");
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [computer]);
  const { remote } = computer;
  const { unresolved, recover } = props;
  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setFailedList(false);
      if (!remote) {
        setLoading(false);
        return;
      }
      const [environments, history, repair] = await Promise.allSettled([
        request(remote, "environment.list", {}),
        listHistory(remote, {}),
        unresolved.length ? readOpenTasks(remote, unresolved) : null,
      ]);
      if (!active) return;
      if (environments.status === "fulfilled")
        setDirectory(environments.value.environments);
      if (history.status === "fulfilled") setListed(history.value.tasks);
      if (
        repair.status === "fulfilled" &&
        repair.value &&
        repair.value.unresolved.length < unresolved.length
      ) {
        recover(repair.value.tabs, repair.value.unresolved);
      }
      setFailedList(
        history.status === "rejected" || environments.status === "rejected",
      );
      setLoading(false);
    }
    void load();
    return () => {
      active = false;
    };
  }, [remote, refresh, unresolved, recover]);
  const viewerId = remote?.userId ?? "sample";
  const environments = taskListEnvironments(directory, [
    { hostId: remote?.hostId ?? "sample", label: computer.name },
  ]);
  const ticked = tickedEnvironmentIds(environments, props.excluded);
  const scope = environmentSwitchLabel(environments, ticked);
  const source = new Map(listed.map((t) => [t.id, t]));
  const rows = tabs.map((item) => {
    const task = source.get(item.id) ?? item;
    const placement =
      task.placement ??
      groupInputInEnvironment({
        id: task.id,
        title: task.title,
        kind: task.kind ?? null,
        environment:
          !remote && task.kind === "factory"
            ? environments[environments.length - 1]
            : environments[0],
        viewerId,
      });
    return { ...placement, task };
  });
  const groups = groupTaskList({
    rows,
    environments,
    viewerId,
    tickedIds: ticked,
    openTaskId: current,
  }).sections;
  const menus = {
    scope: {
      title: "Environments",
      options: [
        {
          title: "All environments",
          icon:
            ticked.size === environments.length
              ? ("check" as const)
              : ("layers" as const),
          action: () => props.exclude([]),
        },
        ...environments.map(({ id, label, bucket }) => ({
          title: label,
          icon: ticked.has(id)
            ? ("check" as const)
            : bucket === "local"
              ? ("monitor" as const)
              : ("circle" as const),
          action: () => {
            const next = new Set(ticked);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            props.exclude(
              next.size === 0
                ? []
                : environments.filter((e) => !next.has(e.id)).map((e) => e.id),
            );
          },
        })),
      ],
    },
    account: {
      title: name,
      options: [
        {
          title: "Settings",
          icon: "settings" as const,
          action: props.settings,
        },
        {
          title: "Switch computer",
          icon: "monitor" as const,
          action: props.switchHost,
        },
        {
          title: computer.remote ? "Sign out" : "Exit sample",
          icon: "log-out" as const,
          action: props.signOut,
        },
      ],
    },
  };
  function present(kind: keyof typeof menus) {
    selection();
    const menu = menus[kind];
    if (Platform.OS === "ios" && kind !== "scope")
      nativeActions(menu.title, menu.options, dark);
    else setChoice(kind);
  }
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
  return (
    <View style={common.fill}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={"Environments, " + scope}
          onPress={() => present("scope")}
          style={styles.filter}
        >
          <Text
            numberOfLines={1}
            style={[styles.title, { color: colors.text }]}
          >
            {scope === "All" ? "All environments" : scope}
          </Text>
          <Glyph
            name="chevron.down"
            fallback="chevron-down"
            size={12}
            color={colors.muted}
          />
        </Pressable>
        <Surface style={styles.pair}>
          <Control
            symbol="bell"
            icon="bell"
            label="Notifications"
            badge={needs.size > 0}
            press={props.notifications}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={"Account, " + name}
            style={styles.profile}
            onPress={() => present("account")}
          >
            <View
              style={[
                styles.avatar,
                { backgroundColor: dark ? "#46464a" : "#e5e5ea" },
              ]}
            >
              <Text
                style={{ fontSize: 12, fontWeight: "600", color: colors.text }}
              >
                {initials}
              </Text>
            </View>
          </Pressable>
        </Surface>
      </View>
      <ScrollView
        refreshControl={
          <RefreshControl
            tintColor={colors.muted}
            refreshing={loading && refresh > 0}
            onRefresh={() => retry((v) => v + 1)}
          />
        }
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 84 }}
      >
        <Pressable
          style={styles.shortcut}
          accessibilityRole="button"
          accessibilityLabel="History"
          onPress={history}
        >
          <Glyph
            name="magnifyingglass"
            fallback="search"
            size={19}
            color={colors.text}
          />
          <Text style={[styles.text, { color: colors.text }]}>History</Text>
        </Pressable>
        <Pressable
          style={styles.shortcut}
          accessibilityRole="button"
          accessibilityLabel="New factory"
          onPress={() => create("factory")}
        >
          <Glyph
            name="shippingbox"
            fallback="box"
            size={19}
            color={colors.text}
          />
          <Text style={[styles.text, { color: colors.text }]}>New factory</Text>
        </Pressable>
        {groups.map((group) => (
          <View key={group.key} style={{ marginTop: 18 }}>
            <Text
              accessibilityRole="header"
              style={[styles.heading, { color: colors.muted }]}
            >
              {group.heading}
            </Text>
            {!group.factories.length &&
              !group.tasks.length &&
              !loading &&
              !failedList &&
              !unresolved.length && (
                <Text
                  style={{
                    marginHorizontal: 12,
                    marginTop: 6,
                    fontSize: 14,
                    color: colors.muted,
                  }}
                >
                  No open tasks
                </Text>
              )}
            {[...group.factories, ...group.tasks].map(({ task }) => {
              const count = needs.get(task.id) ?? 0;
              const selected = task.id === current;
              const toggle = () => {
                selection();
                setExpanded(expanded === task.id ? null : task.id);
              };
              return (
                <View key={task.id}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={task.title}
                    accessibilityValue={
                      count ? { text: count + " notifications" } : undefined
                    }
                    accessibilityHint="Hold for task options and bots"
                    accessibilityState={{
                      selected,
                      expanded: expanded === task.id,
                    }}
                    onPress={() => props.open(task, null)}
                    onLongPress={toggle}
                    style={({ pressed }) => [
                      styles.task,
                      (pressed || selected) && {
                        backgroundColor: colors.selected,
                      },
                    ]}
                  >
                    {task.kind === "factory" && (
                      <Glyph
                        name="shippingbox"
                        fallback="box"
                        size={17}
                        color={colors.muted}
                      />
                    )}
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.text,
                        {
                          flex: 1,
                          color: colors.text,
                          fontWeight: selected ? "500" : "400",
                        },
                      ]}
                    >
                      {task.title}
                    </Text>
                    {count > 0 && (
                      <Text
                        style={[
                          styles.count,
                          {
                            color: dark ? "#8fc3ff" : "#005bbb",
                            backgroundColor: dark ? "#18314b" : "#d8eaff",
                          },
                        ]}
                      >
                        {count}
                      </Text>
                    )}
                  </Pressable>
                  {expanded === task.id && (
                    <Summary task={task} actions={props} />
                  )}
                </View>
              );
            })}
          </View>
        ))}
        {loading && !tabs.length && <Loading label="Loading environments…" />}
        {(failedList || (!loading && unresolved.length > 0)) && (
          <Action
            label="Retry loading tasks"
            onPress={() => retry((v) => v + 1)}
          />
        )}
      </ScrollView>
      <View pointerEvents="box-none" style={styles.dock}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="New task"
          onPress={() => {
            selection();
            create("task");
          }}
          style={({ pressed }) => [styles.create, pressed && common.pressed]}
        >
          <Glyph
            name="square.and.pencil"
            fallback="edit"
            size={18}
            color="#fff"
          />
          <Text style={styles.createLabel}>New task</Text>
        </Pressable>
        {(props.back || props.forward) && (
          <Surface style={styles.pair}>
            <Control
              label="Back"
              symbol="chevron.left"
              icon="chevron-left"
              disabled={!props.back}
              press={() => props.back?.()}
            />
            <Control
              label="Forward"
              symbol="chevron.right"
              icon="chevron-right"
              disabled={!props.forward}
              press={() => props.forward?.()}
            />
          </Surface>
        )}
      </View>
      {choice && <Choices close={() => setChoice(null)} {...menus[choice]} />}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 23,
    paddingRight: 14,
    paddingBottom: 10,
    paddingTop: 3,
  },
  filter: {
    flex: 1,
    flexDirection: "row",
    minHeight: 44,
    alignItems: "center",
    gap: 6,
  },
  title: {
    fontSize: 22,
    fontWeight: "600",
    letterSpacing: -0.55,
    flexShrink: 1,
  },
  pair: {
    borderRadius: 24,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 2,
  },
  profile: {
    width: 42,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  avatar: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  shortcut: {
    minHeight: 44,
    flexDirection: "row",
    gap: 13,
    alignItems: "center",
    paddingHorizontal: 12,
  },
  heading: {
    paddingHorizontal: 12,
    marginBottom: 4,
    fontSize: 14,
    fontWeight: "600",
    letterSpacing: -0.15,
  },
  text: { fontSize: 16, letterSpacing: -0.24, lineHeight: 21 },
  task: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    minHeight: 44,
    paddingVertical: 9,
    gap: 8,
    borderRadius: 13,
    borderCurve: "continuous",
  },
  count: {
    fontSize: 12,
    fontWeight: "600",
    minWidth: 20,
    textAlign: "center",
    paddingVertical: 2,
    paddingHorizontal: 6,
    borderRadius: 11,
    overflow: "hidden",
  },
  dock: {
    position: "absolute",
    bottom: 6,
    left: 17,
    right: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  create: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#0869d8",
    borderRadius: 28,
    paddingHorizontal: 18,
    minHeight: 49,
    gap: 8,
    shadowColor: "#0050bd",
    shadowOffset: { width: 0, height: 3 },
    shadowRadius: 8,
    shadowOpacity: 0.2,
    elevation: 4,
  },
  createLabel: {
    fontSize: 16,
    fontWeight: "600",
    letterSpacing: -0.25,
    color: "#fff",
  },
});
