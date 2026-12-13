import Feather from "@expo/vector-icons/Feather";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Mascot } from "./Mascot";
import type { Chat, ComputerClient, Task } from "../client";
import { listChats } from "../live/tasks";
import { Action, common, Loading, useAppearance } from "./appearance";
import { age, Button, Choices, icons, layout, Search } from "./parts";
import { panels, sectionFor, type Panel } from "./navigation";
import { ResourcePage } from "./resources";
import { ToolPage } from "./tools";

const panelIds = Object.keys(panels).filter((key): key is Panel =>
  Object.hasOwn(panels, key),
);
interface PanelProps {
  computer: ComputerClient;
  task: Task;
  panel: Panel;
  edit: (chat: Chat) => void;
  open: (chat: Chat) => void;
  create: (kind: "bot" | "worker") => void;
}
export function PanelContent(props: PanelProps) {
  const { computer, task, panel } = props;
  switch (panel) {
    case "bots":
    case "threads":
    case "chats":
      return <Agents key={task.id + panel} {...props} />;
    case "skills":
    case "terminals":
    case "browsers":
    case "simulators":
      return (
        <ToolPage
          key={task.id + panel}
          computer={computer}
          task={task}
          panel={panel}
        />
      );
    default:
      return <ResourcePage computer={computer} task={task} panel={panel} />;
  }
}
function Agents({ computer, task, panel, open, create, edit }: PanelProps) {
  const { colors } = useAppearance();
  const [query, search] = useState("");
  const [rows, show] = useState<readonly Chat[]>([]);
  const [status, setStatus] = useState("loading");
  const [revision, refresh] = useState(0);
  const [archive, setArchive] = useState(false);
  const [detail, setDetail] = useState<Chat | null>(null);
  useEffect(() => {
    let active = true;
    const load = computer.remote
      ? listChats(computer.remote, task.id)
      : computer.chats(task.id);
    void load.then(
      (chats) => {
        if (active) {
          show(chats);
          setStatus("ready");
        }
      },
      () => {
        if (active) setStatus("failed");
      },
    );
    return () => {
      active = false;
    };
  }, [computer, task.id, revision]);
  const label = panels[panel].toLowerCase();
  const matches = rows.filter(
    (chat) =>
      sectionFor(chat) === panel &&
      chat.title.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const visible = matches.filter((chat) => !!chat.archived === archive);
  if (panel === "bots")
    visible.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  function reload() {
    setStatus("loading");
    refresh((n) => n + 1);
  }
  return (
    <View style={common.fill}>
      <Search
        value={query}
        change={search}
        placeholder={"Search " + label + "…"}
      />
      <View style={[layout.row, { paddingHorizontal: 16 }]}>
        <Text style={[layout.caption, { color: colors.muted }]}>
          {archive ? "Archived " : ""}
          {label} {visible.length}
        </Text>
        {panel !== "threads" && (
          <Button
            label={panel === "bots" ? "New bot" : "New worker"}
            icon="plus"
            onPress={() => create(panel === "bots" ? "bot" : "worker")}
          />
        )}
        <View style={common.fill} />
        {(archive || matches.some((c) => c.archived)) && (
          <Button
            icon={archive ? "list" : "archive"}
            label={archive ? "Active" : "Archived"}
            onPress={() => setArchive(!archive)}
          />
        )}
      </View>
      {status === "failed" ? (
        <Action label="Couldn’t load chats. Try again" onPress={reload} />
      ) : status === "loading" && !rows.length ? (
        <Loading label={"Loading " + label + "…"} />
      ) : (
        <FlatList
          data={visible}
          keyExtractor={(chat) => chat.id}
          onRefresh={reload}
          refreshing={status === "loading"}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          ListEmptyComponent={
            <View style={common.center}>
              <Text style={{ color: colors.muted }}>
                {query ? "No matches" : "No " + label + " here yet."}
              </Text>
              {!query && panel === "bots" && (
                <Action label="New bot" onPress={() => create("bot")} />
              )}
            </View>
          }
          renderItem={({ item }) => (
            <View
              style={[layout.row, { paddingHorizontal: 12, marginVertical: 3 }]}
            >
              <Pressable
                accessibilityRole="button"
                onPress={() => open(item)}
                onLongPress={() => setDetail(item)}
                style={({ pressed }) => [
                  layout.line,
                  { flex: 1, paddingHorizontal: 4 },
                  pressed && common.pressed,
                ]}
              >
                <Mascot chat={item} />
                <View style={common.fill}>
                  <Text
                    numberOfLines={2}
                    style={[layout.label, { color: colors.text }]}
                  >
                    {item.title}
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={[layout.sub, { color: colors.muted }]}
                  >
                    {[
                      rows.find(
                        (c) => c.id === (item.threadOf ?? item.parentId),
                      )?.title,
                      age(item.updatedAt),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                </View>
              </Pressable>
              <Button
                label={"Settings for " + item.title}
                icon={item.kind === "bot" ? "settings" : "more-horizontal"}
                onPress={() =>
                  item.kind === "bot" ? edit(item) : setDetail(item)
                }
              />
              <View
                style={{ backgroundColor: colors.surface, borderRadius: 7 }}
              >
                <Button
                  label={"Open " + item.title}
                  icon="plus"
                  onPress={() => open(item)}
                />
              </View>
            </View>
          )}
        />
      )}
      {detail && (
        <Choices
          title={detail.title}
          close={() => setDetail(null)}
          options={[
            {
              title: "Rename",
              icon: "edit-2",
              action: () => edit(detail),
            },
            {
              title: "Open conversation",
              icon: "message-square",
              action: () => open(detail),
            },
            ...rows
              .filter((c) => c.id === (detail.threadOf ?? detail.parentId))
              .map((c) => ({
                title: "Open " + c.title,
                icon: "corner-left-up" as const,
                action: () => open(c),
              })),
          ]}
        />
      )}
    </View>
  );
}
export function TaskDrawer({
  last,
  choose,
  menu,
  expand,
  ...props
}: PanelProps & {
  last: Chat | null;
  choose: (panel: Panel) => void;
  menu: () => void;
  expand: () => void;
}) {
  const { colors } = useAppearance();
  const [more, setMore] = useState(false);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const positions = useRef(new Map<Panel, number>());
  function focus(panel: Panel) {
    scroll.current?.scrollTo({
      x: Math.max(0, (positions.current.get(panel) ?? 0) - 12),
      animated: true,
    });
  }
  useEffect(() => focus(props.panel), [props.panel]);
  return (
    <View style={common.fill}>
      <View style={[layout.row, { paddingHorizontal: 12 }]}>
        <Text
          accessibilityRole="header"
          style={[layout.title, { color: colors.text, flex: 1 }]}
        >
          In this task
        </Text>
        <Button label="Task options" icon="more-horizontal" onPress={menu} />
        <Button icon="maximize-2" label="Expand panel" onPress={expand} />
      </View>
      {last && (
        <Pressable
          onPress={() => props.open(last)}
          style={[layout.line, { paddingVertical: 10 }]}
          accessibilityRole="button"
        >
          <Mascot chat={last} />
          <View style={common.fill}>
            <Text
              numberOfLines={1}
              style={[layout.label, { color: colors.text }]}
            >
              {last.title}
            </Text>
            <Text style={[layout.sub, { color: colors.muted }]}>Last open</Text>
          </View>
        </Pressable>
      )}
      <View
        style={[
          layout.row,
          {
            borderColor: colors.border,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderBottomWidth: StyleSheet.hairlineWidth,
          },
        ]}
      >
        <ScrollView
          ref={scroll}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 10, gap: 14 }}
          onContentSizeChange={() => focus(props.panel)}
        >
          {panelIds.map((id) => {
            const selected = props.panel === id;
            const color = selected ? colors.text : colors.muted;
            return (
              <Pressable
                key={id}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                onLayout={(e) => {
                  positions.current.set(id, e.nativeEvent.layout.x);
                }}
                onPress={() => choose(id)}
                style={[
                  layout.row,
                  {
                    minHeight: 50,
                    borderBottomWidth: 2,
                    borderColor: selected ? color : "transparent",
                    paddingHorizontal: 3,
                  },
                ]}
              >
                <Feather name={icons[id]} size={16} color={color} />
                <Text style={{ color, fontWeight: "500" }}>{panels[id]}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
        <Button
          label="All panels"
          icon="more-horizontal"
          onPress={() => setMore(true)}
        />
      </View>
      <PanelContent {...props} />
      {more && (
        <Choices
          title="In this task"
          close={() => setMore(false)}
          options={panelIds.map((id) => ({
            title: panels[id],
            icon: icons[id],
            action: () => choose(id),
          }))}
        />
      )}
    </View>
  );
}
