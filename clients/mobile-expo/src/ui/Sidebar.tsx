import Feather from "@expo/vector-icons/Feather";
import { useEffect, useState } from "react";
import {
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
import { age, Button, Choices, layout } from "./parts";
import { Control, Glyph, Surface, selection } from "./chat/Chrome";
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
          numberOfLines={1}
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
  const [choice, setChoice] = useState<"account" | "scope" | "create" | null>(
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
  return (
    <View style={[common.fill, { paddingHorizontal: 14 }]}>
      <View style={[layout.row, { paddingTop: 3, paddingBottom: 10, gap: 10 }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Choose environment"
          onPress={() => setChoice("scope")}
          style={{
            flex: 1,
            paddingLeft: 5,
            justifyContent: "center",
            minHeight: 46,
          }}
        >
          <Text
            accessibilityRole="header"
            style={{
              fontWeight: "700",
              fontSize: 26,
              letterSpacing: -0.7,
              color: colors.text,
            }}
          >
            Tasks
          </Text>
          <View style={[layout.row, { gap: 4 }]}>
            <Text
              style={{ fontSize: 13, color: colors.muted, flexShrink: 1 }}
              numberOfLines={1}
            >
              {scope === "All"
                ? "All computers"
                : computer.remote
                  ? computer.name
                  : scope}
            </Text>
            <Glyph
              name="chevron.down"
              fallback="chevron-down"
              size={10}
              color={colors.muted}
            />
          </View>
        </Pressable>
        <Surface style={styles.pair}>
          <Control
            symbol="bell"
            icon="bell"
            label="Notifications"
            badge={needs.size > 0}
            press={props.notifications}
          />
          <Control
            symbol="plus"
            icon="plus"
            label="New task or factory"
            press={() => setChoice("create")}
          />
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
        contentContainerStyle={{ paddingBottom: 18 }}
      >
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
              const factory = task.kind === "factory";
              const toggle = () => {
                selection();
                setExpanded(expanded === task.id ? null : task.id);
              };
              const tint = selected
                ? dark
                  ? "#77b9ff"
                  : "#0067ce"
                : colors.muted;
              return (
                <View key={task.id}>
                  <View
                    style={[
                      styles.line,
                      {
                        backgroundColor: selected
                          ? dark
                            ? "#17293f"
                            : "#daebff"
                          : "transparent",
                      },
                    ]}
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      onPress={() => props.open(task, null)}
                      onLongPress={toggle}
                      style={({ pressed }) => [
                        styles.task,
                        pressed && common.pressed,
                      ]}
                    >
                      <Glyph
                        name={
                          factory
                            ? "shippingbox"
                            : task.pinned
                              ? "pin.fill"
                              : "bubble.left"
                        }
                        fallback={
                          factory
                            ? "box"
                            : task.pinned
                              ? "bookmark"
                              : "message-circle"
                        }
                        size={18}
                        color={tint}
                      />
                      <Text
                        numberOfLines={2}
                        style={{
                          flex: 1,
                          color: colors.text,
                          fontSize: 16,
                          lineHeight: 21,
                          letterSpacing: -0.25,
                          fontWeight: selected ? "600" : "400",
                        }}
                      >
                        {task.title}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={"Overview for " + task.title}
                      onPress={toggle}
                      style={styles.overview}
                    >
                      {count > 0 ? (
                        <Text
                          style={[
                            styles.count,
                            { backgroundColor: dark ? "#ffd270" : "#ffcd56" },
                          ]}
                        >
                          {count}
                        </Text>
                      ) : expanded === task.id ? (
                        <Glyph
                          name="chevron.up"
                          fallback="chevron-up"
                          size={12}
                          color={tint}
                        />
                      ) : !openIds.has(task.id) ? (
                        <Text
                          style={{
                            fontSize: 12,
                            color: colors.muted,
                            fontVariant: ["tabular-nums"],
                          }}
                        >
                          {age(task.recentAt ?? task.updatedAt)}
                        </Text>
                      ) : (
                        <Glyph
                          name="ellipsis"
                          fallback="more-horizontal"
                          size={15}
                          color={tint}
                        />
                      )}
                    </Pressable>
                    {selected && (
                      <Control
                        symbol="list.bullet"
                        icon="list"
                        label="In this task"
                        press={() => props.showPanels(task)}
                      />
                    )}
                  </View>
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
      <View
        style={[
          layout.row,
          { justifyContent: "space-between", paddingVertical: 10 },
        ]}
      >
        <Surface style={styles.pair} interactive>
          <Pressable
            style={styles.history}
            accessibilityRole="button"
            onPress={history}
          >
            <Glyph
              name="clock.arrow.circlepath"
              fallback="clock"
              size={17}
              color={colors.text}
            />
            <Text
              style={{ fontSize: 15, fontWeight: "500", color: colors.text }}
            >
              History
            </Text>
          </Pressable>
        </Surface>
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
      </View>
      <View
        style={[
          layout.row,
          {
            gap: 10,
            paddingTop: 10,
            paddingBottom: 4,
            borderColor: colors.border,
            borderTopWidth: StyleSheet.hairlineWidth,
          },
        ]}
      >
        <Pressable
          onPress={() => setChoice("account")}
          accessibilityRole="button"
          style={[layout.row, { flex: 1, gap: 10 }]}
        >
          <View
            style={[
              styles.avatar,
              { backgroundColor: dark ? "#303033" : "#dddde3" },
            ]}
          >
            <Text
              style={{ fontSize: 14, fontWeight: "600", color: colors.text }}
            >
              {name
                .split(" ")
                .map((s) => s[0])
                .join("")
                .slice(0, 2)
                .toUpperCase()}
            </Text>
          </View>
          <View style={common.fill}>
            <Text
              numberOfLines={1}
              style={{ color: colors.text, fontSize: 16, fontWeight: "600" }}
            >
              {name}
            </Text>
            <Text
              numberOfLines={1}
              style={{ color: colors.muted, fontSize: 13, marginTop: 2 }}
            >
              {computer.remote ? "Staging" : "On device"} · {computer.name}
            </Text>
          </View>
        </Pressable>
        <Control
          label="Switch computer"
          symbol="desktopcomputer"
          icon="monitor"
          press={props.switchHost}
        />
      </View>
      {choice && (
        <Choices
          close={() => setChoice(null)}
          title={
            choice === "account"
              ? name
              : choice === "scope"
                ? "Environment"
                : "New in " + scope
          }
          options={
            choice === "scope"
              ? ["All", environment].map((title) => ({
                  title: title === "All" ? "All computers" : computer.name,
                  icon: scope === title ? "check" : "layers",
                  action: () => {
                    if (title !== scope) {
                      setRecent([]);
                      setScope(title);
                    }
                  },
                }))
              : choice === "account"
                ? [
                    {
                      title: "Settings",
                      icon: "settings",
                      action: props.settings,
                    },
                    {
                      title: "Switch computer",
                      icon: "monitor",
                      action: props.switchHost,
                    },
                    {
                      title: computer.remote ? "Sign out" : "Exit sample",
                      icon: "log-out",
                      action: props.signOut,
                    },
                  ]
                : [
                    {
                      title: "New task",
                      icon: "plus",
                      action: () => create("task"),
                    },
                    {
                      title: "New factory",
                      icon: "plus",
                      action: () => create("factory"),
                    },
                  ]
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  pair: {
    borderRadius: 24,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 2,
  },
  heading: {
    paddingHorizontal: 9,
    marginBottom: 4,
    fontSize: 14,
    fontWeight: "600",
    letterSpacing: -0.1,
  },
  task: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    flex: 1,
    paddingVertical: 11,
    minHeight: 48,
    paddingLeft: 11,
  },
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: 1,
    marginBottom: 2,
    borderRadius: 16,
    borderCurve: "continuous",
  },
  overview: {
    minHeight: 44,
    minWidth: 38,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  count: {
    minWidth: 22,
    overflow: "hidden",
    paddingHorizontal: 6,
    paddingVertical: 3,
    textAlign: "center",
    color: "#342300",
    fontSize: 12,
    fontWeight: "600",
    borderRadius: 13,
  },
  history: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 12,
  },
  avatar: {
    width: 39,
    height: 39,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
});
