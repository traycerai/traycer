/**
 * Past-tense inventory of what an earlier version already shared. Closing
 * records no consent; `Got it` records acknowledgement. Shown and
 * acknowledged are two timestamps, written by the parent through
 * `environment.review.record`; shown is recorded once the inventory it shows
 * has loaded, never for a sheet still loading.
 */
import { useEffect, useRef, type ReactNode } from "react";
import {
  RETROSPECTIVE_APPLIED_ON,
  RETROSPECTIVE_DISCLOSURE,
  RETROSPECTIVE_GOT_IT,
  RETROSPECTIVE_MOVE_TO_PERSONAL,
  RETROSPECTIVE_RECORD_LINE,
  RETROSPECTIVE_SHARED_FROM_ROOM,
  RETROSPECTIVE_SHARED_IN_USE,
  RETROSPECTIVE_STILL_ON_THIS_COMPUTER,
  RETROSPECTIVE_STOP_SHARING,
  NO_MOVE_SHEET_ACCEPTANCE,
  retrospectiveEvidenceLine,
  retrospectiveTitle,
  type ReviewEvidence,
} from "@/components/settings/move/retrospective-copy";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { environmentSectionShown } from "@/lib/settings-environment-pages";
import {
  shownSettingsSection,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import { ORDERED_PROVIDERS } from "@/lib/provider-ordering";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";

export type RetrospectivePageId = Extract<
  SettingsSectionId,
  | "providers"
  | "mcp-servers"
  | "skills"
  | "shell"
  | "fallback"
  | "permissions"
  | "agents"
  | "secrets"
  | "browser-agent-access"
  | "machine-setup"
>;

export interface SharedInUseItem {
  readonly id: string;
  readonly label: string;
  readonly names: readonly string[];
  readonly page: RetrospectivePageId;
}

export interface StillLocalRow {
  readonly id: string;
  readonly summary: string;
}

export function RetrospectiveSheet(props: {
  readonly open: boolean;
  readonly inventoryReady: boolean;
  readonly hostName: string;
  readonly evidence: ReviewEvidence;
  readonly sharedInUse: readonly SharedInUseItem[];
  readonly roomShared: string | null;
  readonly appliedOn: readonly string[];
  readonly stillLocal: readonly StillLocalRow[];
  /** Where the inventory's read is while it is read or once it fails. */
  readonly inventoryRead: ReactNode;
  readonly onOpenChange: (open: boolean) => void;
  readonly onShown: () => void;
  readonly onAcknowledged: () => void;
  /**
   * `Move to Personal` under what is still on this computer; `null` hides it
   * on a computer that runs a team's settings, which has nothing of the
   * person's to move. The list stays.
   */
  readonly onMoveToPersonal: (() => void) | null;
  /**
   * `Stop using Personal on this computer`; `null` hides it, once the
   * computer has stopped (or its planes cannot say it still shares), leaving
   * `Got it` alone.
   */
  readonly onStopSharing: (() => void) | null;
}): ReactNode {
  const { open, inventoryReady, onShown } = props;
  const shownForOpen = useRef(false);
  useEffect(() => {
    if (!open) {
      shownForOpen.current = false;
      return;
    }
    if (!inventoryReady || shownForOpen.current) return;
    shownForOpen.current = true;
    onShown();
  }, [open, inventoryReady, onShown]);

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        layout="banded"
        className="flex max-h-[min(85dvh,44rem)] w-[min(92vw,40rem)] flex-col overflow-hidden sm:max-w-none"
        data-testid="retrospective-sheet"
      >
        <DialogHeader>
          <DialogTitle>{retrospectiveTitle(props.hostName)}</DialogTitle>
          <DialogDescription>
            {retrospectiveEvidenceLine(props.evidence)}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pb-5">
          <p className="max-w-[72ch] text-ui-sm text-muted-foreground">
            {RETROSPECTIVE_RECORD_LINE}
          </p>
          <p
            className="max-w-[72ch] text-ui-sm text-muted-foreground"
            data-testid="retrospective-no-consent"
          >
            {NO_MOVE_SHEET_ACCEPTANCE}
          </p>
          {props.inventoryRead}
          <dl className="flex flex-col gap-3">
            {props.sharedInUse.length > 0 ? (
              <InventoryRow
                term={RETROSPECTIVE_SHARED_IN_USE}
                testId="retrospective-shared-in-use"
              >
                <SharedInUseList
                  items={props.sharedInUse}
                  onClose={() => props.onOpenChange(false)}
                />
              </InventoryRow>
            ) : null}
            {props.roomShared !== null ? (
              <InventoryRow
                term={RETROSPECTIVE_SHARED_FROM_ROOM}
                testId="retrospective-shared-from-room"
              >
                {props.roomShared}
              </InventoryRow>
            ) : null}
            {props.appliedOn.length > 0 ? (
              <InventoryRow
                term={RETROSPECTIVE_APPLIED_ON}
                testId="retrospective-applied-on"
              >
                {props.appliedOn.join(" · ")}
              </InventoryRow>
            ) : null}
            {props.stillLocal.length > 0 ? (
              <InventoryRow
                term={RETROSPECTIVE_STILL_ON_THIS_COMPUTER}
                testId="retrospective-still-local"
              >
                <div className="flex flex-col gap-2">
                  <ul className="flex flex-col gap-1">
                    {props.stillLocal.map((row) => (
                      <li key={row.id}>{row.summary}</li>
                    ))}
                  </ul>
                  {props.onMoveToPersonal === null ? null : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="retrospective-move-to-personal"
                      onClick={props.onMoveToPersonal}
                    >
                      {RETROSPECTIVE_MOVE_TO_PERSONAL}
                    </Button>
                  )}
                </div>
              </InventoryRow>
            ) : null}
          </dl>
          <p className="max-w-[72ch] text-ui-xs text-muted-foreground">
            {RETROSPECTIVE_DISCLOSURE}
          </p>
        </div>
        <DialogFooter>
          {props.onStopSharing === null ? null : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="retrospective-stop-sharing"
              onClick={props.onStopSharing}
            >
              {RETROSPECTIVE_STOP_SHARING}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            data-testid="retrospective-got-it"
            onClick={() => {
              props.onAcknowledged();
              props.onOpenChange(false);
            }}
          >
            {RETROSPECTIVE_GOT_IT}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function InventoryRow(props: {
  readonly term: string;
  readonly testId: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      className="grid gap-1 sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-4"
      data-testid={props.testId}
    >
      <dt className="text-ui-sm font-medium text-foreground">{props.term}</dt>
      <dd className="min-w-0 text-ui-sm text-foreground">{props.children}</dd>
    </div>
  );
}

function SharedInUseList(props: {
  readonly items: readonly SharedInUseItem[];
  readonly onClose: () => void;
}): ReactNode {
  return (
    <span>
      {props.items.map((item, index) => (
        <span key={item.id}>
          {index > 0 ? " · " : null}
          <SharedInUseLink item={item} onClose={props.onClose} />
        </span>
      ))}
    </span>
  );
}

/**
 * A link to the page an item lives on. The sheet is mounted app-wide and
 * outlives navigation, so the link closes it first: the page it opens is
 * otherwise left under the sheet.
 */
function SharedInUseLink(props: {
  readonly item: SharedInUseItem;
  readonly onClose: () => void;
}): ReactNode {
  const { page, label } = props.item;
  const pick = useEnvironmentPick();
  const localMcpServers = pick.kind === "local" && page === "mcp-servers";
  const opens =
    localMcpServers ||
    environmentSectionShown(pick, shownSettingsSection(page));
  const names = props.item.names.join(" · ");
  return (
    <TooltipWrapper
      label={names}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      {opens ? (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          data-testid={`retrospective-link-${props.item.id}`}
          onClick={() => {
            props.onClose();
            if (localMcpServers) openLocalMcpServers();
            else navigateToSettingsSection(page);
          }}
        >
          {label}
        </Button>
      ) : (
        // A button with no action: a keyboard reaches the names in the tooltip.
        <button
          type="button"
          data-testid={`retrospective-item-${props.item.id}`}
          className="cursor-default rounded-sm bg-transparent text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          {label}
        </button>
      )}
    </TooltipWrapper>
  );
}

/** A Local computer's own MCP servers are in Providers, a tab per provider. */
function openLocalMcpServers(): void {
  getSystemTabModalApi()?.openSettings({
    section: "providers",
    resetToGeneral: false,
    hostId: null,
    draft: null,
    tab: null,
    provider: { harnessId: ORDERED_PROVIDERS[0].harnessId, tab: "mcp" },
  });
}
