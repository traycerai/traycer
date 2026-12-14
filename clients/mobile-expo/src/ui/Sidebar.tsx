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
import { groupByDay, mergeRows } from "./navigation";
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

  const [recent, setRecent] = useState<readonly Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [failedList, setFailedList] = useState(false);
  const [refresh, retry] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [choice, setChoice] = useState<"account" | "scope" | "more" | null>(
    null,
  );
  const [scope, setScope] = useState(computer.remote ? "All" : "Sample");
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
  const environment = computer.remote ? "Personal" : "Sample";
  useEffect(() => {
    let active = true;
    const remote = computer.remote;
    async function load() {
      setLoading(true);
      setFailedList(false);
      try {
        const rows = remote
          ? (
              await listHistory(remote, {
                filters:
                  scope === "All"
                    ? null
                    : {
                        chatHostIds: [remote.hostId],
                        chatHostMatchMode: "any",
                      },
              })
            ).tasks
          : await computer.tasks();
        if (active) {
          setRecent(rows);
          setNow(Date.now());
        }
      } catch {
        if (active) setFailedList(true);
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [computer, scope, refresh]);
  const openIds = new Set(tabs.map((row) => row.id));
  const open = mergeRows(
    tabs,
    recent.filter((row) => openIds.has(row.id)),
  );
  const groups = [
    { title: "Factories", data: open.filter((row) => row.kind === "factory") },
    { title: "Open tasks", data: open.filter((row) => row.kind !== "factory") },
    ...groupByDay(
      recent.filter((row) => !openIds.has(row.id)),
      now,
    ),
  ].filter((group) => group.data.length);
  const menus = {
    scope: {
      title: "Show tasks from",
      options: ["All", environment].map((value) => ({
        title: value === "All" ? "All computers" : computer.name,
        icon: scope === value ? ("check" as const) : ("monitor" as const),
        action: () => {
          if (scope !== value) {
            setRecent([]);
            setScope(value);
          }
        },
      })),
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
    more: {
      title: "Tasks",
      options: [
        {
          title: "New factory",
          icon: "box" as const,
          action: () => create("factory"),
        },
        {
          title: "Switch computer",
          icon: "monitor" as const,
          action: props.switchHost,
        },
        {
          title: "Settings",
          icon: "settings" as const,
          action: props.settings,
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
          accessibilityLabel={
            "Filter tasks, " +
            (scope === "All" ? "All computers" : computer.name)
          }
          onPress={() => present("scope")}
          style={styles.filter}
        >
          <Text
            numberOfLines={1}
            style={[styles.title, { color: colors.text }]}
          >
            {scope === "All" || !computer.remote ? "Tasks" : computer.name}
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
          accessibilityLabel="More"
          onPress={() => present("more")}
        >
          <Glyph
            name="ellipsis"
            fallback="more-horizontal"
            size={19}
            color={colors.text}
          />
          <Text style={[styles.text, { color: colors.text }]}>More</Text>
        </Pressable>
        {groups.map((group) => (
          <View key={group.title} style={{ marginTop: 14 }}>
            <Text
              accessibilityRole="header"
              style={[styles.heading, { color: colors.muted }]}
            >
              {group.title}
            </Text>
            {group.data.map((task) => {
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
        {loading && !recent.length && <Loading label="Loading recent tasks…" />}
        {failedList && (
          <Action
            label="Retry recent tasks"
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
