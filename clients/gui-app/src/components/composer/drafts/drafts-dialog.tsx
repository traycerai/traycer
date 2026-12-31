import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useServingPeerHostId } from "@/lib/host/serving-decision";
import { canDeleteLandingDraft } from "@/lib/drafts/draft-inventory-actions";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ListFilter } from "lucide-react";
import { DraftDetail } from "@/components/composer/drafts/draft-detail";
import { DraftRow } from "@/components/composer/drafts/draft-row";
import { findDraftRowElement } from "@/components/composer/drafts/draft-row-element";
import { useHostReadinessController } from "@/components/layout/host-readiness-controller-context";
import { HOST_PROGRESS_IDLE_HEADING } from "@/lib/host/host-progress-copy";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandList,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useDraftInventory } from "@/hooks/drafts/use-draft-inventory";
import { useDraftInventoryActions } from "@/hooks/drafts/use-draft-inventory-actions";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useCloudDraftListsFollowChanges } from "@/hooks/drafts/use-pool-drafts";
import {
  draftRowSourceChip,
  neighbourRowId,
  resolveSelectedId,
  type DraftInventoryRow,
} from "@/lib/drafts/draft-inventory";
import { isPoolDraftRow, type PoolDraftRow } from "@/lib/drafts/pool-drafts";
import { listNavigationKey } from "@/lib/keybindings/list-navigation-key";
import {
  Analytics,
  AnalyticsEvent,
  analyticsCountBucket,
  type AnalyticsDraftInput,
} from "@/lib/analytics";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import type { DraftsDialogEntryPoint } from "@/stores/dialogs/desktop-dialog-store";

interface DraftsFilter {
  readonly thisTask: boolean;
  readonly otherTasks: boolean;
  readonly startPages: boolean;
}

const ALL_DRAFTS: DraftsFilter = {
  thisTask: true,
  otherTasks: true,
  startPages: true,
};

/** Whether the filter lets this row through; `this task` needs an open task. */
function filterAllows(
  row: DraftInventoryRow,
  filter: DraftsFilter,
  activeEpicId: string | null,
): boolean {
  if (row.kind === "landing") return filter.startPages;
  return row.epicId === activeEpicId ? filter.thisTask : filter.otherTasks;
}

/**
 * Mounted only while open, keeping keystroke subscriptions out of app chrome.
 * Opened from the menu or the palette it starts on the list; opened on one
 * draft served by Traycer cloud (`initialDetail`) it starts on that draft, and
 * Back leads to the list.
 */
export function DraftsDialog(
  props: {
    readonly hostId: string | null;
    /** The epic of the active tab, or `null` outside a task. */
    readonly activeEpicId: string | null;
    readonly onClose: () => void;
  } & (
    | {
        readonly entryPoint: DraftsDialogEntryPoint;
        readonly initialDetail?: never;
      }
    | {
        /** Its opener already recorded the list opening. */
        readonly initialDetail: PoolDraftRow;
        readonly entryPoint?: never;
      }
  ),
): ReactNode {
  const { activeEpicId } = props;
  const onPool = useServingPeerHostId() === POOL_HOST_ID;
  // While this machine's host starts, a Start page draft only a host can
  // delete (one a host holds, or one from another device) waits for it, as it
  // does on the Start page's own list.
  const hostStarting = useHostReadinessController().startPageAwaitingHost;
  const hostId = hostStarting ? null : props.hostId;
  const rows = useDraftInventory(
    { surface: "landing", activeDraftId: null },
    "all",
  );
  useCloudDraftListsFollowChanges(true);
  const actions = useDraftInventoryActions(hostId, "avatar_menu");
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const openingRow = useRef(false);
  const recordedOpen = useRef(false);
  const [detail, setDetail] = useState<PoolDraftRow | null>(
    props.initialDetail ?? null,
  );
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState(ALL_DRAFTS);
  const [highlightedId, setHighlightedId] = useState<string | null>(
    props.initialDetail?.id ?? null,
  );
  // Set by the mouse moving over the rows, cleared by any key in the list.
  const [pointerLed, setPointerLed] = useState(false);
  const { entryPoint } = props;
  useEffect(() => {
    if (entryPoint === undefined || recordedOpen.current) return;
    recordedOpen.current = true;
    Analytics.getInstance().track(AnalyticsEvent.DraftsListOpened, {
      surface: "avatar_menu",
      entry_point: entryPoint,
      draft_count: analyticsCountBucket(rows.length),
    });
  }, [entryPoint, rows.length]);

  const query = search.trim().toLowerCase();
  const visibleRows = rows.filter(
    (row) =>
      filterAllows(row, filter, activeEpicId) &&
      (query === "" ||
        row.preview.toLowerCase().includes(query) ||
        (draftRowSourceChip(row, activeEpicId, "all") ?? "")
          .toLowerCase()
          .includes(query)),
  );
  const selectedId = resolveSelectedId(visibleRows, highlightedId);
  const filtered =
    !filter.otherTasks ||
    !filter.startPages ||
    (activeEpicId !== null && !filter.thisTask);

  const changeFilter = (next: DraftsFilter) => {
    setFilter(next);
    Analytics.getInstance().track(AnalyticsEvent.DraftsFilterChanged, {
      surface: "avatar_menu",
      this_task: activeEpicId === null ? null : next.thisTask,
      other_tasks: next.otherTasks,
      start_pages: next.startPages,
    });
  };

  const openRow = (row: DraftInventoryRow, input: AnalyticsDraftInput) => {
    // A draft whose computer is offline opens here, inside Drafts.
    if (isPoolDraftRow(row)) {
      actions.openRow(row, input, query !== "");
      setHighlightedId(row.id);
      setDetail(row);
      return;
    }
    openingRow.current = true;
    useNewConversationModalOpenStore.getState().close();
    props.onClose();
    actions.openRow(row, input, query !== "");
  };

  // The pressed button leaves with its row, and focus would leave the list with
  // it. After a key it goes ahead to the Delete of the row highlighted next, so
  // a run of deletions needs one press each. After a click it goes to the search
  // box, where Enter opens a draft instead of deleting one nobody pointed at.
  const deleteRow = (row: DraftInventoryRow, input: AnalyticsDraftInput) => {
    const nextId = neighbourRowId(visibleRows, row.id);
    setHighlightedId(nextId);
    const nextDelete =
      input === "keyboard" && nextId !== null
        ? findDraftRowElement(
            listRef.current,
            nextId,
          )?.querySelector<HTMLElement>('[aria-label="Delete draft"]')
        : null;
    if (nextDelete) nextDelete.focus();
    // Focus in a text field raises a phone's keyboard.
    else if (!isCoarsePointer()) searchRef.current?.focus();
    actions.deleteRow(row, input);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        className="flex max-h-[80dvh] flex-col overflow-hidden sm:max-w-2xl"
        aria-describedby={undefined}
        showCloseButton={detail === null}
        onEscapeKeyDown={(event) => {
          if (detail === null) return;
          event.preventDefault();
          setDetail(null);
        }}
        onCloseAutoFocus={(event) => {
          if (openingRow.current) event.preventDefault();
        }}
      >
        {detail !== null ? (
          <DraftDetail
            key={detail.id}
            row={detail}
            sourceChip={draftRowSourceChip(detail, activeEpicId, "all")}
            onBack={() => setDetail(null)}
            onCopy={(content, input) =>
              actions.copyRow({ ...detail, content }, input)
            }
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Drafts</DialogTitle>
            </DialogHeader>
            <Command
              shouldFilter={false}
              loop
              variant="embedded"
              rowHover={pointerLed ? "shown" : "hidden"}
              value={selectedId ?? ""}
              onValueChange={setHighlightedId}
              className="min-h-0 flex-1"
              // From a row's own button the arrows lead back to the search box,
              // so that Enter then opens the row they highlight.
              onKeyDown={(event) => {
                setPointerLed(false);
                const key = listNavigationKey(event);
                if (key === "ArrowDown" || key === "ArrowUp")
                  searchRef.current?.focus();
              }}
            >
              <div className="flex items-start pr-1">
                <div className="min-w-0 flex-1">
                  <CommandInput
                    ref={searchRef}
                    placeholder="Search drafts"
                    value={search}
                    onValueChange={setSearch}
                    onKeyDown={(event) => {
                      // Claimed before cmdk so the open is a keyboard one; cmdk
                      // skips a prevented event. A composing Enter is the IME's.
                      if (
                        event.key !== "Enter" ||
                        event.nativeEvent.isComposing ||
                        // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari reports the IME-confirming Enter with isComposing already false; only keyCode 229 marks it, and there is no non-deprecated spelling
                        event.keyCode === 229
                      ) {
                        return;
                      }
                      event.preventDefault();
                      const highlighted = visibleRows.find(
                        (row) => row.id === selectedId,
                      );
                      if (highlighted !== undefined) {
                        openRow(highlighted, "keyboard");
                      }
                    }}
                  />
                </div>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant={filtered ? "secondary" : "ghost"}
                      size="icon-sm"
                      aria-label="Filter drafts"
                      className="mt-1.5"
                      // cmdk would take the Enter for the highlighted row.
                      onKeyDown={(event) => event.stopPropagation()}
                    >
                      <ListFilter aria-hidden />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent
                    align="end"
                    className="w-auto"
                    onKeyDown={(event) => event.stopPropagation()}
                  >
                    {activeEpicId === null ? null : (
                      <FilterOption
                        label="This task"
                        checked={filter.thisTask}
                        onChange={(thisTask) =>
                          changeFilter({ ...filter, thisTask })
                        }
                      />
                    )}
                    <FilterOption
                      label="Other tasks"
                      checked={filter.otherTasks}
                      onChange={(otherTasks) =>
                        changeFilter({ ...filter, otherTasks })
                      }
                    />
                    <FilterOption
                      label="New tasks"
                      checked={filter.startPages}
                      onChange={(startPages) =>
                        changeFilter({ ...filter, startPages })
                      }
                    />
                  </PopoverContent>
                </Popover>
              </div>
              <CommandList ref={listRef} className="max-h-none min-h-0 flex-1">
                {visibleRows.length === 0 ? (
                  <p className="py-6 text-center text-ui-sm text-muted-foreground">
                    {rows.length === 0 ? "No drafts yet" : "No drafts match"}
                  </p>
                ) : (
                  <CommandGroup>
                    {visibleRows.map((row) => (
                      <DraftRow
                        key={row.id}
                        row={row}
                        sourceChip={draftRowSourceChip(
                          row,
                          activeEpicId,
                          "all",
                        )}
                        mobile
                        onHighlight={() => {
                          setPointerLed(true);
                          setHighlightedId(row.id);
                        }}
                        onOpen={(input) => openRow(row, input)}
                        onCopy={(input) => actions.copyRow(row, input)}
                        onDelete={
                          // A draft served by Traycer cloud is deleted there,
                          // with no computer needed.
                          (onPool || hostStarting) &&
                          row.kind === "landing" &&
                          !isPoolDraftRow(row) &&
                          !canDeleteLandingDraft(
                            row.ownerHostId !== null || row.foreign,
                            hostId,
                          )
                            ? null
                            : (input) => deleteRow(row, input)
                        }
                        deleteDisabledReason={
                          hostStarting ? HOST_PROGRESS_IDLE_HEADING : null
                        }
                      />
                    ))}
                  </CommandGroup>
                )}
              </CommandList>
            </Command>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function FilterOption(props: {
  readonly label: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-ui-sm">
      <Checkbox
        checked={props.checked}
        onCheckedChange={(value) => props.onChange(value === true)}
      />
      {props.label}
    </label>
  );
}
