import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import type { SFSymbol } from "expo-symbols";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRegionShown } from "@/lib/layout-overrides";
import type {
  TaskListHeading,
  TaskListHeadingKind,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { organizationOf } from "../live/directory/organization";
import { pinnedTasks } from "../live/directory/pinned-tasks";
import { renameTask, setTaskPinned } from "../live/directory/taskActions";
import { common, useAppearance } from "./appearance";
import { openDrafts } from "./create/drafts/DraftsSheet";
import { useDraftCount } from "./create/drafts/rows";
import { FirstRunTip } from "./onboarding/FirstRunTip";
import {
  AppText,
  EmptyState,
  haptic,
  PrimaryButton,
  Symbol,
} from "./shell/controls";
import { BellButton } from "./shell/BellButton";
import { useDrawerData, useIdentity } from "./shell/drawer-data";
import {
  foldedSections,
  sectionOrder,
  shownEnvironment,
} from "./shell/drawer-settings";
import { useFrame } from "./shell/frame-context";
import type { MenuItem } from "./shell/bar";
import { ContextMenu, menuAccessibility, MenuButton } from "./shell/menu";
import { useNavigator } from "./shell/navigator";
import { SkeletonRows } from "./shell/rows";
import {
  drawerList,
  type DrawerItem,
  type DrawerLine,
  moveSection,
  trade,
} from "./shell/sections";
import { TaskLine } from "./shell/TaskLine";
import { toast } from "./shell/toast";
import { useHostWord } from "./shell/useHostWord";

const headingSymbols: Record<TaskListHeadingKind, SFSymbol> = {
  personal: "person",
  team: "person.2",
  local: "desktopcomputer",
  shared: "square.and.arrow.up",
  mine: "person",
  others: "person.2",
  factories: "shippingbox",
  tasks: "square.stack",
};

/** Every task the person has, under the environment that holds it. */
export function Sidebar() {
  const { colors } = useAppearance();
  const { top, bottom, left } = useSafeAreaInsets();
  const { computer, frame } = useFrame();
  const go = useNavigator();
  const data = useDrawerData();
  const order = useSetting(sectionOrder);
  const folded = useSetting(foldedSections);
  const shown = useSetting(shownEnvironment);
  const drafts = useDraftCount();
  const homePage = useRegionShown("homeTab");
  const [refreshing, setRefreshing] = useState(false);
  const { place } = frame;
  const current = place.kind === "home" ? null : place.task.id;

  const {
    tasks,
    environments,
    environmentsLoaded,
    viewerId,
    pinOrder,
    refresh,
  } = data;
  const all = useMemo(
    () =>
      drawerList({
        tasks,
        environments,
        environmentsLoaded,
        viewerId,
        pinOrder,
        sectionOrder: order,
        folded,
      }),
    [
      tasks,
      environments,
      environmentsLoaded,
      viewerId,
      pinOrder,
      order,
      folded,
    ],
  );
  // An environment that has gone away must not leave the list empty.
  const only = all.keys.includes(shown) ? shown : "";
  const items = useMemo(() => {
    if (!only) return all.items;
    const start = all.items.findIndex(
      (item) => item.type === "heading" && item.key === only,
    );
    const end = all.items.findIndex(
      (item, index) => index > start && item.type === "heading",
    );
    return all.items.slice(start, end < 0 ? undefined : end);
  }, [all, only]);

  const listed = useMemo(
    () => items.flatMap((item) => (item.type === "task" ? [item.key] : [])),
    [items],
  );
  useEffect(() => {
    if (computer?.remote) return organizationOf(computer).watchTasks(listed);
  }, [computer, listed]);

  const open = useCallback(
    (row: DrawerLine["row"]) =>
      go.openTask({
        id: row.id,
        title: row.title,
        placement: row,
        ...(row.kind ? { kind: row.kind } : {}),
      }),
    [go],
  );
  const menu = useCallback(
    ({
      row,
      pinned,
      above,
      below,
    }: Omit<DrawerLine, "type" | "key">): readonly MenuItem[] => {
      if (!computer?.remote) return [];
      const say = (error: unknown) =>
        toast({
          message: error instanceof Error ? error.message : "Try again.",
          tone: "error",
        });
      const pins = pinnedTasks(computer);
      const move = (one: string, other: string) => {
        haptic("tap");
        const order = pins.get()?.taskIds ?? [];
        void pins.reorder(trade(order, one, other)).catch(say);
      };
      return [
        {
          title: pinned ? "Unpin" : "Pin",
          symbol: pinned ? "pin.slash" : "pin",
          onPress: () =>
            void setTaskPinned(computer, row.id, !pinned).catch(say),
        },
        ...(above
          ? [
              {
                title: "Move up",
                symbol: "arrow.up" as const,
                onPress: () => move(row.id, above),
              },
            ]
          : []),
        ...(below
          ? [
              {
                title: "Move down",
                symbol: "arrow.down" as const,
                onPress: () => move(row.id, below),
              },
            ]
          : []),
        {
          title: "Rename",
          symbol: "pencil",
          onPress: () =>
            Alert.prompt(
              "Rename",
              undefined,
              [
                { text: "Cancel", style: "cancel" },
                {
                  text: "Save",
                  onPress: (text?: string) => {
                    const title = text?.trim();
                    if (title && title !== row.title)
                      void renameTask(computer, row.id, title).catch(say);
                  },
                },
              ],
              "plain-text",
              row.title,
            ),
        },
        {
          title: "In this task",
          symbol: "square.stack",
          onPress: () => go.openPanel({ id: row.id, title: row.title }, "bots"),
        },
        {
          title: "Share",
          symbol: "person.badge.plus",
          onPress: () =>
            go.openPanel({ id: row.id, title: row.title }, "sharing"),
        },
      ];
    },
    [computer, go],
  );
  const first = items.find((item) => item.type === "task")?.key;
  const renderItem = useCallback(
    ({ item }: { item: DrawerItem }) =>
      item.type === "heading" ? (
        <Heading item={item} keys={all.keys} />
      ) : (
        <>
          <TaskLine
            computer={computer}
            row={item.row}
            pinned={item.pinned}
            above={item.above}
            below={item.below}
            selected={item.key === current}
            open={open}
            menu={menu}
          />
          {item.key === first && (
            <FirstRunTip
              step="tasks-pick"
              points="up"
              arrow={36}
              onAction={() => open(item.row)}
              style={{ margin: 12 }}
            />
          )}
        </>
      ),
    [all.keys, computer, current, first, open, menu],
  );

  const foot = bottom + 84;
  return (
    <View style={[common.fill, { paddingLeft: left }]}>
      <View style={[styles.top, { paddingTop: top + 6 }]}>
        <MenuButton
          style={styles.scope}
          items={[
            {
              title: "All environments",
              selected: !only,
              onPress: () => shownEnvironment.set(""),
            },
            ...environments
              .filter((option) => all.keys.includes(option.id))
              .map((option) => ({
                title: option.label,
                symbol: headingSymbols[option.bucket],
                selected: option.id === only,
                onPress: () => shownEnvironment.set(option.id),
              })),
          ]}
        >
          <View
            accessible
            accessibilityRole="button"
            accessibilityHint="Chooses the environments to show"
            style={styles.scopeFace}
          >
            <AppText
              kind="title"
              numberOfLines={1}
              maxFontSizeMultiplier={1.4}
              style={{ flexShrink: 1 }}
            >
              {environments.find((option) => option.id === only)?.label ??
                "All environments"}
            </AppText>
            <Symbol
              name="chevron.down"
              size={11}
              weight="semibold"
              color={colors.muted}
            />
          </View>
        </MenuButton>
        <BellButton />
        <Person />
      </View>
      <FlatList
        data={items}
        keyExtractor={keyOf}
        renderItem={renderItem}
        initialNumToRender={16}
        maxToRenderPerBatch={12}
        windowSize={7}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: foot }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={colors.muted}
            onRefresh={() => {
              setRefreshing(true);
              void refresh().finally(() => setRefreshing(false));
            }}
          />
        }
        ListHeaderComponent={
          <View style={{ paddingBottom: 4 }}>
            {homePage && (
              <Link symbol="house" title="Home" onPress={go.openHomePage} />
            )}
            <Link symbol="clock" title="History" onPress={go.openHistory} />
            <Link
              symbol="doc.text"
              title="Drafts"
              count={drafts}
              onPress={() => openDrafts(go)}
            />
            <Link
              symbol="shippingbox"
              title="New factory"
              onPress={go.newFactory}
            />
          </View>
        }
        ListEmptyComponent={
          data.status === "loading" ? (
            <SkeletonRows count={8} />
          ) : data.status === "failed" ? (
            <EmptyState
              symbol="exclamationmark.triangle"
              title="Couldn’t load tasks"
              action={{ label: "Retry", onPress: () => void refresh() }}
            />
          ) : (
            <EmptyState symbol="square.stack" title="No tasks yet" />
          )
        }
        ListFooterComponent={
          data.more === "none" || !items.length ? undefined : (
            <Pressable
              accessibilityRole="button"
              disabled={data.more === "loading"}
              onPress={data.loadMore}
              style={({ pressed }) => [styles.more, pressed && common.pressed]}
            >
              {data.more === "loading" ? (
                <ActivityIndicator color={colors.muted} />
              ) : (
                <AppText kind="subhead" tone="muted">
                  Show more
                </AppText>
              )}
            </Pressable>
          )
        }
      />
      <LinearGradient
        pointerEvents="none"
        colors={[colors.sheet + "00", colors.sheet]}
        locations={[0, 0.6]}
        style={[styles.fade, { height: foot }]}
      />
      <View
        pointerEvents="box-none"
        style={[styles.foot, { paddingBottom: bottom + 10, left: left + 16 }]}
      >
        <PrimaryButton
          label="New task"
          symbol="square.and.pencil"
          onPress={() => go.newTask(null)}
          style={styles.newTask}
        />
      </View>
    </View>
  );
}
const keyOf = (item: DrawerItem) => item.type + item.key;

function useSetting<Value>(setting: {
  get: () => Value;
  subscribe: (listener: () => void) => () => void;
}) {
  return useSyncExternalStore(setting.subscribe, setting.get);
}

function Link({
  symbol,
  title,
  count,
  onPress,
}: {
  symbol: SFSymbol;
  title: string;
  count?: number;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={count ? `${title}, ${count}` : title}
      onPress={onPress}
      style={({ pressed }) => [
        styles.link,
        pressed && { backgroundColor: colors.fill },
      ]}
    >
      <Symbol name={symbol} size={18} color={colors.text} />
      <AppText kind="callout" style={{ flex: 1 }}>
        {title}
      </AppText>
      {!!count && (
        <AppText kind="footnote" tone="muted">
          {count}
        </AppText>
      )}
    </Pressable>
  );
}

function Heading({
  item,
  keys,
}: {
  item: Extract<DrawerItem, { type: "heading" }>;
  keys: readonly string[];
}) {
  const { colors } = useAppearance();
  const { key, heading, count, folded } = item;
  const word = useHostWord(heading.hostId);
  const index = keys.indexOf(key);
  const move = (step: -1 | 1) => {
    haptic("tap");
    sectionOrder.set(moveSection(keys, key, step));
  };
  const items: readonly MenuItem[] = [
    {
      title: "Move up",
      symbol: "arrow.up",
      disabled: index <= 0,
      onPress: () => move(-1),
    },
    {
      title: "Move down",
      symbol: "arrow.down",
      disabled: index === keys.length - 1,
      onPress: () => move(1),
    },
  ];
  return (
    <ContextMenu items={items}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[heading.title, count, word]
          .filter((part) => part !== null)
          .join(", ")}
        accessibilityState={{ expanded: !folded }}
        {...menuAccessibility(items)}
        onPress={() => {
          const held = foldedSections.get();
          foldedSections.set(
            folded ? held.filter((entry) => entry !== key) : [...held, key],
          );
        }}
        style={styles.heading}
      >
        <HeadingWords heading={heading} word={word} />
        <AppText kind="footnote" tone="muted" maxFontSizeMultiplier={1.4}>
          {count}
        </AppText>
        <Symbol
          name={folded ? "chevron.right" : "chevron.down"}
          size={10}
          weight="semibold"
          color={colors.muted}
        />
      </Pressable>
    </ContextMenu>
  );
}
function HeadingWords({
  heading,
  word,
}: {
  heading: TaskListHeading;
  word: string | null;
}): ReactNode {
  const { colors } = useAppearance();
  return (
    <>
      <Symbol
        name={headingSymbols[heading.kind]}
        size={13}
        weight="medium"
        color={colors.muted}
      />
      <View style={common.fill}>
        <AppText kind="footnote" tone="muted" weight="600" numberOfLines={1}>
          {heading.title}
        </AppText>
        {word !== null && (
          <AppText kind="caption" tone="muted" numberOfLines={1}>
            {word}
          </AppText>
        )}
      </View>
    </>
  );
}

/** The signed-in person, and what belongs to them. */
function Person() {
  const { colors } = useAppearance();
  const { computer, sample } = useFrame();
  const go = useNavigator();
  const user = useIdentity(computer);
  const name = sample
    ? "Sample workspace"
    : (user?.name ?? user?.providerHandle ?? "");
  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
  return (
    <MenuButton
      title={user?.email ?? name}
      items={[
        {
          title: "Settings",
          symbol: "gearshape",
          onPress: () => go.openSettings(null),
        },
        ...(sample
          ? []
          : [
              {
                title: computer?.name ?? "Choose a host",
                subtitle: "Host",
                symbol: "desktopcomputer" as const,
                onPress: () => go.switchComputer(),
              },
            ]),
        {
          title: sample ? "Exit sample" : "Sign out",
          symbol: "rectangle.portrait.and.arrow.right",
          destructive: true,
          onPress: () => go.signOut(),
        },
      ]}
    >
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={name ? `Account, ${name}` : "Account"}
        style={styles.person}
      >
        <View style={[styles.avatar, { backgroundColor: colors.fill }]}>
          {user?.avatarUrl ? (
            <Image
              source={user.avatarUrl}
              style={StyleSheet.absoluteFill}
              contentFit="cover"
            />
          ) : initials ? (
            <AppText kind="footnote" weight="600" allowFontScaling={false}>
              {initials}
            </AppText>
          ) : (
            <Symbol name="person" size={16} color={colors.text} />
          )}
        </View>
      </View>
    </MenuButton>
  );
}

const styles = StyleSheet.create({
  top: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 22,
    paddingRight: 10,
    paddingBottom: 6,
  },
  scope: { flex: 1 },
  scopeFace: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minHeight: 44,
  },
  link: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 46,
    marginHorizontal: 10,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderCurve: "continuous",
  },
  heading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 44,
    paddingTop: 10,
    paddingHorizontal: 22,
  },
  more: { minHeight: 46, justifyContent: "center", paddingHorizontal: 22 },
  fade: { position: "absolute", left: 0, right: 0, bottom: 0 },
  foot: { position: "absolute", bottom: 0 },
  newTask: {
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 6 },
    shadowRadius: 16,
    shadowOpacity: 0.2,
  },
  person: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  avatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
});
