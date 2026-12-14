import { LinearGradient } from "expo-linear-gradient";
import { Usage } from "./settings/account";
import { Worktrees } from "./settings/host";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import {
  FlatList,
  Modal,
  useWindowDimensions,
  Platform,
  TextInput,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Control, Glyph, Surface, selection } from "./chat/Chrome";
import { SafeAreaView } from "react-native-safe-area-context";
import { Mascot } from "./Mascot";
import type { Chat, ComputerClient, Task } from "../client";
import { listChats } from "../live/tasks";
import { Action, common, Loading, useAppearance } from "./appearance";
import { age, Choices, layout } from "./parts";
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
  sheetSearch?: { active: boolean; close: () => void };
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
  sheetSearch,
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
      {(!sheetSearch || sheetSearch.active) && (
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
              autoFocus={!!sheetSearch}
              accessibilityLabel={"Search " + label}
              placeholder={"Search " + label}
              clearButtonMode="while-editing"
              placeholderTextColor={colors.muted}
              autoCorrect={false}
              autoCapitalize="none"
              style={{
                fontSize: 16,
                minHeight: 40,
                flex: 1,
                color: colors.text,
              }}
              value={query}
              onChangeText={search}
            />
          </View>
          {sheetSearch ? (
            <Control
              label="Cancel search"
              symbol="xmark"
              icon="x"
              press={() => {
                search("");
                sheetSearch.close();
              }}
            />
          ) : (
            panel !== "threads" && (
              <Surface style={styles.pair} interactive>
                <Control
                  label={panel === "bots" ? "New bot" : "New worker"}
                  icon="plus"
                  symbol="plus"
                  press={() => create(panel === "bots" ? "bot" : "worker")}
                />
              </Surface>
            )
          )}
        </View>
      )}
      {(!sheetSearch || archive || matches.some((c) => c.archived)) && (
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
      )}
      {status === "failed" ? (
        <Action label="Couldn’t load chats. Try again" onPress={reload} />
      ) : status === "loading" && !rows.length ? (
        <Loading label={"Loading " + label + "…"} />
      ) : (
        <FlatList
          automaticallyAdjustKeyboardInsets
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
          contentContainerStyle={{
            paddingHorizontal: 10,
            paddingBottom: 12,
            paddingTop: 9,
            flexGrow: 1,
          }}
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
                    backgroundColor: selected ? colors.selected : "transparent",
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
                      {
                        backgroundColor: selected
                          ? colors.card
                          : colors.surface,
                      },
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
export function TaskSheet({
  close,
  closingForEdit,
  last,
  choose,
  expand,
  ...props
}: PanelProps & {
  close: () => void;
  closingForEdit: boolean;
  last: Chat | null;
  choose: (panel: Panel) => void;
  expand: () => void;
}) {
  const { colors, dark } = useAppearance();
  const [more, setMore] = useState(false);
  const [detail, setDetail] = useState<"Usage" | "Worktree cleanup" | null>(
    null,
  );
  const [edges, setEdges] = useState({ left: false, right: true });
  const background = dark ? colors.background : colors.card;
  const [searching, setSearching] = useState(false);
  const { height } = useWindowDimensions();
  const people =
    props.panel === "bots" ||
    props.panel === "threads" ||
    props.panel === "chats";
  const addWorker = props.panel === "chats";
  const compact = height < 540;
  function switchPanel(next: Panel) {
    selection();
    if (next !== props.panel) setSearching(false);
    choose(next);
  }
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
  const accent = dark ? "#85baff" : "#0864ca";
  const ios = Platform.OS === "ios";
  return (
    <Modal
      visible={!closingForEdit}
      presentationStyle={ios ? "pageSheet" : "overFullScreen"}
      transparent={!ios}
      animationType="slide"
      allowSwipeDismissal
      onRequestClose={!ios && more ? () => setMore(false) : close}
      onDismiss={closingForEdit ? close : undefined}
    >
      <View style={[common.fill, !ios && styles.scrim]}>
        {!ios && (
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={close}
            accessibilityLabel="Dismiss"
            accessibilityRole="button"
          />
        )}
        <SafeAreaView
          style={[
            common.fill,
            !ios && styles.androidSheet,
            { backgroundColor: background },
          ]}
          edges={["bottom", "left", "right"]}
        >
          <View style={[styles.grabber, { backgroundColor: colors.muted }]} />
          {detail ? (
            <View style={common.fill}>
              <View style={styles.find}>
                <Control
                  symbol="chevron.left"
                  icon="chevron-left"
                  label="Back to task"
                  press={() => setDetail(null)}
                />
                <Text
                  accessibilityRole="header"
                  style={[styles.heading, { color: colors.text }]}
                >
                  {detail}
                </Text>
              </View>
              <ScrollView contentContainerStyle={{ padding: 18, gap: 16 }}>
                <Text style={{ color: colors.muted, fontSize: 15 }}>
                  {props.task.title}
                </Text>
                {detail === "Usage" ? (
                  <Usage computer={props.computer} taskId={props.task.id} />
                ) : (
                  <Worktrees
                    remote={props.computer.remote}
                    taskId={props.task.id}
                  />
                )}
              </ScrollView>
            </View>
          ) : (
            <>
              {!searching && (
                <>
                  <View style={[styles.top, compact && styles.compact]}>
                    <View style={styles.close}>
                      <Control
                        label="Close task panels"
                        symbol="xmark"
                        icon="x"
                        press={close}
                      />
                    </View>
                    <Pressable
                      style={[styles.identity, compact && styles.compactTitle]}
                      accessibilityRole={last ? "button" : "header"}
                      accessibilityLabel={props.task.title}
                      accessibilityHint={
                        last ? "Return to " + last.title : undefined
                      }
                      disabled={!last}
                      onPress={() => {
                        if (last) props.open(last);
                      }}
                    >
                      {!compact && (
                        <View
                          style={[
                            styles.badge,
                            { backgroundColor: colors.surface },
                          ]}
                        >
                          {last ? (
                            <View style={{ transform: [{ scale: 1.6 }] }}>
                              <Mascot chat={last} />
                            </View>
                          ) : (
                            <Glyph
                              name={
                                props.task.kind === "factory"
                                  ? "shippingbox"
                                  : "folder"
                              }
                              fallback="folder"
                              size={25}
                              color={colors.text}
                            />
                          )}
                        </View>
                      )}
                      <Text
                        numberOfLines={compact ? 1 : 3}
                        style={[styles.heading, { color: colors.text }]}
                      >
                        {props.task.title}
                      </Text>
                      {!compact && last && last.title !== props.task.title && (
                        <Text
                          numberOfLines={1}
                          style={[styles.subtitle, { color: colors.muted }]}
                        >
                          {last.title}
                        </Text>
                      )}
                    </Pressable>
                    <View style={styles.expand}>
                      <Control
                        label="Task options"
                        symbol="ellipsis"
                        icon="more-horizontal"
                        press={() => {
                          selection();
                          setMore(true);
                        }}
                      />
                    </View>
                  </View>
                  <View style={styles.shortcuts}>
                    {people && (
                      <Shortcut
                        label="Search"
                        symbol="magnifyingglass"
                        icon="search"
                        press={() => setSearching(true)}
                      />
                    )}
                    <Shortcut
                      label={addWorker ? "New worker" : "New bot"}
                      symbol="plus"
                      icon="plus"
                      press={() => props.create(addWorker ? "worker" : "bot")}
                    />
                    <Shortcut
                      label="Expand"
                      symbol="arrow.up.left.and.arrow.down.right"
                      icon="maximize-2"
                      press={expand}
                    />
                  </View>
                </>
              )}
              <View
                style={[styles.switcher, { borderBottomColor: colors.border }]}
              >
                <ScrollView
                  ref={scroll}
                  scrollEventThrottle={16}
                  onScroll={({
                    nativeEvent: {
                      contentOffset,
                      layoutMeasurement,
                      contentSize,
                    },
                  }) => {
                    const left = contentOffset.x > 1;
                    const right =
                      contentOffset.x + layoutMeasurement.width <
                      contentSize.width - 1;
                    setEdges((old) =>
                      old.left === left && old.right === right
                        ? old
                        : { left, right },
                    );
                  }}
                  onLayout={(event) =>
                    setStripWidth(event.nativeEvent.layout.width)
                  }
                  horizontal
                  keyboardShouldPersistTaps="handled"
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
                        onPress={() => switchPanel(id)}
                        style={[
                          styles.segment,
                          index < 4 &&
                            stripWidth > 0 && {
                              width: Math.floor(
                                (stripWidth * 0.9 - 30) *
                                  (index === 0
                                    ? 0.18
                                    : index === 1
                                      ? 0.27
                                      : 0.275),
                              ),
                              paddingHorizontal: 2,
                            },
                        ]}
                      >
                        {selected && (
                          <View
                            style={[
                              styles.underline,
                              { backgroundColor: accent },
                            ]}
                          />
                        )}
                        <Text
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          minimumFontScale={0.76}
                          style={{
                            color: selected ? accent : colors.muted,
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
                {edges.left && (
                  <LinearGradient
                    pointerEvents="none"
                    start={{ x: 0, y: 0.5 }}
                    end={{ x: 1, y: 0.5 }}
                    colors={[background, background + "00"]}
                    style={[styles.edge, { left: 0 }]}
                  />
                )}
                {edges.right && (
                  <LinearGradient
                    pointerEvents="none"
                    start={{ x: 0, y: 0.5 }}
                    end={{ x: 1, y: 0.5 }}
                    colors={[background + "00", background]}
                    style={[styles.edge, { right: 0 }]}
                  />
                )}
              </View>
              <PanelContent
                {...props}
                activeChatId={last?.id}
                sheetSearch={{
                  active: searching,
                  close: () => setSearching(false),
                }}
              />
            </>
          )}
          {more && (
            <View
              style={StyleSheet.absoluteFill}
              accessibilityViewIsModal
              onAccessibilityEscape={() => setMore(false)}
            >
              <Pressable
                style={StyleSheet.absoluteFill}
                accessibilityRole="button"
                accessibilityLabel="Dismiss task options"
                onPress={() => setMore(false)}
              />
              <Surface style={styles.options}>
                {(["Usage", "Worktree cleanup"] as const).map((item) => (
                  <Pressable
                    key={item}
                    accessibilityRole="button"
                    onPress={() => {
                      selection();
                      setMore(false);
                      setDetail(item);
                    }}
                    style={({ pressed }) => [
                      styles.option,
                      pressed && { backgroundColor: colors.selected },
                    ]}
                  >
                    <Glyph
                      name={
                        item === "Usage"
                          ? "chart.bar"
                          : "folder.badge.gearshape"
                      }
                      fallback={item === "Usage" ? "bar-chart-2" : "git-branch"}
                      color={colors.text}
                      size={18}
                    />
                    <Text
                      style={{
                        fontSize: 16,
                        color: colors.text,
                        flexShrink: 1,
                      }}
                    >
                      {item}
                    </Text>
                  </Pressable>
                ))}
              </Surface>
            </View>
          )}
        </SafeAreaView>
      </View>
    </Modal>
  );
}
function Shortcut({
  label,
  icon,
  symbol,
  press,
}: Pick<
  React.ComponentProps<typeof Control>,
  "label" | "icon" | "symbol" | "press"
>) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.shortcut, pressed && common.pressed]}
      onPress={() => {
        selection();
        press();
      }}
    >
      <Surface style={styles.circle} interactive>
        <Glyph name={symbol} fallback={icon} size={20} color={colors.text} />
      </Surface>
      <Text
        style={[styles.shortLabel, { color: colors.text }]}
        numberOfLines={1}
        adjustsFontSizeToFit
      >
        {label}
      </Text>
    </Pressable>
  );
}
const styles = StyleSheet.create({
  scrim: { justifyContent: "flex-end", backgroundColor: "#0006" },
  androidSheet: {
    maxHeight: "92%",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    overflow: "hidden",
  },
  grabber: {
    alignSelf: "center",
    height: 5,
    width: 36,
    borderRadius: 3,
    opacity: 0.45,
    marginTop: 6,
    marginBottom: 5,
  },
  top: {
    alignItems: "center",
    paddingTop: 8,
    paddingBottom: 19,
    paddingHorizontal: 54,
  },
  close: { position: "absolute", top: 1, left: 9 },
  subtitle: { fontSize: 14, marginTop: -5, letterSpacing: -0.15 },
  compact: { paddingVertical: 2, paddingHorizontal: 44 },
  compactTitle: { minHeight: 40, justifyContent: "center" },
  identity: { alignItems: "center", gap: 9, maxWidth: "100%" },
  badge: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  heading: {
    textAlign: "center",
    fontSize: 19,
    fontWeight: "600",
    letterSpacing: -0.45,
  },
  options: {
    position: "absolute",
    top: 60,
    right: 14,
    maxWidth: "90%",
    padding: 5,
    borderRadius: 21,
    shadowColor: "#000",
    shadowRadius: 16,
    shadowOpacity: 0.15,
    shadowOffset: { width: 0, height: 5 },
    elevation: 6,
  },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 16,
    minHeight: 46,
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  expand: { position: "absolute", top: 1, right: 9 },
  shortcuts: { flexDirection: "row", paddingHorizontal: "7%", gap: 3 },
  shortcut: { flex: 1, alignItems: "center", gap: 6 },
  circle: {
    width: 45,
    height: 45,
    borderRadius: 23,
    alignItems: "center",
    justifyContent: "center",
  },
  shortLabel: { fontSize: 12, fontWeight: "500", letterSpacing: -0.1 },
  pair: { borderRadius: 24, alignItems: "center", justifyContent: "center" },
  switcher: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  edge: { position: "absolute", top: 0, bottom: 0, width: "11%" },
  segment: {
    minHeight: 45,
    paddingHorizontal: 13,
    justifyContent: "center",
    alignItems: "center",
  },
  underline: {
    position: "absolute",
    bottom: 0,
    height: 2.5,
    borderRadius: 2,
    width: "76%",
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
