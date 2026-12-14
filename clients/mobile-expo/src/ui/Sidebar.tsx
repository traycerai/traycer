import Feather from "@expo/vector-icons/Feather";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { Chat, ComputerClient, Task } from "../client";
import { Action, common, Loading, useAppearance } from "./appearance";
import { Button, Choices, layout } from "./parts";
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

  const [expanded, setExpanded] = useState<string | null>(null);
  const [choice, setChoice] = useState<"account" | "scope" | "create" | null>(
    null,
  );
  const [scope, setScope] = useState(computer.remote ? "Personal" : "Sample");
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
  // One personal environment in the lab. The switcher row owns its
  // create action and the single section omits its redundant heading.
  const ordered = [
    ...tabs.filter((t) => t.kind === "factory"),
    ...tabs.filter((t) => t.kind !== "factory"),
  ];
  return (
    <View style={[common.fill, { paddingHorizontal: 8 }]}>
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
          icon="plus"
          label="New task or factory"
          onPress={() => setChoice("create")}
        />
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
        {ordered.map((task) => {
          const count = needs.get(task.id) ?? 0;
          const selected = task.id === current;
          const toggle = () =>
            setExpanded(expanded === task.id ? null : task.id);
          return (
            <View key={task.id} style={{ marginBottom: 2 }}>
              <View
                style={[
                  layout.row,
                  {
                    gap: 0,
                    borderRadius: 8,
                    backgroundColor: selected ? colors.selected : "transparent",
                    paddingLeft: selected ? 8 : 16,
                  },
                ]}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => props.open(task, null)}
                  onLongPress={toggle}
                  style={({ pressed }) => [
                    layout.row,
                    { flex: 1, minHeight: selected ? 34 : 42 },
                    pressed && common.pressed,
                  ]}
                >
                  {task.kind === "factory" && (
                    <Feather name="box" size={14} color={colors.muted} />
                  )}
                  <Text
                    numberOfLines={1}
                    style={[layout.label, { flex: 1, color: colors.text }]}
                  >
                    {task.title}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={"Overview for " + task.title}
                  onPress={toggle}
                  style={({ pressed }) => [
                    {
                      minWidth: 34,
                      alignItems: "center",
                      justifyContent: "center",
                      alignSelf: "stretch",
                    },
                    pressed && common.pressed,
                  ]}
                >
                  {count > 0 ? (
                    <Text style={{ fontSize: 12, color: colors.notice }}>
                      ● {count}
                    </Text>
                  ) : (
                    <Feather
                      name={
                        expanded === task.id ? "chevron-up" : "more-horizontal"
                      }
                      color={colors.muted}
                      size={14}
                    />
                  )}
                </Pressable>
                {selected && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="In this task"
                    onPress={() => props.showPanels(task)}
                    style={{ padding: 9 }}
                  >
                    <Feather name="list" color={colors.muted} size={16} />
                  </Pressable>
                )}
              </View>
              {expanded === task.id && <Summary task={task} actions={props} />}
            </View>
          );
        })}
        {!ordered.length && <Action label="View history" onPress={history} />}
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
            {computer.name}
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
                : "New in " + scope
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
