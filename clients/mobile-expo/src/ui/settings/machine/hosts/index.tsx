import { useEffect, useMemo, useState } from "react";
import { FlatList, RefreshControl, Text, View } from "react-native";
import {
  buildHostsListPresentation,
  formatHostsPageSubtitle,
  type HostsVirtualItem,
} from "@/components/settings/hosts/hosts-page-model";
import { hostOverviewTabForAnchor } from "@/components/settings/panels/host-overview.definitions";
import {
  useHostsPageStore,
  type HostPageTab,
  type HostsListSegment,
} from "@/stores/settings/hosts-page-store";
import { useAppearance } from "../../../appearance";
import {
  Group,
  Note,
  Page,
  Pending,
  Row,
  ScopeLine,
  Segments,
  useListProps,
} from "../../controls";
import {
  AnchorContext,
  useBarButtons,
  usePageSearch,
  useSettings,
  useWantedAnchor,
  type BarButton,
} from "../../frame";
import type { Environment } from "../../environments";
import { useFleet, useInventory, type Inventory } from "../inventory";
import type { HostBatchUpdateReceipt } from "../reference/batch-update";
import { RemoveOfflineSheet, removeOfflineTitle } from "../sandboxes/sheets";
import { AddHost } from "./add";
import { BatchProgress, BatchUpdate } from "./batch";
import { batchOf, highestTarget } from "./batch-plan";
import { HostPage } from "./host";
import { ListCard } from "./list-card";
import { useOpenHost } from "./open";
import { HostRow } from "./parts";

const NO_BUTTONS: readonly BarButton[] = [];
const SEGMENTS: readonly HostsListSegment[] = ["computers", "sandboxes"];

interface Named {
  readonly hostId: string;
  readonly name: string;
}

/** The host whose page is the whole section: a Local computer, or the only one. */
function soleHost(
  selected: Environment | null,
  { envHosts, stillLocalHosts, state }: Inventory,
): Named | null {
  if (selected?.kind === "local")
    return { hostId: selected.id, name: selected.label };
  const [first, ...others] = [...envHosts, ...stillLocalHosts];
  return state === "ready" && first !== undefined && others.length === 0
    ? first
    : null;
}

export function HostsPanel() {
  const { environments, present } = useSettings();
  const inventory = useInventory(environments.pick);
  const openHost = useOpenHost();
  const { selected } = environments;
  const sole = soleHost(selected, inventory);
  const tab = useLanding(inventory, sole);
  const mayAdd =
    selected?.kind === "personal" ||
    (selected?.kind === "team" &&
      selected.role !== null &&
      selected.role !== "viewer");
  const add: BarButton = {
    label: "Add a host",
    symbol: "plus",
    disabled: !mayAdd,
    menu: null,
    onPress: () =>
      present({
        title: "Add a host",
        detents: [1],
        body: <AddHost onOpen={openHost} />,
      }),
  };
  const bar = selected?.kind === "local" ? [] : [add];
  return sole === null ? (
    <HostsList inventory={inventory} mayEdit={mayAdd} bar={bar} />
  ) : (
    <HostPage
      key={sole.hostId}
      hostId={sole.hostId}
      name={sole.name}
      tab={tab}
      bar={bar}
    />
  );
}

/**
 * The tab a search result or another section asked for. Over a list it opens
 * the host asked for, or the connected computer; a sole host takes it itself.
 */
function useLanding(inventory: Inventory, sole: Named | null): HostPageTab {
  const { push, remote, hostName } = useSettings();
  const anchor = useWantedAnchor();
  const anchored = hostOverviewTabForAnchor(anchor);
  const reveal = useHostsPageStore((state) => state.reveal);
  const asked = useHostsPageStore((state) => state.tab);
  const [landed, setLanded] = useState(false);
  const tab = reveal !== null ? asked : (anchored ?? "overview");
  const wanted =
    reveal?.hostId ??
    (anchored === null || landed ? null : (remote?.hostId ?? null));
  useEffect(() => {
    if (wanted === null || (sole === null && inventory.state !== "ready"))
      return;
    setLanded(true);
    useHostsPageStore.setState({ reveal: null });
    if (sole?.hostId === wanted) return;
    const name =
      [...inventory.envHosts, ...inventory.stillLocalHosts].find(
        (host) => host.hostId === wanted,
      )?.name ?? hostName;
    push({
      title: name,
      body: (
        <AnchorContext.Provider value={anchor}>
          <HostPage hostId={wanted} name={name} tab={tab} bar={NO_BUTTONS} />
        </AnchorContext.Provider>
      ),
    });
  }, [wanted, sole, inventory, hostName, push, tab, anchor]);
  return tab;
}

function HostsList({
  inventory,
  mayEdit,
  bar,
}: {
  inventory: Inventory;
  mayEdit: boolean;
  bar: readonly BarButton[];
}) {
  const { environments, present } = useSettings();
  const { colors } = useAppearance();
  const list = useListProps();
  const store = useHostsPageStore();
  const openHost = useOpenHost();
  const [refreshing, setRefreshing] = useState(false);
  const [receipt, setReceipt] = useState<HostBatchUpdateReceipt | null>(null);
  const { envHosts, stillLocalHosts, summaryByHostId } = inventory;
  const envName = environments.selected?.label ?? "";
  const presentation = useMemo(
    () =>
      buildHostsListPresentation({
        envName,
        envHosts,
        stillLocalHosts,
        summaryByHostId,
        query: store.query,
        differs: store.differs,
        hostFilter: store.hostFilter,
        hostFilterLabel: store.hostFilterLabel,
        stickHostId: null,
        listSegment: store.listSegment,
        suspendedExpanded: store.suspendedExpanded,
        offlineShown: store.offlineShown,
        localOfflineShown: store.localOfflineShown,
      }),
    [
      envName,
      envHosts,
      stillLocalHosts,
      summaryByHostId,
      store.query,
      store.differs,
      store.hostFilter,
      store.hostFilterLabel,
      store.listSegment,
      store.suspendedExpanded,
      store.offlineShown,
      store.localOfflineShown,
    ],
  );
  usePageSearch("Search hosts", store.setQuery);
  useEffect(() => () => useHostsPageStore.getState().setQuery(""), []);

  const { queue } = useFleet();
  useEffect(() => {
    const ids = presentation.settableFilteredHostIds;
    queue.set(
      envHosts
        .filter(({ hostId }) => ids.includes(hostId))
        .toSorted((a, b) => ids.indexOf(a.hostId) - ids.indexOf(b.hostId))
        .map(({ hostId, displayLabel }) => ({ hostId, name: displayLabel })),
    );
  }, [queue, envHosts, presentation.settableFilteredHostIds]);
  useEffect(() => () => queue.set([]), [queue]);

  const updatable = (presentation.filteredRows ?? envHosts).filter(
    (host) => host.canUpdate && !host.isStillLocal,
  );
  const version = highestTarget(
    updatable,
    presentation.isFiltered ? null : inventory.latestVersion,
  );
  const update = () => {
    const batch = batchOf(updatable, version ?? "");
    present({
      title: batch.title,
      detents: [0.6, 1],
      body: <BatchUpdate batch={batch} onDone={setReceipt} />,
    });
  };
  useBarButtons("right", bar);

  if (inventory.state !== "ready")
    return (
      <Page refresh={inventory.refresh}>
        <Pending
          label="hosts"
          reading={{
            failed: inventory.state === "failed",
            refresh: async () => {
              await inventory.refresh();
            },
          }}
        />
      </Page>
    );

  const { virtualItems } = presentation;
  const inCard = (item: HostsVirtualItem | undefined) =>
    item !== undefined && item.kind !== "heading" && item.kind !== "empty";
  return (
    <FlatList
      {...list}
      data={virtualItems}
      keyExtractor={({ key }) => key}
      refreshControl={
        <RefreshControl
          tintColor={colors.muted}
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            void inventory.refresh().finally(() => setRefreshing(false));
          }}
        />
      }
      ListHeaderComponent={
        <View style={{ gap: 16, paddingBottom: 8 }}>
          <ScopeLine />
          <Note>
            {formatHostsPageSubtitle({
              isLocalPick: false,
              envName,
              envHosts,
              canEdit: mayEdit,
            })}
          </Note>
          {inventory.stale && (
            <Group>
              <Row
                label="Couldn’t refresh hosts."
                detail="Try again"
                symbol="arrow.clockwise"
                chevron={false}
                onPress={() => void inventory.refresh()}
              />
            </Group>
          )}
          {receipt !== null && (
            <BatchProgress receipt={receipt} hosts={envHosts} />
          )}
          {((version !== null && updatable.length >= 2) ||
            presentation.differsButtonVisible) && (
            <Group>
              {version !== null && updatable.length >= 2 && (
                <Row
                  label={`Update ${updatable.length} hosts`}
                  symbol="arrow.up.circle"
                  disabled={!mayEdit}
                  onPress={update}
                />
              )}
              {presentation.differsButtonVisible && (
                <Row
                  label={`Differs from ${envName}`}
                  value={String(presentation.totalDiffersCount)}
                  symbol="line.3.horizontal.decrease"
                  chevron={false}
                  checked={store.differs}
                  onPress={store.toggleDiffers}
                />
              )}
            </Group>
          )}
          {presentation.segmentToggleVisible && (
            <Segments
              label="Host kinds"
              options={SEGMENTS}
              value={store.listSegment}
              onChange={store.selectListSegment}
              display={(segment) =>
                segment === "computers"
                  ? `Computers ${presentation.computersCount}`
                  : `Sandboxes ${presentation.sandboxesCount}`
              }
            />
          )}
        </View>
      }
      renderItem={({ item, index }) =>
        inCard(item) ? (
          <ListCard
            first={!inCard(virtualItems[index - 1])}
            last={!inCard(virtualItems[index + 1])}
          >
            <Item
              item={item}
              onOpen={(hostId, name) => openHost(hostId, name, null)}
              onRemoveOffline={() =>
                present({
                  title: removeOfflineTitle(
                    presentation.removableOfflineSandboxes,
                  ),
                  detents: [0.6, 1],
                  body: (
                    <RemoveOfflineSheet
                      targets={presentation.removableOfflineSandboxes}
                    />
                  ),
                })
              }
            />
          </ListCard>
        ) : item.kind === "heading" ? (
          <Heading item={item} onShowAll={store.clearHostFilter} />
        ) : item.kind === "empty" ? (
          <Note>{item.message}</Note>
        ) : null
      }
    />
  );
}

function Heading({
  item,
  onShowAll,
}: {
  item: Extract<HostsVirtualItem, { kind: "heading" }>;
  onShowAll: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <View
      style={{
        flexDirection: "row",
        justifyContent: "space-between",
        paddingHorizontal: 16,
        paddingTop: 18,
        paddingBottom: 7,
      }}
    >
      <Text
        accessibilityRole="header"
        style={{ color: colors.muted, fontSize: 15, fontWeight: "600" }}
      >
        {[item.title, item.countText].filter(Boolean).join(" · ")}
      </Text>
      {item.showAllTotal !== null && (
        <Text
          accessibilityRole="button"
          onPress={onShowAll}
          style={{ color: colors.text, fontSize: 15, fontWeight: "600" }}
        >
          {`Show all ${item.showAllTotal}`}
        </Text>
      )}
    </View>
  );
}

function Item({
  item,
  onOpen,
  onRemoveOffline,
}: {
  item: HostsVirtualItem;
  onOpen: (hostId: string, name: string) => void;
  onRemoveOffline: () => void;
}) {
  const store = useHostsPageStore.getState();
  const more = (label: string, onPress: () => void) => (
    <Row
      label={label}
      symbol="chevron.down"
      chevron={false}
      onPress={onPress}
    />
  );
  switch (item.kind) {
    case "host":
      return (
        <HostRow
          host={item.host}
          status={
            [item.rightStatusOverride, item.sublabel]
              .filter((part) => part !== null)
              .join(" · ") || null
          }
          onPress={() => onOpen(item.host.hostId, item.host.name)}
        />
      );
    case "more-suspended":
      return more(`${item.hiddenCount} more`, store.expandSuspended);
    case "more-offline-sandboxes":
      return more(item.label, () => store.showMoreOffline(0));
    case "more-local-offline":
      return more(`${item.hiddenCount} offline`, store.showLocalOffline);
    case "remove-offline-sandboxes":
      return (
        <Row
          label={`Remove ${item.count} offline ${item.count === 1 ? "sandbox" : "sandboxes"}…`}
          symbol="trash"
          destructive
          onPress={onRemoveOffline}
        />
      );
    case "heading":
    case "empty":
      return null;
  }
}
