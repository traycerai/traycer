import { memo, useCallback, useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import {
  draftRowSourceChip,
  type DraftInventoryRow,
} from "@/lib/drafts/draft-inventory";
import { isPoolDraftRow, type PoolDraftRow } from "@/lib/drafts/pool-drafts";
import { useRelativeTimestamp } from "@/lib/relative-time";
import type { ComputerClient } from "../../../client";
import { useAppearance } from "../../appearance";
import {
  AppText,
  ContextMenu,
  EmptyState,
  SwipeRow,
  swipeAccessibility,
  toast,
  type MenuItem,
} from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator, type Navigator, useStage } from "../../shell/navigator";
import { CloudDraft, copyDraft } from "./CloudDraft";
import { deleteCloudDraft } from "./cloud";
import { DraftWords } from "./DraftWords";
import { openDraft } from "./open";
import { takePress } from "./press";
import { canDeleteDraft, deleteDraft, useDrafts, type DraftList } from "./rows";

/** Every draft on this account: new tasks and messages started in a chat. */
export function openDrafts(navigator: Navigator) {
  present(navigator, "all");
}

/** The other new tasks a person started writing. */
export function openStartDrafts(navigator: Navigator) {
  present(navigator, "start");
}

function present(navigator: Navigator, list: DraftList) {
  navigator.present({
    title: "Drafts",
    detents: "half",
    render: () => <Drafts list={list} />,
  });
}

interface Shown {
  readonly thisTask: boolean;
  readonly otherTasks: boolean;
  readonly newTasks: boolean;
}

function Drafts({ list }: { list: DraftList }) {
  const navigator = useNavigator();
  const { task, computer } = useStage();
  const taskId = task?.id ?? null;
  const rows = useDrafts(list);
  const [search, setSearch] = useState("");
  const [shown, setShown] = useState<Shown>({
    thisTask: true,
    otherTasks: true,
    newTasks: true,
  });
  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    return rows.filter(
      (row) =>
        (row.kind === "landing"
          ? shown.newTasks
          : row.epicId === taskId
            ? shown.thisTask
            : shown.otherTasks) &&
        (query === "" ||
          `${row.preview}\n${draftRowSourceChip(row, taskId, "all") ?? ""}`
            .toLowerCase()
            .includes(query)),
    );
  }, [rows, search, shown, taskId]);

  const only = (title: string, key: keyof Shown): MenuItem => ({
    title,
    selected: shown[key],
    onPress: () => setShown((now) => ({ ...now, [key]: !now[key] })),
  });
  const filtered =
    !shown.otherTasks ||
    !shown.newTasks ||
    (taskId !== null && !shown.thisTask);
  useBar({
    title: "Drafts",
    ...(list === "start"
      ? {}
      : {
          search: { placeholder: "Search drafts", onChange: setSearch },
          right: [
            {
              label: "Filter drafts",
              symbol: filtered
                ? "line.3.horizontal.decrease.circle.fill"
                : "line.3.horizontal.decrease.circle",
              menu: [
                ...(taskId === null ? [] : [only("This task", "thisTask")]),
                only("Other tasks", "otherTasks"),
                only("New tasks", "newTasks"),
              ],
            },
          ],
        }),
  });

  const open = useCallback(
    (row: DraftInventoryRow) => {
      if (isPoolDraftRow(row)) {
        const source = draftRowSourceChip(row, taskId, "all");
        navigator.push({
          title: source ?? "Draft",
          render: () => <CloudDraft row={row} source={source} />,
        });
        return;
      }
      if (row.kind === "landing") {
        openDraft(row.id);
        navigator.home();
        return;
      }
      const target = { id: row.epicId, title: row.epicTitle };
      if (row.kind === "chat") navigator.openChatId(target, row.chatId, null);
      else navigator.newChat(target, "bot");
    },
    [navigator, taskId],
  );
  const renderItem = useCallback(
    ({ item }: { item: DraftInventoryRow }) => (
      <Draft
        row={item}
        source={list === "all" ? draftRowSourceChip(item, taskId, "all") : null}
        computer={computer}
        onOpen={open}
      />
    ),
    [list, taskId, computer, open],
  );
  return (
    <FlatList
      data={visible}
      keyExtractor={(row) => row.id}
      renderItem={renderItem}
      contentInsetAdjustmentBehavior="automatic"
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      ListEmptyComponent={
        <EmptyState
          symbol="square.stack.3d.up"
          title={
            rows.length > 0
              ? "No drafts match"
              : list === "all"
                ? "No drafts yet"
                : "No drafts here yet"
          }
        />
      }
    />
  );
}

const Draft = memo(function Draft({
  row,
  source,
  computer,
  onOpen,
}: {
  row: DraftInventoryRow;
  source: string | null;
  computer: ComputerClient;
  onOpen: (row: DraftInventoryRow) => void;
}) {
  const { colors } = useAppearance();
  const age = useRelativeTimestamp(row.lastTouchedAt);
  const copy = {
    title: "Copy draft",
    symbol: "doc.on.doc" as const,
    onPress: () => copyDraft(row.content),
  };
  const remove = isPoolDraftRow(row)
    ? [deleting(() => deleteInCloud(row, computer))]
    : canDeleteDraft(row, computer)
      ? [deleting(() => deleteWithUndo(row, computer))]
      : [];
  return (
    <SwipeRow
      trailing={[
        { ...copy, title: "Copy" },
        ...remove.map((item) => ({ ...item, title: "Delete" })),
      ]}
    >
      <ContextMenu items={[copy, ...remove]}>
        <Pressable
          accessibilityRole="button"
          onPress={() => onOpen(row)}
          style={({ pressed }) => [
            styles.row,
            { backgroundColor: pressed ? colors.selected : colors.sheet },
          ]}
          {...swipeAccessibility([copy, ...remove])}
        >
          <DraftWords
            content={row.content}
            fallback={row.preview}
            lines={3}
            ink={null}
          />
          <View style={styles.about}>
            <AppText
              kind="footnote"
              tone="muted"
              numberOfLines={1}
              style={styles.source}
            >
              {[source, row.open ? "Open" : null].filter(Boolean).join(" · ")}
            </AppText>
            <AppText kind="footnote" tone="muted">
              {age}
            </AppText>
          </View>
        </Pressable>
      </ContextMenu>
    </SwipeRow>
  );
});

const deleting = (run: () => Promise<void>) => ({
  title: "Delete draft",
  symbol: "trash" as const,
  destructive: true,
  onPress: () => void run(),
});

/** The phone never held this draft, so there is no Undo. */
async function deleteInCloud(row: PoolDraftRow, computer: ComputerClient) {
  try {
    if (await deleteCloudDraft(computer, row)) toast({ message: "Deleted" });
  } catch {
    toast({ message: "Couldn’t delete the draft. Try again.", tone: "error" });
  }
}

async function deleteWithUndo(
  row: DraftInventoryRow,
  computer: ComputerClient,
) {
  const outcome = await deleteDraft(row, computer);
  if (!outcome.deleted) {
    if (outcome.busy === true)
      toast({
        message: "This draft is still saving. Delete it once it's done.",
      });
    else if (row.kind === "chat")
      toast({
        message: "Couldn’t verify this draft. It wasn’t deleted.",
        tone: "error",
      });
    return;
  }
  const { undo } = outcome;
  toast({
    message: "Deleted",
    ...(undo === null
      ? {}
      : {
          action: {
            label: "Undo",
            onPress: () =>
              void Promise.resolve(undo(takePress())).then((restored) => {
                if (!restored)
                  toast({
                    message: "Undo skipped. You typed something new here.",
                  });
              }),
          },
        }),
  });
}

const styles = StyleSheet.create({
  row: { paddingHorizontal: 20, paddingVertical: 12, gap: 4 },
  about: { flexDirection: "row", gap: 8 },
  source: { flex: 1 },
});
