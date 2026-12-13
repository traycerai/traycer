import Feather from "@expo/vector-icons/Feather";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { Chat, ComputerClient, Task } from "../client";
import { Action, common, Loading, useAppearance } from "./appearance";
import { age, Button, Choices, layout } from "./parts";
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
        <Button
          icon="x"
          label="Close task"
          onPress={() => actions.close(task)}
        />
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
  const { colors } = useAppearance();
  const { computer, tabs, current, needs, history, create } = props;
  const [collapse, setCollapse] = useState({ factory: false, task: false });
  const [expanded, setExpanded] = useState<string | null>(null);
  const [choice, setChoice] = useState<"account" | "scope" | "info" | null>(
    null,
  );
  const [scope, setScope] = useState("All");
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
  return (
    <View style={[common.fill, { paddingHorizontal: 10 }]}>
      <View style={[layout.row, { gap: 0 }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Choose environment"
          onPress={() => setChoice("scope")}
          style={[
            layout.row,
            {
              borderWidth: StyleSheet.hairlineWidth,
              borderRadius: 7,
              borderColor: colors.border,
              paddingHorizontal: 8,
              paddingVertical: 7,
              flexShrink: 1,
            },
          ]}
          hitSlop={5}
        >
          <Feather name="layers" color={colors.muted} size={14} />
          <Text style={{ color: colors.text, fontSize: 13 }} numberOfLines={1}>
            {scope}
          </Text>
          <Feather name="chevron-down" size={12} color={colors.muted} />
        </Pressable>
        <Button
          label="Notifications"
          icon="bell"
          badge={needs.size > 0}
          onPress={props.notifications}
        />
        <Button label="History" icon="clock" onPress={history} />
        <View style={common.fill} />
        <Button
          label="Back"
          icon="arrow-left"
          disabled={!props.back}
          onPress={() => props.back?.()}
        />
        <Button
          label="Forward"
          icon="arrow-right"
          disabled={!props.forward}
          onPress={() => props.forward?.()}
        />
      </View>
      <ScrollView contentContainerStyle={{ paddingTop: 6, paddingBottom: 16 }}>
        {(["factory", "task"] as const).map((kind) => {
          const factories = kind === "factory";
          const tasks = tabs.filter((task) => (task.kind ?? "task") === kind);
          const label = factories ? "Factories" : "Tasks";
          return (
            <View key={kind} style={{ marginBottom: 10 }}>
              <View style={layout.row}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: !collapse[kind] }}
                  style={[
                    layout.row,
                    { flex: 1, minHeight: 44, paddingHorizontal: 6 },
                  ]}
                  onPress={() =>
                    setCollapse({ ...collapse, [kind]: !collapse[kind] })
                  }
                >
                  <Text style={[layout.caption, { color: colors.text }]}>
                    {label}
                  </Text>
                  <Text style={{ color: colors.muted, fontSize: 11 }}>
                    {tasks.length}
                  </Text>
                  <Feather
                    name={collapse[kind] ? "chevron-right" : "chevron-down"}
                    color={colors.muted}
                    size={13}
                  />
                </Pressable>
                <Button
                  icon="plus"
                  label={"New " + kind}
                  onPress={() => create(kind)}
                />
              </View>
              {!collapse[kind] &&
                (tasks.length ? (
                  <View>
                    <Text
                      style={[layout.sub, { color: colors.muted, margin: 6 }]}
                    >
                      {environment}
                    </Text>
                    <View
                      style={{
                        marginLeft: 11,
                        borderLeftWidth: StyleSheet.hairlineWidth,
                        borderColor: colors.border,
                        paddingLeft: 6,
                      }}
                    >
                      {tasks.map((task) => {
                        const count = needs.get(task.id) ?? 0;
                        const toggle = () =>
                          setExpanded(expanded === task.id ? null : task.id);
                        return (
                          <View key={task.id}>
                            <View
                              style={[
                                layout.row,
                                {
                                  gap: 0,
                                  borderRadius: 8,
                                  backgroundColor:
                                    task.id === current
                                      ? colors.selected
                                      : "transparent",
                                },
                              ]}
                            >
                              <Pressable
                                accessibilityRole="button"
                                accessibilityState={{
                                  selected: task.id === current,
                                }}
                                onPress={() => props.open(task, null)}
                                onLongPress={toggle}
                                style={({ pressed }) => [
                                  layout.row,
                                  { flex: 1, minHeight: 44, paddingLeft: 8 },
                                  pressed && common.pressed,
                                ]}
                              >
                                {factories && (
                                  <Feather
                                    name="box"
                                    color={colors.muted}
                                    size={15}
                                  />
                                )}
                                <Text
                                  style={[
                                    layout.label,
                                    { color: colors.text, flex: 1 },
                                  ]}
                                  numberOfLines={1}
                                >
                                  {task.title}
                                </Text>
                                {count > 0 ? (
                                  <Text
                                    style={{
                                      color: colors.notice,
                                      fontSize: 11,
                                    }}
                                  >
                                    ● {count} need{count === 1 ? "s" : ""} you
                                  </Text>
                                ) : (
                                  <Text
                                    style={[
                                      layout.sub,
                                      { color: colors.muted },
                                    ]}
                                  >
                                    {age(task.updatedAt)}
                                  </Text>
                                )}
                              </Pressable>
                              <Button
                                label={"Overview for " + task.title}
                                icon={
                                  expanded === task.id ? "chevron-up" : "list"
                                }
                                onPress={toggle}
                              />
                            </View>
                            {expanded === task.id && (
                              <Summary task={task} actions={props} />
                            )}
                          </View>
                        );
                      })}
                    </View>
                  </View>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    onPress={factories ? () => setChoice("info") : history}
                    style={{
                      borderWidth: StyleSheet.hairlineWidth,
                      borderColor: colors.border,
                      borderRadius: 10,
                      marginHorizontal: 6,
                      padding: 12,
                      gap: 9,
                    }}
                  >
                    <Text
                      style={{
                        color: colors.muted,
                        fontSize: 13,
                        lineHeight: 18,
                      }}
                    >
                      <Text style={{ fontWeight: "600", color: colors.text }}>
                        {factories ? "No factories yet." : "No open tasks."}
                      </Text>
                      {factories
                        ? " A factory is a task whose bots keep doing a job on their own."
                        : ""}
                    </Text>
                    <Text style={{ color: colors.text, fontSize: 13 }}>
                      {factories ? "What is a factory?" : "View history"}
                    </Text>
                  </Pressable>
                ))}
            </View>
          );
        })}
      </ScrollView>
      <Pressable
        onPress={() => setChoice("account")}
        accessibilityRole="button"
        style={[layout.line, { paddingHorizontal: 5, minHeight: 56 }]}
      >
        <View
          style={{
            width: 32,
            height: 32,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.selected,
            borderRadius: 16,
          }}
        >
          <Text style={{ color: colors.text, fontSize: 12 }}>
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
            style={[layout.label, { color: colors.text, fontWeight: "500" }]}
          >
            {name}
          </Text>
          <Text style={[layout.sub, { color: colors.muted }]}>
            {environment}
          </Text>
        </View>
        <Feather name="chevrons-down" color={colors.muted} size={15} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={props.switchHost}
        style={[
          layout.row,
          {
            minHeight: 40,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderColor: colors.border,
            paddingHorizontal: 6,
          },
        ]}
      >
        <Text
          numberOfLines={1}
          style={[layout.sub, { flex: 1, color: colors.muted }]}
        >
          {computer.name}
        </Text>
        <Text style={{ fontSize: 9, color: colors.success }}>●</Text>
        <Text style={[layout.sub, { color: colors.muted }]}>
          {computer.remote ? "Staging" : "On device"}
        </Text>
      </Pressable>
      {choice && (
        <Choices
          close={() => setChoice(null)}
          title={
            choice === "account"
              ? name
              : choice === "scope"
                ? "Environment"
                : "Factories run recurring work with bots"
          }
          options={
            choice === "scope"
              ? ["All", environment].map((title) => ({
                  title,
                  icon: scope === title ? "check" : "layers",
                  action: () => setScope(title),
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
                      title: "New factory",
                      icon: "plus",
                      action: () => create("factory"),
                    },
                    { title: "View history", icon: "clock", action: history },
                  ]
          }
        />
      )}
    </View>
  );
}
