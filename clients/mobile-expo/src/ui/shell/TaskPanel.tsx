import { LinearGradient } from "expo-linear-gradient";
import type { SFSymbol } from "expo-symbols";
import {
  type ComponentRef,
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import type { Task } from "../../client";
import { common, useAppearance } from "../appearance";
import { panels, sectionFor, type Panel } from "../navigation";
import { PanelContent, useTaskOptions } from "../task";
import { type Bar, BarContext, useBar } from "./bar";
import { AppText, haptic, Symbol } from "./controls";
import { Guard } from "./Guard";
import { MenuButton } from "./menu";
import { useStage } from "./navigator";
import { usePanelTabs } from "./panel-tabs";

const panelSymbols: Record<Panel, SFSymbol> = {
  bots: "face.smiling",
  threads: "bubble.left.and.bubble.right",
  chats: "cpu",
  artifacts: "doc.on.doc",
  comments: "text.bubble",
  terminals: "terminal",
  browsers: "globe",
  simulators: "iphone",
  "git-diff": "plusminus",
  "pull-requests": "arrow.triangle.pull",
  "file-tree": "folder",
  sharing: "person.2",
};

const shown = new Set<{ taskId: string; show: (panel: Panel) => void }>();
/** Moves the task's open panel to this tab. False when none is open. */
export function switchPanel(taskId: string, panel: Panel) {
  const open = [...shown].find((entry) => entry.taskId === taskId);
  open?.show(panel);
  return open !== undefined;
}

/** What is in the task, a tab at a time. Only the tab in view is mounted. */
export function TaskPanel({ task, initial }: { task: Task; initial: Panel }) {
  const [panel, choose] = useState(initial);
  const [body, setBody] = useState<Bar | null>(null);
  const { computer } = useStage();
  const options = useTaskOptions(computer, task);
  useBar({
    ...body,
    title: body?.title ?? task.title,
    right: [...(body?.right ?? []), options],
  });
  useEffect(() => {
    const show = (next: Panel) => {
      setBody(null);
      choose(next);
    };
    const entry = { taskId: task.id, show };
    shown.add(entry);
    return () => {
      shown.delete(entry);
    };
  }, [task.id]);
  return (
    <View style={common.fill}>
      <TabRow
        value={panel}
        onChange={(next) => {
          haptic("selection");
          setBody(null);
          choose(next);
        }}
      />
      <BarContext value={setBody}>
        <PanelBody key={panel} task={task} panel={panel} />
      </BarContext>
    </View>
  );
}

/** One tab as a whole screen. The menu beside it changes far more often. */
export const PanelBody = memo(function PanelBody({
  task,
  panel,
}: {
  task: Task;
  panel: Panel;
}) {
  const { computer } = useStage();
  return (
    <Guard key={panel} name="This tab">
      <PanelContent computer={computer} task={task} panel={panel} />
    </Guard>
  );
});

/** The tab to open on: the one that lists the chat on screen. */
export function panelFor(chat: { kind?: "bot" | "worker" | "thread" } | null) {
  return chat ? sectionFor({ id: "", title: "", kind: chat.kind }) : "bots";
}

function TabRow({
  value,
  onChange,
}: {
  value: Panel;
  onChange: (panel: Panel) => void;
}) {
  const { colors } = useAppearance();
  const { bar, more } = usePanelTabs();
  const tabs = more.includes(value) ? [...bar, value] : bar;
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const places = useRef(new Map<Panel, { x: number; width: number }>());
  const [width, setWidth] = useState(0);
  const [edges, setEdges] = useState({ left: false, right: true });
  const reveal = useCallback(() => {
    const place = places.current.get(value);
    if (place && width)
      scroll.current?.scrollTo({
        x: Math.max(0, place.x + place.width / 2 - width / 2),
        animated: true,
      });
  }, [value, width]);
  useEffect(reveal, [reveal]);
  return (
    <View style={[styles.tabs, { borderColor: colors.border }]}>
      <ScrollView
        ref={scroll}
        horizontal
        accessibilityRole="tablist"
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={32}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        // A tab from the More menu joins the row after it was chosen.
        onContentSizeChange={reveal}
        onScroll={({ nativeEvent }) => {
          const { contentOffset, layoutMeasurement, contentSize } = nativeEvent;
          const left = contentOffset.x > 1;
          const right =
            contentOffset.x + layoutMeasurement.width < contentSize.width - 1;
          setEdges((old) =>
            old.left === left && old.right === right ? old : { left, right },
          );
        }}
        contentContainerStyle={styles.tabList}
      >
        {tabs.map((id) => {
          const selected = id === value;
          return (
            <Pressable
              key={id}
              accessibilityRole="tab"
              accessibilityLabel={panels[id]}
              accessibilityState={{ selected }}
              hitSlop={{ top: 6, bottom: 6 }}
              onLayout={(event) => {
                places.current.set(id, event.nativeEvent.layout);
                if (selected) reveal();
              }}
              onPress={() => {
                if (!selected) onChange(id);
              }}
              style={({ pressed }) => [
                styles.tab,
                selected && { backgroundColor: colors.fill },
                pressed && common.pressed,
              ]}
            >
              <Symbol
                name={panelSymbols[id]}
                size={15}
                weight="medium"
                color={selected ? colors.text : colors.muted}
              />
              <AppText
                kind="subhead"
                tone={selected ? "text" : "muted"}
                weight={selected ? "600" : "400"}
                maxFontSizeMultiplier={1.6}
              >
                {panels[id]}
              </AppText>
            </Pressable>
          );
        })}
        {more.length > 0 && (
          <MenuButton
            items={more.map((id) => ({
              title: panels[id],
              symbol: panelSymbols[id],
              selected: id === value,
              onPress: () => onChange(id),
            }))}
          >
            <View
              accessible
              accessibilityRole="button"
              accessibilityLabel="More tabs"
              style={styles.tab}
            >
              <AppText kind="subhead" tone="muted" maxFontSizeMultiplier={1.6}>
                More
              </AppText>
              <Symbol name="chevron.down" size={10} color={colors.muted} />
            </View>
          </MenuButton>
        )}
      </ScrollView>
      {edges.left && (
        <LinearGradient
          pointerEvents="none"
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          colors={[colors.sheet, colors.sheet + "00"]}
          style={[styles.edge, { left: 0 }]}
        />
      )}
      {edges.right && (
        <LinearGradient
          pointerEvents="none"
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          colors={[colors.sheet + "00", colors.sheet]}
          style={[styles.edge, { right: 0 }]}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  tabs: { borderBottomWidth: StyleSheet.hairlineWidth },
  tabList: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 2,
    alignItems: "center",
  },
  tab: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minHeight: 34,
    borderRadius: 17,
    paddingHorizontal: 12,
  },
  edge: { position: "absolute", top: 0, bottom: 0, width: 32 },
});
