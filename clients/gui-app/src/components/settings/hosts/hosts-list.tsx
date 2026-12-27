import "@/components/settings/environment/host-overrides.css";
import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ChevronDown,
  ChevronUp,
  CircleArrowUp,
  Laptop,
  Monitor,
  Search,
  Server,
  Trash2,
  X,
} from "lucide-react";
import type {
  HostListRowItem,
  HostsListPresentation,
  HostsVirtualItem,
} from "@/components/settings/hosts/hosts-page-model";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import type {
  HostsListFold,
  HostsListSegment,
} from "@/stores/settings/hosts-page-store";

const ROW_HEIGHT_ESTIMATE_PX = 36;
const VIRTUAL_OVERSCAN = 10;

export interface HostsListPaneProps {
  readonly presentation: HostsListPresentation;
  readonly selectedHostId: string | null;
  readonly query: string;
  readonly differs: boolean;
  readonly listSegment: HostsListSegment;
  readonly reveal: { readonly hostId: string; readonly at: number } | null;
  readonly onQueryChange: (query: string) => void;
  readonly onToggleDiffers: () => void;
  readonly onClearHostFilter: () => void;
  readonly onSelectListSegment: (segment: HostsListSegment) => void;
  readonly onSelectHost: (host: HostListRowItem) => void;
  readonly onExpandSuspended: () => void;
  readonly onShowMoreOffline: () => void;
  readonly onShowLocalOffline: () => void;
  readonly onFoldGroup: (group: HostsListFold) => void;
  readonly onOpenRemoveOffline: () => void;
}

export function HostsListPane(props: HostsListPaneProps): ReactNode {
  const { presentation } = props;
  const searchRef = useRef<HTMLInputElement>(null);
  const segments = [
    {
      value: "computers",
      label: "Computers",
      count: presentation.computersCount,
    },
    {
      value: "sandboxes",
      label: "Sandboxes",
      count: presentation.sandboxesCount,
    },
  ] as const;
  const showTopControls =
    presentation.searchVisible || presentation.differsButtonVisible;

  return (
    <div
      data-testid="hosts-list-pane"
      className="flex min-h-0 flex-1 flex-col gap-1.5 p-2"
    >
      {showTopControls ? (
        <div className="flex shrink-0 items-center gap-1.5">
          {presentation.searchVisible ? (
            <div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border/60 bg-foreground/5 px-2.5 text-ui-sm text-foreground focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/40">
              <Search
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <input
                ref={searchRef}
                type="text"
                value={props.query}
                onChange={(event) => props.onQueryChange(event.target.value)}
                inputMode="search"
                placeholder="Search hosts"
                aria-label="Search hosts"
                autoComplete="off"
                data-testid="hosts-search-input"
                className="min-w-0 flex-1 bg-transparent text-ui-sm text-foreground outline-none placeholder:text-muted-foreground"
              />
              {props.query.length > 0 ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  data-testid="hosts-search-clear"
                  onClick={() => {
                    searchRef.current?.focus();
                    props.onQueryChange("");
                  }}
                  className="inline-flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3" aria-hidden />
                </button>
              ) : null}
            </div>
          ) : null}
          {presentation.differsButtonVisible ? (
            <button
              type="button"
              aria-pressed={props.differs}
              data-testid="hosts-differs-toggle"
              onClick={props.onToggleDiffers}
              className={cn(
                "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-ui-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                props.differs
                  ? "border-primary/40 bg-primary/15 text-foreground"
                  : "border-border/60 bg-transparent text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
                !presentation.searchVisible && "w-full justify-between",
              )}
            >
              <span>Differs</span>
              <span
                data-testid="hosts-differs-count"
                data-host-override-count-badge=""
              >
                {presentation.totalDiffersCount}
              </span>
            </button>
          ) : null}
        </div>
      ) : null}

      {presentation.segmentToggleVisible ? (
        <Tabs
          value={props.listSegment}
          onValueChange={(segment) => {
            if (segment === "computers" || segment === "sandboxes") {
              props.onSelectListSegment(segment);
            }
          }}
          className="min-h-0 flex-1 gap-1.5"
        >
          <TabsList
            aria-label="Host kinds"
            data-testid="hosts-segment-toggle"
            size="sm"
            className="w-full shrink-0"
          >
            {segments.map(({ value, label, count }) => (
              <TabsTrigger
                key={value}
                value={value}
                data-testid={`hosts-segment-${value}`}
                className="min-w-0"
              >
                <span className="truncate">{label}</span>
                <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-foreground/10 px-1.5 text-micro font-semibold leading-none tabular-nums">
                  {count}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
          {segments.map(({ value }) => (
            <TabsContent
              key={value}
              value={value}
              className="flex min-h-0 flex-col"
            >
              {props.listSegment === value ? (
                <HostsVirtualList {...props} />
              ) : null}
            </TabsContent>
          ))}
        </Tabs>
      ) : (
        <HostsVirtualList {...props} />
      )}
    </div>
  );
}

function HostsVirtualList(props: HostsListPaneProps): ReactNode {
  const { presentation, reveal } = props;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrolledReveal = useRef<HostsListPaneProps["reveal"]>(null);

  const getItemKey = useCallback(
    (index: number) => presentation.virtualItems[index].key,
    [presentation.virtualItems],
  );

  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: presentation.virtualItems.length,
    getItemKey,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT_ESTIMATE_PX,
    overscan: VIRTUAL_OVERSCAN,
    // Seed an initial rect so unit/jsdom tests with 0px layout containers still
    // render the visible window and exercise real virtualizer rows & scrollToIndex.
    initialRect: { width: 280, height: 640 },
  });

  useEffect(() => {
    // The page keeps the request while filtered so it can open the right bucket on clear.
    if (reveal === null) return;
    if (presentation.isFiltered && reveal === scrolledReveal.current) return;
    const index = presentation.virtualItems.findIndex(
      (item) => item.kind === "host" && item.host.hostId === reveal.hostId,
    );
    if (index < 0) return;
    virtualizer.scrollToIndex(index, { align: "auto" });
    scrolledReveal.current = reveal;
  }, [presentation.isFiltered, presentation.virtualItems, reveal, virtualizer]);

  return (
    <div
      ref={scrollRef}
      data-testid="hosts-virtual-scroll"
      className="min-h-0 flex-1 overflow-y-auto"
    >
      <div
        className="relative w-full"
        style={{
          height: `${virtualizer.getTotalSize()}px`,
        }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const entry = presentation.virtualItems[virtualRow.index];
          return (
            <div
              key={entry.key}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              className="absolute top-0 left-0 w-full"
              style={{
                transform: `translateY(${virtualRow.start}px)`,
              }}
            >
              <HostsVirtualRowView
                item={entry}
                selectedHostId={props.selectedHostId}
                onClearHostFilter={props.onClearHostFilter}
                onSelectHost={props.onSelectHost}
                onExpandSuspended={props.onExpandSuspended}
                onShowMoreOffline={props.onShowMoreOffline}
                onShowLocalOffline={props.onShowLocalOffline}
                onFoldGroup={props.onFoldGroup}
                onOpenRemoveOffline={props.onOpenRemoveOffline}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function focusShowOfflineSandboxes(from: HTMLElement): void {
  from
    .closest("[data-testid=hosts-virtual-scroll]")
    ?.querySelector<HTMLElement>("[data-testid=hosts-more-offline-sandboxes]")
    ?.focus();
}

function HostsVirtualRowView(props: {
  readonly item: HostsVirtualItem;
  readonly selectedHostId: string | null;
  readonly onClearHostFilter: () => void;
  readonly onSelectHost: (host: HostListRowItem) => void;
  readonly onExpandSuspended: () => void;
  readonly onShowMoreOffline: () => void;
  readonly onShowLocalOffline: () => void;
  readonly onFoldGroup: (group: HostsListFold) => void;
  readonly onOpenRemoveOffline: () => void;
}): ReactNode {
  const { item } = props;
  switch (item.kind) {
    case "heading":
      return (
        <div className="flex min-w-0 items-center gap-1.5 px-2 pt-2.5 pb-1 text-ui-xs font-semibold tracking-wide text-muted-foreground/80 uppercase">
          <span className="min-w-0 truncate">{item.title}</span>
          {item.countText.length > 0 ? (
            <span className="shrink-0 font-medium normal-case tracking-normal">
              {`· ${item.countText}`}
            </span>
          ) : null}
          {item.showAllTotal !== null ? (
            <button
              type="button"
              data-testid="hosts-filter-show-all"
              onClick={props.onClearHostFilter}
              className="ml-auto shrink-0 font-semibold text-primary normal-case tracking-normal hover:underline"
            >
              {`Show all ${item.showAllTotal}`}
            </button>
          ) : null}
        </div>
      );
    case "host":
      return (
        <HostRowButton
          host={item.host}
          selected={props.selectedHostId === item.host.hostId}
          rightStatusOverride={item.rightStatusOverride}
          sublabel={item.sublabel}
          onSelect={() => props.onSelectHost(item.host)}
        />
      );
    case "more-suspended":
      return (
        <button
          type="button"
          data-testid="hosts-more-suspended"
          onClick={props.onExpandSuspended}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-xs text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
        >
          <ChevronDown className="size-3.5 shrink-0" aria-hidden />
          <span>{`${item.hiddenCount} more`}</span>
        </button>
      );
    case "more-offline-sandboxes":
      return (
        <button
          type="button"
          data-testid="hosts-more-offline-sandboxes"
          onClick={props.onShowMoreOffline}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-xs text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
        >
          <ChevronDown className="size-3.5 shrink-0" aria-hidden />
          <span>{item.label}</span>
        </button>
      );
    case "remove-offline-sandboxes":
      return (
        <div className="px-1.5 py-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="hosts-remove-offline-sandboxes"
            onClick={props.onOpenRemoveOffline}
            className="w-full"
          >
            <Trash2 aria-hidden />
            {`Remove ${item.count} offline ${item.count === 1 ? "sandbox" : "sandboxes"}…`}
          </Button>
        </div>
      );
    case "more-local-offline":
      return (
        <button
          type="button"
          data-testid="hosts-more-local-offline"
          onClick={props.onShowLocalOffline}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-xs text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
        >
          <ChevronDown className="size-3.5 shrink-0" aria-hidden />
          <span>{`${item.hiddenCount} offline`}</span>
        </button>
      );
    case "fold-group":
      return (
        <button
          type="button"
          data-testid={`hosts-fold-${item.group}`}
          onClick={(event) => {
            // Folded, this row is gone; the others keep theirs under one key.
            if (item.group === "offline-sandboxes") {
              focusShowOfflineSandboxes(event.currentTarget);
            }
            props.onFoldGroup(item.group);
          }}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-xs text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
        >
          <ChevronUp className="size-3.5 shrink-0" aria-hidden />
          <span>{item.label}</span>
        </button>
      );
    case "empty":
      return (
        <div
          data-testid={item.testId}
          className="px-2 py-2 text-ui-xs text-muted-foreground"
        >
          {item.message}
        </div>
      );
  }
}

function HostListRowIcon(props: { readonly host: HostListRowItem }): ReactNode {
  if (props.host.kind === "sandbox") {
    return <Server className="size-4 shrink-0" aria-hidden />;
  }
  if (props.host.localLabel !== null) {
    return <Laptop className="size-4 shrink-0" aria-hidden />;
  }
  return <Monitor className="size-4 shrink-0" aria-hidden />;
}

function HostStatusDot(props: {
  readonly tone: HostListRowItem["dotTone"];
}): ReactNode {
  return (
    <span
      aria-hidden
      className={cn(
        "size-1.75 shrink-0 rounded-full",
        props.tone === "online" && "bg-success",
        props.tone === "idle" && "bg-warning",
        props.tone === "offline" &&
          "border border-muted-foreground/60 bg-transparent",
      )}
    />
  );
}

function HostRowButton(props: {
  readonly host: HostListRowItem;
  readonly selected: boolean;
  readonly rightStatusOverride: string | null;
  readonly sublabel: string | null;
  readonly onSelect: () => void;
}): ReactNode {
  const { host } = props;
  const updateTip =
    host.latestAvailableVersion === null
      ? "Update available"
      : `Can update to ${host.latestAvailableVersion}`;
  const statusText = props.rightStatusOverride ?? host.statusWord;
  return (
    <button
      type="button"
      data-testid={`hosts-list-row-${host.hostId}`}
      aria-current={props.selected ? "true" : undefined}
      onClick={props.onSelect}
      className={cn(
        "@container/host-row flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        props.selected
          ? "bg-accent font-semibold text-accent-foreground"
          : "font-medium text-foreground/80 hover:bg-accent/60 hover:text-accent-foreground",
      )}
    >
      <HostStatusDot tone={host.dotTone} />
      <HostListRowIcon host={host} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-1.5">
          {/* `.nm` truncates while duplicate `.hid` stays outside so short IDs never clip. */}
          <span
            data-testid={`hosts-list-row-name-${host.hostId}`}
            className="min-w-0 truncate"
          >
            {host.name}
          </span>
          {host.isDuplicateName ? (
            <span
              data-testid={`hosts-list-row-short-id-${host.hostId}`}
              className="shrink-0 font-mono text-ui-xs font-normal text-muted-foreground"
            >
              {host.shortId}
            </span>
          ) : null}
        </span>
        {props.sublabel === null ? null : (
          <span className="min-w-0 truncate text-ui-xs font-normal text-muted-foreground">
            {props.sublabel}
          </span>
        )}
      </span>
      <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-ui-xs font-medium text-muted-foreground">
        {statusText === null ? null : (
          <span
            className={cn(
              statusText === host.localLabel && "@max-[14rem]/host-row:sr-only",
            )}
          >
            {statusText}
          </span>
        )}
        {props.rightStatusOverride === null && host.canUpdate ? (
          <TooltipWrapper
            label={updateTip}
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <span
              data-testid={`hosts-list-row-update-${host.hostId}`}
              className="inline-flex text-primary"
            >
              <CircleArrowUp className="size-3.5 shrink-0" aria-hidden />
            </span>
          </TooltipWrapper>
        ) : null}
      </span>
    </button>
  );
}
