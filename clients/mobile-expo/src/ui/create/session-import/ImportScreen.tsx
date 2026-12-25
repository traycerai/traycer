import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type ListRenderItem,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  buildSessionImportSubmission,
  buildSessionImportView,
  importedCountNoun,
  selectionStateFor,
  sessionImportProviderFailureLead,
  sessionImportScanWindowLabel,
  SESSION_IMPORT_DEFAULT_SCAN_WINDOW,
  SESSION_IMPORT_SCAN_WINDOW_OPTIONS,
  type SessionImportGroupSelectionState,
  type SessionImportGroupView,
  type SessionImportRowView,
  type SessionImportWizardAction,
  type SessionImportWizardState,
  type SessionImportWizardView,
} from "@/components/session-import/session-import-model";
import {
  sessionImportRunFor,
  useSessionImportRun,
  useSessionImportRunStore,
} from "@/stores/session-import/session-import-run-store";
import { useFeatureAnnouncementsStore } from "@/stores/settings/feature-announcements-store";
import type { ComputerClient } from "../../../client";
import { useAppearance } from "../../appearance";
import { ProviderMark } from "../../chat/pickers/ProviderMark";
import {
  age,
  AppText,
  Chip,
  EmptyState,
  haptic,
  PrimaryButton,
  SkeletonRows,
  Symbol,
  toast,
} from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator, type Navigator } from "../../shell/navigator";
import { request, type Remote } from "../creation";
import { useStreamSupport } from "../stream-support";
import { attachImport, startImport, watchImport } from "./run";
import { RunView } from "./RunView";
import { useScan } from "./use-scan";

/** Brings work started in other coding agents on this computer in as tasks. */
export function openSessionImport(
  navigator: Navigator,
  computer: ComputerClient,
) {
  navigator.push({
    title: "Import your work",
    render: () => <ImportScreen computer={computer} />,
  });
}

/** False only when the computer has said it cannot import sessions. */
export function useCanImport(remote: Remote | null): boolean {
  return useStreamSupport(remote, "sessionImport.scan") !== "unsupported";
}

function ImportScreen({ computer }: { computer: ComputerClient }) {
  const { remote, name } = computer;
  const hostId = remote?.hostId ?? null;
  const { status } = useSessionImportRun(hostId);
  const supported = useCanImport(remote);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (hostId === null) return;
    useFeatureAnnouncementsStore.getState().consume("session-import");
    // Last time's result is over: opening this again is a new look.
    const store = useSessionImportRunStore.getState();
    const last = sessionImportRunFor(store, hostId).status;
    if (last === "complete" || last === "error") store.reset(hostId);
    setReady(true);
    return watchImport(hostId);
  }, [hostId]);
  if (remote === null)
    return (
      <EmptyState
        symbol="square.and.arrow.down"
        title="Nothing to import"
        detail="Sample computers hold no sessions."
      />
    );
  if (!supported)
    return (
      <EmptyState
        symbol="arrow.down.circle"
        title={`${name} can't import sessions`}
        detail="Update this host to import your work."
      />
    );
  if (!ready) return null;
  return status === "idle" ? (
    <Sessions computer={computer} remote={remote} />
  ) : (
    <RunView hostId={remote.hostId} />
  );
}

/** Whether another import is running there. Nothing may start until it is known. */
function useIdle(computer: ComputerClient, remote: Remote) {
  const [answer, setAnswer] = useState<"asking" | "idle" | "failed">("asking");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void request(remote, "sessionImport.status", {}).then(
      ({ active }) => {
        if (!current) return;
        if (active === null) setAnswer("idle");
        else attachImport(computer, active, () => setAttempt((n) => n + 1));
      },
      () => {
        if (current) setAnswer("failed");
      },
    );
    return () => {
      current = false;
    };
  }, [computer, remote, attempt]);
  const retry = useCallback(() => {
    setAnswer("asking");
    setAttempt((n) => n + 1);
  }, []);
  return { answer, retry };
}

type Item =
  | { readonly kind: "group"; readonly group: SessionImportGroupView }
  | {
      readonly kind: "session";
      readonly row: SessionImportRowView;
      readonly folder: boolean;
    };
type Dispatch = (action: SessionImportWizardAction) => void;

function keyOf(item: Item) {
  return item.kind === "group"
    ? `group:${item.group.groupKey}`
    : item.row.selectionKey;
}

function Sessions({
  computer,
  remote,
}: {
  computer: ComputerClient;
  remote: Remote;
}) {
  const navigator = useNavigator();
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const { state, dispatch } = useScan(remote, true);
  const { answer, retry } = useIdle(computer, remote);
  const [byProject, setByProject] = useState(true);
  // A letter or a tick shows at once; the list follows.
  const settled = useDeferredValue(state);
  const view = useMemo(() => buildSessionImportView(settled), [settled]);
  const items = useMemo<readonly Item[]>(
    () =>
      byProject
        ? view.groups.flatMap((group): Item[] => [
            { kind: "group", group },
            ...(group.expanded
              ? group.rows.map((row): Item => ({
                  kind: "session",
                  row,
                  folder: group.missingFolder,
                }))
              : []),
          ])
        : view.groups
            .flatMap((group) => group.rows)
            .sort((a, b) => b.candidate.updatedAt - a.candidate.updatedAt)
            .map((row): Item => ({ kind: "session", row, folder: true })),
    [view, byProject],
  );
  const { scanWindow, showImported, importedSupport } = state;
  const narrowed =
    scanWindow !== SESSION_IMPORT_DEFAULT_SCAN_WINDOW ||
    showImported ||
    view.providers.some((provider) => !provider.enabled);
  useBar({
    title: "Import your work",
    search: {
      placeholder: "Search sessions or folders",
      onChange: (query) => dispatch({ kind: "queryChanged", query }),
      onCancel: () => dispatch({ kind: "queryChanged", query: "" }),
    },
    right: [
      {
        label: "Filters",
        symbol: "line.3.horizontal.decrease",
        badge: narrowed,
        menu: [
          {
            title: "Time range",
            inline: true,
            children: SESSION_IMPORT_SCAN_WINDOW_OPTIONS.map((option) => ({
              title: option.label,
              selected: option.window === scanWindow,
              onPress: () =>
                dispatch({ kind: "windowChanged", window: option.window }),
            })),
          },
          {
            title: "Show",
            inline: true,
            children: [
              {
                title: "Show imported",
                subtitle:
                  importedSupport === "unsupported"
                    ? "Update this host to view imported sessions"
                    : undefined,
                selected: showImported && importedSupport === "supported",
                disabled: importedSupport !== "supported",
                onPress: () =>
                  dispatch({
                    kind: "showImportedChanged",
                    showImported: !showImported,
                  }),
              },
              {
                title: "Group by project",
                selected: byProject,
                onPress: () => setByProject((on) => !on),
              },
            ],
          },
        ],
      },
    ],
  });

  const open = useCallback(
    ({ candidate, title }: OpenedSession) => {
      const target = candidate.state;
      if (target.kind !== "already_in_traycer") return;
      const { epicId, chatId } = target;
      void request(remote, "epic.getChatRunSettings", { epicId, chatId }).then(
        ({ settings }) => {
          if (settings === null)
            toast({
              message: "This imported task is no longer available.",
              tone: "error",
            });
          else
            navigator.openChat(
              { id: epicId, title },
              { id: chatId, title, remoteHostId: remote.hostId },
              null,
            );
        },
        () => toast({ message: "Couldn't open imported task.", tone: "error" }),
      );
    },
    [remote, navigator],
  );
  const draw = useCallback<ListRenderItem<Item>>(
    ({ item }) => {
      if (item.kind === "session")
        return (
          <SessionRow
            {...item.row}
            folder={item.folder}
            dispatch={dispatch}
            onOpen={open}
          />
        );
      const { rows: _rows, ...group } = item.group;
      return <GroupRow {...group} dispatch={dispatch} />;
    },
    [dispatch, open],
  );
  const count = view.selectedCount;
  return (
    <View style={styles.fill}>
      <FlatList
        data={items}
        keyExtractor={keyOf}
        renderItem={draw}
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        initialNumToRender={16}
        windowSize={7}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          <Head state={state} view={view} dispatch={dispatch} />
        }
        ListEmptyComponent={
          state.phase === "scanning" ? (
            <SkeletonRows count={6} />
          ) : (
            <Nothing state={state} view={view} dispatch={dispatch} />
          )
        }
        ListFooterComponent={
          state.phase === "scanning" ? (
            <AppText kind="footnote" tone="muted" style={styles.scanning}>
              Finding sessions…
              {view.totalSessions > 0
                ? ` ${view.totalSessions.toLocaleString()} found`
                : ""}
            </AppText>
          ) : undefined
        }
      />
      <View
        style={[
          styles.foot,
          { borderColor: colors.border, paddingBottom: Math.max(bottom, 12) },
        ]}
      >
        {answer === "failed" && (
          <View style={styles.failed}>
            <AppText kind="footnote" tone="notice" style={styles.fill}>
              Couldn’t check for an active import.
            </AppText>
            <Chip label="Try again" onPress={retry} />
          </View>
        )}
        <PrimaryButton
          label={`Import ${count.toLocaleString()} ${importedCountNoun(count)}`}
          busy={answer === "asking" && count > 0}
          disabled={answer !== "idle" || count === 0}
          onPress={() => {
            haptic("tap");
            startImport(computer, buildSessionImportSubmission(state));
          }}
        />
      </View>
    </View>
  );
}

function Head({
  state,
  view,
  dispatch,
}: {
  state: SessionImportWizardState;
  view: SessionImportWizardView;
  dispatch: Dispatch;
}) {
  const { colors } = useAppearance();
  const { providers, visibleSelectionKeys, selectedCount } = view;
  const outside = selectedCount - view.visibleSelectedCount;
  const all = selectionStateFor(
    visibleSelectionKeys.length,
    view.visibleSelectedCount,
  );
  return (
    <View style={styles.head}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.providers}
      >
        {providers.map(({ harness, name, count, enabled }) => (
          <Pressable
            key={harness}
            accessibilityRole="switch"
            accessibilityState={{ checked: enabled }}
            accessibilityLabel={`${name}, ${count} ${importedCountNoun(count)}`}
            hitSlop={{ top: 6, bottom: 6 }}
            onPress={() => {
              haptic("selection");
              dispatch({ kind: "providerScopeToggled", harness });
            }}
            style={[
              styles.provider,
              { backgroundColor: colors.fill },
              !enabled && styles.off,
            ]}
          >
            <ProviderMark id={harness} size={15} />
            <AppText kind="footnote">
              {name}
              {count > 0 || state.phase !== "scanning"
                ? ` ${count.toLocaleString()}`
                : ""}
            </AppText>
          </Pressable>
        ))}
      </ScrollView>
      {state.scanErrorDetail !== null && (
        <AppText kind="footnote" tone="notice" accessibilityRole="alert">
          Scan interrupted. {state.scanErrorDetail}
        </AppText>
      )}
      {state.providerFailures.map((failure) => (
        <AppText
          key={failure.harness}
          kind="footnote"
          tone="notice"
          accessibilityRole="alert"
        >
          {sessionImportProviderFailureLead(providers, failure.harness)}{" "}
          {failure.detail}
        </AppText>
      ))}
      {visibleSelectionKeys.length > 0 && (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityLabel="Select all available sessions shown"
          accessibilityState={{
            checked: all === "partial" ? "mixed" : all === "all",
          }}
          onPress={() => {
            haptic("selection");
            dispatch({
              kind: "visibleSelectionSet",
              selectionKeys: visibleSelectionKeys,
              selected: all !== "all",
            });
          }}
          style={styles.all}
        >
          <Tick state={all} disabled={false} />
          <AppText kind="footnote" tone="muted">
            {selectedCount.toLocaleString()} {importedCountNoun(selectedCount)}{" "}
            selected
            {outside > 0 ? ` · ${outside} outside this view` : ""}
          </AppText>
        </Pressable>
      )}
    </View>
  );
}

function Tick({
  state,
  disabled,
}: {
  state: SessionImportGroupSelectionState;
  disabled: boolean;
}) {
  const { colors } = useAppearance();
  return (
    <Symbol
      name={
        state === "all"
          ? "checkmark.circle.fill"
          : state === "partial"
            ? "minus.circle.fill"
            : "circle"
      }
      size={21}
      color={state === "none" || disabled ? colors.muted : colors.accent}
    />
  );
}

/** A new view makes new rows, so both rows compare what is in them. */
const GroupRow = memo(function GroupRow({
  dispatch,
  groupKey,
  name,
  path,
  expanded,
  totalCount,
  selectableCount,
  selectedCount,
  selectionState,
}: Omit<SessionImportGroupView, "rows"> & { dispatch: Dispatch }) {
  const { colors } = useAppearance();
  const selected = `${selectedCount} of ${selectableCount} selected`;
  return (
    <View style={[styles.row, { backgroundColor: colors.row }]}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={`${name}: ${selectableCount === 0 ? "All imported" : selected}`}
        accessibilityState={{
          checked:
            selectionState === "partial" ? "mixed" : selectionState === "all",
          disabled: selectableCount === 0,
        }}
        disabled={selectableCount === 0}
        hitSlop={8}
        onPress={() => {
          haptic("selection");
          dispatch({
            kind: "groupSelectionSet",
            groupKey,
            selected: selectionState !== "all",
          });
        }}
        style={selectableCount === 0 && styles.hidden}
      >
        <Tick state={selectionState} disabled={false} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${name}, ${totalCount} ${importedCountNoun(totalCount)}`}
        onPress={() => dispatch({ kind: "groupExpansionToggled", groupKey })}
        style={styles.open}
      >
        <View style={styles.fill}>
          <AppText kind="headline" numberOfLines={1}>
            {name}
          </AppText>
          <AppText kind="footnote" tone="muted" numberOfLines={1}>
            {path}
          </AppText>
        </View>
        <AppText kind="footnote" tone="muted">
          {totalCount.toLocaleString()}
        </AppText>
        <Symbol
          name={expanded ? "chevron.down" : "chevron.right"}
          size={13}
          color={colors.muted}
        />
      </Pressable>
    </View>
  );
});

type OpenedSession = Pick<SessionImportRowView, "candidate" | "title">;

const SessionRow = memo(function SessionRow({
  candidate,
  title,
  folderPath,
  selected,
  selectable,
  selectionKey,
  unavailableLabel,
  unavailableDetail,
  folder,
  dispatch,
  onOpen,
}: SessionImportRowView & {
  folder: boolean;
  dispatch: Dispatch;
  onOpen: (session: OpenedSession) => void;
}) {
  const { colors } = useAppearance();
  const imported = candidate.state.kind === "already_in_traycer";
  const detail = [
    folder ? folderPath : null,
    imported ? "Imported" : unavailableLabel,
    unavailableDetail,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Pressable
      accessibilityRole={imported ? "button" : "checkbox"}
      accessibilityLabel={imported ? `Open task: ${title}` : title}
      accessibilityHint={detail || undefined}
      accessibilityState={
        imported ? {} : { checked: selected, disabled: !selectable }
      }
      disabled={!imported && !selectable}
      onPress={() => {
        haptic("selection");
        if (imported) onOpen({ candidate, title });
        else dispatch({ kind: "sessionToggled", selectionKey });
      }}
      style={({ pressed }) => [
        styles.row,
        pressed && { backgroundColor: colors.selected },
        !imported && !selectable && styles.off,
      ]}
    >
      {imported ? (
        <Symbol name="arrow.up.forward.app" size={21} color={colors.muted} />
      ) : (
        <Tick state={selected ? "all" : "none"} disabled={!selectable} />
      )}
      <ProviderMark id={candidate.harness} size={16} />
      <View style={styles.fill}>
        <AppText kind="body" numberOfLines={2}>
          {title}
        </AppText>
        {detail !== "" && (
          <AppText kind="footnote" tone="muted" numberOfLines={2}>
            {detail}
          </AppText>
        )}
      </View>
      <AppText kind="footnote" tone="muted">
        {age(candidate.updatedAt)}
      </AppText>
    </Pressable>
  );
});

function Nothing({
  state,
  view,
  dispatch,
}: {
  state: SessionImportWizardState;
  view: SessionImportWizardView;
  dispatch: Dispatch;
}) {
  const imported =
    view.hiddenImportedCount > 0 && state.importedSupport === "supported";
  return (
    <EmptyState
      symbol="tray"
      title={
        state.phase === "failed"
          ? "Couldn’t read session folders."
          : imported
            ? "All matching sessions are already imported."
            : view.totalSessions === 0
              ? state.scanWindow === null
                ? "No sessions found on this device."
                : `No sessions in the ${sessionImportScanWindowLabel(state.scanWindow).toLowerCase()}. Choose a longer time range.`
              : state.query.trim() !== ""
                ? "No matching sessions. Try another search."
                : "No sessions from the selected providers. Choose another provider."
      }
      action={
        imported
          ? {
              label: "Show imported",
              onPress: () =>
                dispatch({ kind: "showImportedChanged", showImported: true }),
            }
          : undefined
      }
    />
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  list: { paddingBottom: 16 },
  head: { gap: 8, paddingHorizontal: 16, paddingVertical: 8 },
  providers: { gap: 8 },
  provider: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 16,
    paddingHorizontal: 11,
    minHeight: 32,
  },
  off: { opacity: 0.4 },
  hidden: { opacity: 0 },
  all: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 40,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  open: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10 },
  scanning: { padding: 16 },
  foot: {
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  failed: { flexDirection: "row", alignItems: "center", gap: 8 },
});
