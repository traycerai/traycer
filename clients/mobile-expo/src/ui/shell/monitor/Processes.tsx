import {
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Pressable,
  SectionList,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { GlobalResourceProjection } from "@/stores/resources/resources-registry";
import {
  useResourceMonitorStore,
  type ResourceSortOption,
} from "@/stores/resources/resource-monitor-store";
import { common, useAppearance } from "../../appearance";
import { confirmDestructive } from "../../settings/controls";
import { ShellOutput } from "../../tools/terminal";
import { useBar } from "../bar";
import { AppText, haptic, PrimaryButton, Symbol } from "../controls";
import { useDrawerData } from "../drawer-data";
import { useNavigator } from "../navigator";
import { LineRow, Readings, type Act } from "./LineRow";
import {
  monitorParts,
  OTHER,
  type Line,
  type Part,
  type Place,
  type Target,
} from "./model";
import { Summary } from "./Summary";

const sorts: readonly { value: ResourceSortOption; title: string }[] = [
  { value: "memory", title: "Memory" },
  { value: "cpu", title: "CPU" },
  { value: "name", title: "Name" },
  { value: "tab", title: "Task list" },
];

function toggled(keys: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(keys);
  if (!next.delete(key)) next.add(key);
  return next;
}
const NONE: ReadonlySet<string> = new Set();

export function Processes({
  reading,
  hostId,
  chats,
  picker,
  end,
}: {
  reading: GlobalResourceProjection;
  hostId: string;
  /** Titles by `chatKey`. */
  chats: ReadonlyMap<string, string>;
  picker: ReactNode;
  /** Null where nothing can be ended, as in the sample. */
  end: ((targets: readonly Target[]) => Promise<void>) | null;
}) {
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const go = useNavigator();
  const sort = useResourceMonitorStore((state) => state.sortOption);
  const setSort = useResourceMonitorStore((state) => state.setSortOption);
  const { tasks } = useDrawerData();
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(NONE);
  /** Null outside of selecting. */
  const [picked, pick] = useState<ReadonlySet<string> | null>(null);
  const [busy, setBusy] = useState(false);

  const names = useMemo(
    () => ({
      tasks: new Map(tasks.map(({ row }) => [row.id, row.title])),
      chats,
    }),
    [tasks, chats],
  );
  const parts = useMemo(
    () => monitorParts({ reading, hostId, names, sort, search, open }),
    [reading, hostId, names, sort, search, open],
  );
  const lines = useMemo(() => parts.flatMap((part) => part.data), [parts]);
  // A process that ended by itself takes its tick with it.
  const chosen = lines.filter((line) => line.target && picked?.has(line.key));
  const all = lines.filter((line) => line.whole && line.target);
  const everything =
    all.length > 0 && all.every((line) => picked?.has(line.key));

  async function run(targets: readonly Target[]) {
    if (!end || busy) return;
    setBusy(true);
    await end(targets);
    setBusy(false);
  }
  function show(place: Place) {
    if (place.kind === "shell") {
      const { taskId, chatId, commandId } = place;
      go.push({
        title: "Shell output",
        render: () => (
          <ShellOutput
            taskId={taskId}
            chatId={chatId}
            commandId={commandId}
            hostId={place.hostId}
          />
        ),
      });
      return;
    }
    const task = {
      id: place.taskId,
      title: names.tasks.get(place.taskId) || "Task",
    };
    if (place.kind === "chat") go.openChatId(task, place.chatId, null);
    else go.openPanelScreen(task, "terminals");
  }
  const latest = useRef({ lines, picked, run, show });
  useLayoutEffect(() => {
    latest.current = { lines, picked, run, show };
  });
  // Rows keep these across readings and pass their key back.
  const act = useMemo((): Act => {
    const find = (key: string) =>
      latest.current.lines.find((line) => line.key === key);
    const fold = (key: string) => setOpen((old) => toggled(old, key));
    return {
      fold,
      press(key) {
        const line = find(key);
        if (!line) return;
        if (latest.current.picked) {
          if (!line.target) return;
          haptic("selection");
          pick((old) => old && toggled(old, key));
        } else if (line.place) latest.current.show(line.place);
        else if (line.fold !== "none") fold(key);
      },
      end(key) {
        const line = find(key);
        const target = line?.target;
        if (!target) return;
        confirmDestructive({
          ...question(line, target),
          onConfirm: () => void latest.current.run([target]),
        });
      },
    };
  }, []);

  useBar({
    title: !picked
      ? "Resources"
      : chosen.length
        ? `${chosen.length} selected`
        : "Select",
    left: picked ? [{ label: "Cancel", onPress: () => pick(null) }] : undefined,
    right: picked
      ? [
          {
            label: everything ? "Deselect All" : "Select All",
            disabled: !all.length,
            onPress: () =>
              pick(everything ? NONE : new Set(all.map((line) => line.key))),
          },
        ]
      : [
          {
            label: "Sort",
            symbol: "arrow.up.arrow.down",
            menu: sorts.map(({ value, title }) => ({
              title,
              selected: value === sort,
              onPress: () => setSort(value),
            })),
          },
          ...(end
            ? [
                {
                  label: "Select processes",
                  symbol: "checklist" as const,
                  disabled: !all.length,
                  onPress: () => pick(NONE),
                },
              ]
            : []),
        ],
    search: {
      placeholder: "Search",
      onChange(text) {
        setSearch(text);
        pick((old) => old && NONE);
      },
    },
  });

  const stops = chosen.filter((line) => line.target?.kind !== "kill").length;
  const kills = chosen.length - stops;
  return (
    <View style={common.fill}>
      <SectionList<Line, Part>
        style={common.fill}
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        sections={parts}
        keyExtractor={(line) => line.key}
        stickySectionHeadersEnabled
        ListHeaderComponent={
          <>
            {picker}
            <Summary reading={reading} />
          </>
        }
        ListEmptyComponent={
          <AppText kind="subhead" tone="muted" style={styles.empty}>
            {`Nothing matches “${search.trim()}”.`}
          </AppText>
        }
        renderSectionHeader={({ section }) => (
          <Heading
            part={section}
            scale={fontScale}
            onPress={
              section.key === OTHER &&
              (section.fold === "open" || section.fold === "closed")
                ? () => act.fold(OTHER)
                : null
            }
          />
        )}
        renderItem={({ item }) => (
          <LineRow
            line={item}
            scale={fontScale}
            selecting={picked !== null}
            selected={picked?.has(item.key) ?? false}
            endable={end !== null}
            act={act}
          />
        )}
        contentContainerStyle={{ paddingBottom: picked ? 16 : bottom + 16 }}
      />
      {picked && (
        <View
          style={[
            styles.bottom,
            {
              paddingBottom: Math.max(bottom, 12),
              borderColor: colors.border,
              backgroundColor: colors.sheet,
            },
          ]}
        >
          <PrimaryButton
            kind={kills || !stops ? "destructive" : "secondary"}
            label={
              [stops && `Stop ${stops}`, kills && `Kill ${kills}`]
                .filter(Boolean)
                .join(" · ") || "Kill"
            }
            disabled={!chosen.length}
            busy={busy}
            onPress={() => {
              const targets = chosen.flatMap(({ target }) => target ?? []);
              pick(null);
              void run(targets);
            }}
          />
        </View>
      )}
    </View>
  );
}

function question({ title }: Line, { kind }: Target) {
  const name = title.length > 80 ? `${title.slice(0, 80)}…` : title;
  if (kind === "kill")
    return {
      title: `Kill “${name}”?`,
      message: "This ends the process and everything it started.",
      action: "Kill",
    };
  return {
    title: `Stop “${name}”?`,
    message:
      kind === "shell"
        ? "Its output is kept, and it can be started again."
        : "This ends what is running in it.",
    action: "Stop",
  };
}

function Heading({
  part,
  scale,
  onPress,
}: {
  part: Part;
  scale: number;
  /** Null when the part does not fold. */
  onPress: (() => void) | null;
}) {
  const { colors } = useAppearance();
  const { title, note, cpu, memory, fold } = part;
  const look = [styles.heading, { backgroundColor: colors.sheet }];
  const words = (
    <>
      <View style={styles.headingWords}>
        <View style={styles.headingTitle}>
          <AppText kind="subhead" weight="600" numberOfLines={1}>
            {title}
          </AppText>
          {onPress && (
            <Symbol
              name={fold === "open" ? "chevron.down" : "chevron.right"}
              size={11}
              weight="semibold"
              color={colors.muted}
            />
          )}
        </View>
        {note && (
          <AppText kind="footnote" tone="muted">
            {note}
          </AppText>
        )}
      </View>
      <Readings cpu={cpu} memory={memory} scale={scale} strong />
    </>
  );
  return onPress ? (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: fold === "open" }}
      onPress={onPress}
      style={look}
    >
      {words}
    </Pressable>
  ) : (
    <View accessible accessibilityRole="header" style={look}>
      {words}
    </View>
  );
}

const styles = StyleSheet.create({
  heading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  headingWords: { flex: 1 },
  headingTitle: { flexDirection: "row", alignItems: "center", gap: 4 },
  empty: { textAlign: "center", paddingHorizontal: 32, paddingVertical: 32 },
  bottom: {
    paddingHorizontal: 16,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
