import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useServingPeerHostId } from "@/lib/host/serving-decision";
import { canDeleteLandingDraft } from "@/lib/drafts/draft-inventory-actions";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  admitsLocalPlane,
  useAuthStore,
  type AuthState,
} from "@/stores/auth/auth-store";
import {
  useComposerDraftStore,
  type DraftState,
} from "@/stores/composer/composer-draft-store";
import { ListFilter } from "lucide-react";
import { DraftsChatDetail } from "@/components/composer/drafts/drafts-chat-detail";
import { DraftRow } from "@/components/composer/drafts/draft-row";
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
import { useDraftMirrorForHost } from "@/hooks/drafts/use-draft-mirror-for-host";
import {
  readCurrentDraftInventoryRow,
  useDraftInventory,
} from "@/hooks/drafts/use-draft-inventory";
import {
  recordDraftOpened,
  useDraftInventoryActions,
} from "@/hooks/drafts/use-draft-inventory-actions";
import {
  cloudDraftServingHostId,
  draftsCloudScopeId,
  hasPendingDraftsDialogWrite,
  draftsDialogUsesPool,
  subscribeDraftsCloudScope,
  subscribeDraftMirrorSessions,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  chatDraftInventoryRow,
  draftRowSourceChip,
  neighbourRowId,
  resolveSelectedId,
  type DraftInventoryRow,
} from "@/lib/drafts/draft-inventory";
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

/** Mounted only while open, keeping keystroke subscriptions out of app chrome. */
interface DraftsDialogProps {
  readonly hostId: string | null;
  readonly entryPoint: DraftsDialogEntryPoint;
  readonly activeEpicId: string | null;
  readonly onClose: () => void;
}

function draftDialogAccount(state: AuthState): string | null {
  return admitsLocalPlane(state.status)
    ? (state.contextMetadata?.userId ?? null)
    : null;
}

interface DraftDetailIdentity {
  readonly draftId: string;
  readonly chatId: string;
  readonly ownerHostId: string;
  readonly scopeId: string | null;
}

function liveChatDetail(
  identity: DraftDetailIdentity | null,
  draft: DraftState | undefined,
  scopeId: string | null,
) {
  if (
    identity === null ||
    draft?.draftId !== identity.draftId ||
    draft.ownerHostId !== identity.ownerHostId ||
    (scopeId !== null && scopeId !== identity.scopeId)
  )
    return null;
  const row = chatDraftInventoryRow(
    identity.chatId,
    draft,
    false,
    draftDialogAccount(useAuthStore.getState()),
  );
  return row === null ? null : { row, draft };
}

export function DraftsDialog(props: DraftsDialogProps): ReactNode {
  const account = useAuthStore(draftDialogAccount);
  return <AccountDraftsDialog key={account} {...props} account={account} />;
}

function mirroredOwnerHost(
  openOwner: string | undefined,
  lastDetail: DraftDetailIdentity | null,
  pending: boolean,
): string | null {
  return openOwner ?? (pending ? (lastDetail?.ownerHostId ?? null) : null);
}

function canDeleteInventoryRow(
  row: DraftInventoryRow,
  pool: boolean,
  hostId: string | null,
): boolean {
  return (
    !pool ||
    row.kind !== "landing" ||
    canDeleteLandingDraft(row.ownerHostId !== null || row.foreign, hostId)
  );
}

function AccountDraftsDialog(
  props: DraftsDialogProps & { readonly account: string | null },
): ReactNode {
  const { activeEpicId } = props;
  const onPool = useServingPeerHostId() === POOL_HOST_ID;
  const rows = useDraftInventory(
    { surface: "landing", activeDraftId: null },
    "all",
  );
  const actions = useDraftInventoryActions(props.hostId, "avatar_menu");
  const openingRow = useRef(false);
  const recordedOpen = useRef(false);
  const [lastDetail, setLastDetail] = useState<DraftDetailIdentity | null>(
    null,
  );
  const readPoolScope = () => draftsCloudScopeId(POOL_HOST_ID);
  const scopeId = useSyncExternalStore(
    subscribeDraftsCloudScope,
    readPoolScope,
    readPoolScope,
  );
  const pendingWrite = () =>
    lastDetail !== null && hasPendingDraftsDialogWrite(lastDetail.draftId);
  const pending = useSyncExternalStore(
    subscribeDraftMirrorSessions,
    pendingWrite,
    pendingWrite,
  );
  const [identity, setIdentity] = useState<DraftDetailIdentity | null>(null);
  const current = useComposerDraftStore((state) =>
    identity === null ? undefined : state.drafts[identity.chatId],
  );
  const detail = liveChatDetail(identity, current, scopeId);
  useDraftMirrorForHost(
    mirroredOwnerHost(detail?.row.ownerHostId, lastDetail, pending),
  );
  if (identity !== null && detail === null) setIdentity(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState(ALL_DRAFTS);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  useEffect(() => {
    if (recordedOpen.current) return;
    recordedOpen.current = true;
    Analytics.getInstance().track(AnalyticsEvent.DraftsListOpened, {
      surface: "avatar_menu",
      entry_point: props.entryPoint,
      draft_count: analyticsCountBucket(rows.length),
    });
  }, [props.entryPoint, rows.length]);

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

  const readLiveRow = (seen: DraftInventoryRow) =>
    draftDialogAccount(useAuthStore.getState()) === props.account
      ? readCurrentDraftInventoryRow(seen)
      : undefined;

  const openRow = (seen: DraftInventoryRow, input: AnalyticsDraftInput) => {
    const row = readLiveRow(seen);
    if (row === undefined) return;
    if (
      props.account !== null &&
      row.kind === "chat" &&
      cloudDraftServingHostId(row.id, row.ownerHostId) === POOL_HOST_ID &&
      draftsDialogUsesPool(row.id, row.ownerHostId)
    ) {
      recordDraftOpened(row, input, "avatar_menu", query !== "");
      setHighlightedId(row.id);
      const open = {
        draftId: row.id,
        chatId: row.chatId,
        ownerHostId: row.ownerHostId,
        scopeId: readPoolScope(),
      };
      setLastDetail(open);
      setIdentity(open);
      return;
    }
    openingRow.current = true;
    useNewConversationModalOpenStore.getState().close();
    props.onClose();
    actions.openRow(row, input, query !== "");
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
          setIdentity(null);
        }}
        onCloseAutoFocus={(event) => {
          if (openingRow.current) event.preventDefault();
        }}
      >
        {detail === null ? (
          <>
            <DialogHeader>
              <DialogTitle>Drafts</DialogTitle>
            </DialogHeader>
            <Command
              shouldFilter={false}
              loop
              variant="embedded"
              value={selectedId ?? ""}
              onValueChange={setHighlightedId}
              className="min-h-0 flex-1"
            >
              <div className="flex items-start pr-1">
                <div className="min-w-0 flex-1">
                  <CommandInput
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
                      label="Start pages"
                      checked={filter.startPages}
                      onChange={(startPages) =>
                        changeFilter({ ...filter, startPages })
                      }
                    />
                  </PopoverContent>
                </Popover>
              </div>
              <CommandList className="max-h-none min-h-0 flex-1">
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
                        onHighlight={() => setHighlightedId(row.id)}
                        onOpen={(input) => openRow(row, input)}
                        onCopy={(input) => {
                          const live = readLiveRow(row);
                          if (live !== undefined) actions.copyRow(live, input);
                        }}
                        onDelete={
                          canDeleteInventoryRow(row, onPool, props.hostId)
                            ? (input) => {
                                const live = readLiveRow(row);
                                if (
                                  live === undefined ||
                                  !canDeleteInventoryRow(
                                    live,
                                    onPool,
                                    props.hostId,
                                  )
                                )
                                  return;
                                setHighlightedId(
                                  neighbourRowId(visibleRows, row.id),
                                );
                                actions.deleteRow(live, input);
                              }
                            : null
                        }
                      />
                    ))}
                  </CommandGroup>
                )}
              </CommandList>
            </Command>
          </>
        ) : (
          <DraftsChatDetail
            key={detail.row.id}
            row={detail.row}
            draft={detail.draft}
            account={props.account}
            sourceChip={draftRowSourceChip(detail.row, activeEpicId, "all")}
            onBack={() => setIdentity(null)}
            onCopy={() => {
              if (draftDialogAccount(useAuthStore.getState()) !== props.account)
                return;
              const draft =
                useComposerDraftStore.getState().drafts[detail.row.chatId];
              const live = liveChatDetail(identity, draft, readPoolScope());
              if (live !== null) actions.copyRow(live.row, "pointer");
            }}
          />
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
