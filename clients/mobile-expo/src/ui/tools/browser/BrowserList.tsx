import { browserSessionsRefusal } from "@traycer-clients/shared/platform/browser-view";
import type { BrowserTabDriver } from "@traycer/protocol/host/browser/contracts";
import { memo, useMemo, useRef, useState } from "react";
import { Pressable, SectionList, StyleSheet } from "react-native";
import { pickableHostOptions } from "@/components/settings/host-scope/host-option-model";
import {
  useBrowserSidebarTabRows,
  useBrowserTabRowLabels,
  type BrowserSidebarTabRow,
} from "@/components/epic-canvas/sidebar/use-browser-tab-rows";
import { noteClosedBrowserCatalogTab } from "@/hooks/browser/browser-catalog-closed-tabs";
import { browserTabHostname } from "@/lib/browser-view/browser-tab-display";
import { hostLabelAtSentenceStart } from "@/lib/host/host-name";
import { useBrowserPanelPreferences } from "@/stores/epics/browser-panel-store";
import type { ComputerClient } from "../../../client";
import type { Remote } from "../../../live/directory/rpc";
import { openTask } from "../../../live/directory/task";
import { useReadable } from "../../../live/directory/use-readable";
import { useAppearance } from "../../appearance";
import { HostPicker } from "../../create/computers/HostPicker";
import { useHosts } from "../../create/computers/placement";
import {
  AppText,
  EmptyState,
  haptic,
  IconButton,
  PrimaryButton,
  Row,
  SkeletonRows,
  Symbol,
  toast,
  type SwipeAction,
} from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator, useStage } from "../../shell/navigator";
import { useScreenActive } from "../../shell/stack";
import { ListRow } from "../ListRow";
import { browserCatalog } from "./catalog";
import { useChatTitles, useTabDriver, type ChatTitles } from "./drivers";
import { groupTabs, mergeSessions, type TabGroup } from "./rows";
import { onOwner, useBrowserSessions, useHeldSessions } from "./sessions";

export interface PickedTab {
  readonly hostId: string;
  readonly sessionId: string;
  readonly tabId: string;
}

interface ListProps {
  readonly computer: ComputerClient;
  readonly taskId: string;
  /** The tab behind this list, drawn as chosen. */
  readonly current:
    | (Omit<PickedTab, "tabId"> & {
        readonly tabId: string | null;
      })
    | null;
  readonly onOpen: (tab: PickedTab, title: string) => void;
  readonly onNew: (hostId: string) => void;
}

/** The task's browser tabs on every computer. */
export function BrowserList(props: ListProps) {
  const { remote } = props.computer;
  return remote === null ? (
    <EmptyState symbol="globe" title="No browsers yet." />
  ) : (
    <LiveList key={remote.hostId} {...props} remote={remote} />
  );
}

/** Asks which computer when the task's tabs can open on several. */
function useNewBrowser({
  computer,
  taskId,
  remote,
  onNew,
  everywhere,
}: ListProps & { remote: Remote; everywhere: boolean }) {
  const navigator = useNavigator();
  const { hosts } = useHosts(computer);
  const { rows } = useReadable(openTask(computer, taskId));
  return () => {
    if (!everywhere || pickableHostOptions(hosts, null).length < 2)
      return onNew(remote.hostId);
    let picked: string | null = null;
    navigator.present({
      title: "New browser on",
      detents: "half",
      render: () => (
        <HostPicker
          computer={computer}
          selected={null}
          inTask={new Set(rows.flatMap((row) => row.hostId ?? []))}
          wakes={null}
          onPick={(hostId) => {
            picked = hostId;
          }}
        />
      ),
      // The picker closes itself, so the tab opens once it is gone.
      onClose: () => {
        if (picked !== null) onNew(picked);
      },
    });
  };
}

function LiveList(props: ListProps & { remote: Remote }) {
  const { computer, taskId, remote, current, onOpen } = props;
  const active = useScreenActive();
  const catalog = browserCatalog(remote, taskId);
  const { status, scope, records } = useReadable(catalog);
  const { live, kept } = useBrowserSessions(remote, taskId, active);
  const held = useHeldSessions(taskId);
  const { hosts } = useHosts(computer);
  const chats = useChatTitles(computer, taskId);
  const { showOffline, collapsed, setShowOffline, setCollapsed } =
    useBrowserPanelPreferences(taskId);
  const [query, setQuery] = useState("");
  const [closing, setClosing] = useState<ReadonlySet<string>>(new Set());
  const sessions = useMemo(
    () => mergeSessions(scope === "cloud" ? records : [], held, kept),
    [scope, records, held, kept],
  );
  const rows = useBrowserSidebarTabRows(sessions);
  const { secondaryByKey } = useBrowserTabRowLabels(rows);
  const { groups, count, allHidden, hiddenMatches } = useMemo(
    () => groupTabs({ rows, hosts, showOffline, collapsed, query }),
    [rows, hosts, showOffline, collapsed, query],
  );
  const openNew = useNewBrowser({ ...props, everywhere: scope === "cloud" });
  useBar({
    search:
      count > 0
        ? { placeholder: "Search browsers…", onChange: setQuery }
        : undefined,
  });

  async function closeTab(row: BrowserSidebarTabRow) {
    const { session, tab, key, identity } = row;
    const { hostId, sessionId } = session;
    if (closing.has(key)) return;
    setClosing((held) => new Set(held).add(key));
    try {
      await onOwner(computer, hostId, taskId, (owner) =>
        owner.closeTab(sessionId, tab.tabId),
      );
      noteClosedBrowserCatalogTab(
        remote.userId,
        { epicId: taskId, hostId, sessionId },
        tab.tabId,
      );
      catalog.settle();
      catalog.refresh();
    } catch {
      toast({
        tone: "error",
        message: `Couldn't close ${identity.title}. Try again.`,
      });
    } finally {
      setClosing((held) => {
        const next = new Set(held);
        next.delete(key);
        return next;
      });
    }
  }
  // The rows keep one press each, so an update draws only what changed.
  const press = useRef({ onOpen, closeTab });
  press.current = { onOpen, closeTab };
  const [open] = useState(() => (row: BrowserSidebarTabRow) => {
    const { hostId, sessionId } = row.session;
    press.current.onOpen(
      { hostId, sessionId, tabId: row.tab.tabId },
      row.identity.title,
    );
  });
  const [close] = useState(
    () => (row: BrowserSidebarTabRow) => void press.current.closeTab(row),
  );

  const lifecycle = live?.lifecycle;
  const loading =
    count === 0 &&
    (status === "loading" ||
      (scope !== "inaccessible" &&
        kept === null &&
        (lifecycle === undefined ||
          lifecycle === "connecting" ||
          lifecycle === "live")));
  const failed =
    status === "error" ||
    (scope !== "cloud" && (lifecycle === "failed" || lifecycle === "closed"));
  function retry() {
    catalog.refresh();
    if (lifecycle === "failed" || lifecycle === "closed") live?.retry();
  }

  let empty = <EmptyState symbol="globe" title="No browsers yet." />;
  if (loading) empty = <SkeletonRows count={3} />;
  else if (failed)
    empty = (
      <EmptyState
        symbol="exclamationmark.triangle"
        title="Couldn't load browser tabs."
        action={{ label: "Retry", onPress: retry }}
      />
    );
  else if (lifecycle === "unsupported" && scope !== "cloud")
    empty = <EmptyState symbol="globe" title={browserSessionsRefusal(live)} />;
  else if (query.trim() || allHidden)
    empty = (
      <EmptyState
        symbol="globe"
        title={
          query.trim()
            ? "No matching browsers."
            : "Browsers on offline hosts are hidden."
        }
      />
    );

  return (
    <SectionList
      sections={groups}
      keyExtractor={(row) => row.key}
      extraData={closing}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      stickySectionHeadersEnabled={false}
      initialNumToRender={12}
      ListHeaderComponent={
        <>
          {scope !== "inaccessible" && lifecycle !== "unsupported" && (
            <Row
              symbol="plus"
              title="New browser"
              tone="accent"
              onPress={openNew}
            />
          )}
          {failed && count > 0 && (
            <Row
              symbol="exclamationmark.triangle"
              title="Couldn't load browser tabs."
              value="Retry"
              onPress={retry}
            />
          )}
        </>
      }
      ListEmptyComponent={empty}
      ListFooterComponent={
        hiddenMatches && groups.length === 0 ? (
          <PrimaryButton
            kind="secondary"
            label="Include offline hosts"
            style={styles.include}
            onPress={() => setShowOffline(true)}
          />
        ) : undefined
      }
      renderSectionHeader={({ section }) => (
        <GroupHeader group={section} onExpand={setCollapsed} />
      )}
      renderItem={({ item, section }) => (
        <TabRow
          row={item}
          detail={
            secondaryByKey.get(item.key) ??
            browserTabHostname(item.identity.url)
          }
          offline={section.offline}
          closing={closing.has(item.key) || item.tab.status === "closing"}
          selected={
            current !== null &&
            item.session.hostId === current.hostId &&
            item.session.sessionId === current.sessionId &&
            item.tab.tabId === current.tabId
          }
          taskId={taskId}
          chats={chats}
          onOpen={open}
          onClose={close}
        />
      )}
    />
  );
}

function GroupHeader({
  group,
  onExpand,
}: {
  group: TabGroup;
  onExpand: (hostId: string, collapsed: boolean) => void;
}) {
  const { colors } = useAppearance();
  const { hostId, offline, expanded, count } = group;
  const name = hostLabelAtSentenceStart(group.name);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      accessibilityLabel={`Browsers on ${group.name}, ${count} ${
        count === 1 ? "tab" : "tabs"
      }${offline ? ", offline" : ""}`}
      onPress={() => {
        haptic("selection");
        onExpand(hostId, expanded);
      }}
      style={styles.header}
    >
      <Symbol
        name={expanded ? "chevron.down" : "chevron.right"}
        size={11}
        weight="semibold"
        color={colors.muted}
      />
      <AppText
        kind="footnote"
        tone="muted"
        weight="600"
        numberOfLines={1}
        style={styles.grow}
      >
        {name}
      </AppText>
      <AppText kind="footnote" tone="muted">
        {offline ? `Offline · ${count}` : count}
      </AppText>
    </Pressable>
  );
}

const MARKS = {
  crashed: {
    symbol: "exclamationmark.triangle.fill",
    label: "Browser failed. Open to recover.",
  },
  dormant: { symbol: "moon", label: "Browser asleep" },
} as const;

const TabRow = memo(function TabRow({
  row,
  detail,
  offline,
  closing,
  selected,
  taskId,
  chats,
  onOpen,
  onClose,
}: {
  row: BrowserSidebarTabRow;
  detail: string | null;
  offline: boolean;
  closing: boolean;
  selected: boolean;
  taskId: string;
  chats: ChatTitles;
  onOpen: (row: BrowserSidebarTabRow) => void;
  onClose: (row: BrowserSidebarTabRow) => void;
}) {
  const { colors } = useAppearance();
  const { status, drivenBy } = row.tab;
  const { title } = row.identity;
  const mark =
    status === "crashed" || status === "dormant" ? MARKS[status] : null;
  const actions: SwipeAction[] =
    offline || closing
      ? []
      : [
          {
            title: "Close",
            symbol: "xmark",
            destructive: true,
            onPress: () => onClose(row),
          },
        ];
  return (
    <ListRow
      symbol={row.session.profile === "isolated" ? "theatermasks" : "globe"}
      title={title}
      detail={detail}
      note={closing ? "Closing" : (mark?.label ?? null)}
      actions={actions}
      off={offline || closing}
      busy={closing}
      selected={selected}
      onPress={() => onOpen(row)}
    >
      {status !== "crashed" && drivenBy.length > 0 ? (
        <DriverButton drivenBy={drivenBy} taskId={taskId} chats={chats} />
      ) : (
        mark && (
          <Symbol
            name={mark.symbol}
            size={15}
            color={status === "crashed" ? colors.error : colors.muted}
          />
        )
      )}
    </ListRow>
  );
});

function DriverButton({
  drivenBy,
  taskId,
  chats,
}: {
  drivenBy: readonly BrowserTabDriver[];
  taskId: string;
  chats: ChatTitles;
}) {
  const navigator = useNavigator();
  const { task } = useStage();
  const driver = useTabDriver(drivenBy, chats);
  if (driver === null) return null;
  return (
    <IconButton
      symbol="cpu"
      label={driver.label}
      tone="accent"
      size={16}
      onPress={() =>
        navigator.openChatId(
          task?.id === taskId ? task : { id: taskId, title: "" },
          driver.chat.id,
          null,
        )
      }
    />
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  include: { marginHorizontal: 16, marginTop: 12 },
  header: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 16,
  },
});
