import { type ComponentRef, useEffect, useRef, useState } from "react";
import {
  FlatList,
  Platform,
  TextInput,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  Control,
  Glyph,
  Surface,
  nativeActions,
  selection,
} from "./chat/Chrome";
import { Mascot } from "./Mascot";
import type { Chat, ComputerClient, Task } from "../client";
import { listChats } from "../live/tasks";
import { Action, common, Loading, useAppearance } from "./appearance";
import { age, Choices, icons, layout } from "./parts";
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
  activeChatId?: string;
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
function Agents({
  computer,
  task,
  panel,
  open,
  create,
  edit,
  activeChatId,
}: PanelProps) {
  const { colors, dark } = useAppearance();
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
      <View style={styles.find}>
        <View
          style={[
            styles.search,
            { backgroundColor: dark ? colors.surface : colors.card },
          ]}
        >
          <Glyph
            name="magnifyingglass"
            fallback="search"
            size={16}
            color={colors.muted}
          />
          <TextInput
            accessibilityLabel={"Search " + label}
            placeholder={"Search " + label}
            clearButtonMode="while-editing"
            placeholderTextColor={colors.muted}
            autoCorrect={false}
            autoCapitalize="none"
            style={{ fontSize: 16, minHeight: 40, flex: 1, color: colors.text }}
            value={query}
            onChangeText={search}
          />
        </View>
        {panel !== "threads" && (
          <Surface style={styles.pair} interactive>
            <Control
              label={panel === "bots" ? "New bot" : "New worker"}
              icon="plus"
              symbol="plus"
              press={() => create(panel === "bots" ? "bot" : "worker")}
            />
          </Surface>
        )}
      </View>
      <View style={[layout.row, { paddingHorizontal: 18, minHeight: 38 }]}>
        <Text
          accessibilityRole="header"
          style={[styles.section, { color: colors.muted, flex: 1 }]}
        >
          {archive ? "Archived " : ""}
          {panels[panel]}
          {status === "ready" ? "  " + visible.length : ""}
        </Text>
        {(archive || matches.some((c) => c.archived)) && (
          <Pressable
            hitSlop={6}
            accessibilityRole="button"
            onPress={() => setArchive(!archive)}
            style={layout.row}
          >
            <Glyph
              name={archive ? "list.bullet" : "archivebox"}
              fallback={archive ? "list" : "archive"}
              size={14}
              color={colors.muted}
            />
            <Text style={{ color: colors.muted, fontSize: 14 }}>
              {archive ? "Active" : "Archived"}
            </Text>
          </Pressable>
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
          contentContainerStyle={{ paddingHorizontal: 10, paddingBottom: 12 }}
          renderItem={({ item }) => {
            const selected = item.id === activeChatId;
            const options = () =>
              item.kind === "bot" ? edit(item) : setDetail(item);
            const summary = [
              rows.find((c) => c.id === (item.threadOf ?? item.parentId))
                ?.title,
              age(item.updatedAt),
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <View
                style={[
                  styles.row,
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
                  accessibilityLabel={"Open " + item.title}
                  style={({ pressed }) => [
                    styles.open,
                    pressed && common.pressed,
                  ]}
                  onPress={() => open(item)}
                  onLongPress={() => {
                    selection();
                    options();
                  }}
                >
                  <View
                    style={[
                      styles.avatar,
                      { backgroundColor: dark ? colors.selected : colors.card },
                    ]}
                  >
                    <Mascot chat={item} />
                  </View>
                  <View style={[common.fill, { gap: 3 }]}>
                    <Text
                      numberOfLines={2}
                      style={{
                        color: colors.text,
                        fontSize: 16,
                        lineHeight: 20,
                        letterSpacing: -0.28,
                        fontWeight: selected ? "600" : "500",
                      }}
                    >
                      {item.title}
                    </Text>
                    {!!summary && (
                      <Text
                        numberOfLines={1}
                        style={{ color: colors.muted, fontSize: 13 }}
                      >
                        {summary}
                      </Text>
                    )}
                  </View>
                </Pressable>
                <Control
                  label={"Settings for " + item.title}
                  symbol="ellipsis"
                  icon="more-horizontal"
                  press={options}
                />
              </View>
            );
          }}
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
  const { colors, dark } = useAppearance();
  const [more, setMore] = useState(false);
  const [stripWidth, setStripWidth] = useState(0);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const positions = useRef(new Map<Panel, number>());
  function focus(panel: Panel) {
    scroll.current?.scrollTo({
      x:
        panelIds.indexOf(panel) < 4
          ? 0
          : Math.max(0, (positions.current.get(panel) ?? 0) - 12),
      animated: true,
    });
  }
  useEffect(() => focus(props.panel), [props.panel]);
  const choices = panelIds.map((id) => ({
    title: panels[id],
    icon: icons[id],
    action: () => choose(id),
  }));
  return (
    <View style={common.fill}>
      <View style={styles.top}>
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.7}
          style={[styles.heading, { color: colors.text }]}
        >
          In this task
        </Text>
        <Surface style={styles.pair}>
          <Control
            label="Task options"
            symbol="ellipsis"
            icon="more-horizontal"
            press={menu}
          />
          <Control
            label="Expand panel"
            symbol="arrow.up.left.and.arrow.down.right"
            icon="maximize-2"
            press={expand}
          />
        </Surface>
      </View>
      {last && (
        <Pressable
          onPress={() => props.open(last)}
          style={({ pressed }) => [
            styles.recent,
            { backgroundColor: dark ? colors.surface : colors.card },
            pressed && common.pressed,
          ]}
          accessibilityRole="button"
        >
          <Mascot chat={last} />
          <View style={[common.fill, { gap: 2 }]}>
            <Text
              style={{ color: colors.muted, fontSize: 12, fontWeight: "500" }}
            >
              Last open
            </Text>
            <Text
              numberOfLines={1}
              style={{
                fontSize: 16,
                fontWeight: "600",
                letterSpacing: -0.3,
                color: colors.text,
              }}
            >
              {last.title}
            </Text>
          </View>
          <Glyph
            name="chevron.forward"
            fallback="chevron-right"
            size={13}
            color={colors.muted}
          />
        </Pressable>
      )}
      <View style={styles.switcher}>
        <ScrollView
          ref={scroll}
          onLayout={(event) => setStripWidth(event.nativeEvent.layout.width)}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{
            paddingHorizontal: 12,
            gap: 2,
            alignItems: "center",
          }}
          onContentSizeChange={() => focus(props.panel)}
        >
          {panelIds.map((id, index) => {
            const selected = props.panel === id;
            return (
              <Pressable
                key={id}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                onLayout={(e) =>
                  positions.current.set(id, e.nativeEvent.layout.x)
                }
                onPress={() => {
                  selection();
                  choose(id);
                }}
                style={[
                  styles.segment,
                  index < 4 &&
                    stripWidth > 0 && {
                      width: Math.floor(
                        (stripWidth - 20) *
                          (index === 0 ? 0.18 : index === 1 ? 0.27 : 0.275),
                      ),
                      paddingHorizontal: 2,
                      alignItems: "center",
                    },
                  {
                    backgroundColor: selected
                      ? dark
                        ? "#333336"
                        : "#fff"
                      : "transparent",
                  },
                ]}
              >
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.76}
                  style={{
                    color: selected ? colors.text : colors.muted,
                    fontSize: 14,
                    fontWeight: selected ? "600" : "500",
                  }}
                >
                  {panels[id]}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
        <Control
          label="All panels"
          icon="grid"
          symbol="square.grid.2x2"
          press={() =>
            Platform.OS === "ios"
              ? nativeActions("In this task", choices, dark)
              : setMore(true)
          }
        />
      </View>
      <PanelContent {...props} activeChatId={last?.id} />
      {more && (
        <Choices
          title="In this task"
          close={() => setMore(false)}
          options={choices}
        />
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  top: {
    flexDirection: "row",
    alignItems: "center",
    paddingTop: 3,
    paddingHorizontal: 15,
    gap: 8,
    paddingBottom: 10,
  },
  heading: {
    flex: 1,
    fontSize: 25,
    fontWeight: "700",
    letterSpacing: -0.7,
    paddingLeft: 4,
  },
  pair: {
    flexDirection: "row",
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  recent: {
    marginHorizontal: 14,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 19,
    borderCurve: "continuous",
  },
  switcher: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 8,
    paddingRight: 5,
  },
  segment: {
    minHeight: 35,
    paddingHorizontal: 13,
    justifyContent: "center",
    borderRadius: 20,
  },
  find: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  search: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    gap: 8,
    borderRadius: 15,
    borderCurve: "continuous",
  },
  section: { fontSize: 14, fontWeight: "600", letterSpacing: -0.15 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 18,
    borderCurve: "continuous",
    marginVertical: 1,
  },
  open: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    paddingHorizontal: 9,
    paddingVertical: 10,
    minHeight: 60,
  },
  avatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
  },
});
