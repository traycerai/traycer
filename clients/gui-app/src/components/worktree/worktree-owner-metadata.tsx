import {
  useImperativeHandle,
  useRef,
  type Ref,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import type { WorktreeBindingOwnerKind } from "@traycer/protocol/host/worktree-schemas";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";
import { OpenTaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { OwnerWorkspaceMetadataContent } from "@/components/worktree/worktree-pr-metadata";
import type { WorktreePrReference } from "@/components/worktree/worktree-pr-metadata-model";
import { WorktreeOwnerSettingsHeader } from "@/components/worktree/worktree-owner-settings-header";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useOwnerListPrReferences } from "@/hooks/pr/use-owner-pr-references";
import { makePrDetailTile } from "@/lib/pr/pr-detail-tile";
import { useRefreshSpinner } from "@/hooks/use-refresh-spinner";
import { useWorktreeOwnerMetadata } from "@/hooks/worktree/use-worktree-owner-metadata-query";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { tileIntent } from "@/lib/canvas/tile-open/intent";

// The git probes this forces are disk-bound and the `gh` PR probe is a network
// call, so the spinner gets a longer leash than the Settings toolbar's 10s -
// but still a leash, so a wedged host can't strand the button disabled.
const OWNER_METADATA_REFRESH_TIMEOUT_MS = 20_000;

interface OwnerMetadataTooltipProps {
  readonly trigger: ReactElement;
  readonly title: string;
  readonly hostId: string;
  readonly epicId: string;
  readonly ownerId: string;
  readonly ownerKind: WorktreeBindingOwnerKind;
  readonly hostSection?: ReactElement | null;
  readonly supplementalContent: ReactNode | null;
  readonly side: "top" | "right" | "bottom" | "left";
}

type RefreshOwner = () => Promise<void>;

export function WorktreeOwnerMetadataTooltip(
  props: OwnerMetadataTooltipProps,
): ReactNode {
  // Controlled only to know when the card is up: the metadata queries run
  // while it is, and never for a row nobody is looking at.
  const [open, setOpen] = useState(false);
  // A manual refresh can outlive the card. Keep its timeout and disabled
  // state on the trigger so reopening cannot start a second refresh.
  const refreshOwner = useRef<RefreshOwner | null>(null);
  const refresh = useRefreshSpinner({
    onRefresh: () => refreshOwner.current?.() ?? Promise.resolve(),
    externalRefreshing: false,
    timeoutMs: OWNER_METADATA_REFRESH_TIMEOUT_MS,
  });
  return (
    <HoverCard
      trigger={props.trigger}
      content={
        <OwnerMetadataCardContent
          {...props}
          open={open}
          refreshOwner={refreshOwner}
          refreshing={refresh.refreshing}
          onRefresh={refresh.trigger}
        />
      }
      appearance="preview"
      semantics={{ role: "dialog", label: props.title }}
      side={props.side}
      sideOffset={4}
      align="start"
      enabled
      open={open}
      onOpenChange={setOpen}
      testId={null}
      className={null}
    />
  );
}

// HoverCard mounts its content only while visible, so closed rows never
// subscribe to host, folder or pull request updates.
function OwnerMetadataCardContent(
  props: OwnerMetadataTooltipProps & {
    readonly open: boolean;
    readonly refreshOwner: Ref<RefreshOwner>;
    readonly refreshing: boolean;
    readonly onRefresh: () => void;
  },
): ReactNode {
  const client = useHostClientForHostId(props.hostId);
  const { openTile } = useEpicTileNavigation();
  const openPrInApp = (reference: WorktreePrReference): void => {
    if (
      reference.githubHost === null ||
      reference.owner === null ||
      reference.repo === null
    ) {
      return;
    }
    openTile(
      tileIntent(
        makePrDetailTile({
          hostId: props.hostId,
          githubHost: reference.githubHost,
          owner: reference.owner,
          repo: reference.repo,
          prNumber: reference.prNumber,
          name: `${reference.repo} #${reference.prNumber}`,
        }),
        { epicId: props.epicId },
        "explicit",
        "direct_ui",
      ),
      "user",
    );
  };
  const metadata = useWorktreeOwnerMetadata({
    client,
    epicId: props.epicId,
    ownerId: props.ownerId,
    ownerKind: props.ownerKind,
    binding: undefined,
    enabled: props.open,
  });
  const ownerPr = useOwnerListPrReferences({
    hostId: props.hostId,
    epicId: props.epicId,
    ownerId: props.ownerId,
    ownerKind: props.ownerKind,
    enabled: props.open,
  });
  const refreshMetadata = metadata.refresh;
  const sendOwnerPrRefresh = ownerPr.sendRefresh;
  useImperativeHandle(
    props.refreshOwner,
    () => async () => {
      sendOwnerPrRefresh();
      await refreshMetadata();
    },
    [refreshMetadata, sendOwnerPrRefresh],
  );
  return (
    // Sized by the run-settings row, between a floor and a ceiling. The
    // title and workspace blocks stretch to that resolved width without
    // voting on it. The settings line is a single unbreakable unit - model,
    // reasoning, permission mode - and wrapping it onto a second line was
    // worse than a wider card: it pushed the permission mode, the one value
    // here with a safety consequence, below the fold of the eye. So the
    // card grows to fit it instead, from the old fixed 24rem (now the floor,
    // so a short line still gets a card that reads as a card) up to a
    // viewport-capped ceiling, past which the header ellipsizes rather than
    // growing further.
    <div
      className="block w-fit min-w-[min(92vw,24rem)] max-w-[min(92vw,36rem)]"
      data-testid={`chat-navigator-worktree-hover-${props.ownerId}`}
    >
      <span
        className="flex w-0 min-w-full items-center gap-1.5 border-b border-border/70 px-3 py-2 text-ui-sm font-medium break-words text-foreground"
        data-testid={`chat-navigator-hover-title-${props.ownerId}`}
      >
        {props.ownerKind === "chat" ? (
          <OpenTaskChatMark
            epicId={props.epicId}
            chat={{
              chatId: props.ownerId,
              ownerUserId: null,
              hostId: props.hostId,
            }}
            className="size-3.5"
            mascotSize={14}
            fallback={null}
          />
        ) : null}
        <span className="min-w-0 flex-1 break-words">{props.title}</span>
      </span>
      {props.hostSection === undefined || props.hostSection === null ? null : (
        <div className="w-0 min-w-full border-b border-border/70">
          {props.hostSection}
        </div>
      )}
      <WorktreeOwnerSettingsHeader
        ownerId={props.ownerId}
        hostId={props.hostId}
        epicId={props.epicId}
      />
      {/* `w-0 min-w-full` so the folder block takes the width the header
          settled on WITHOUT voting on it. Its run path is `break-all`, but
          break points do not shrink an element's max-content contribution -
          a 90-character worktree path would peg every card at the ceiling
          regardless of how short its settings line was. Width 0 removes it
          from that intrinsic calculation; the percentage min-width then
          stretches it back to the resolved width. */}
      <span className="block w-0 min-w-full">
        <OwnerWorkspaceMetadataContent
          binding={metadata.binding}
          worktrees={metadata.worktrees}
          workspaces={metadata.workspaces}
          prReferences={ownerPr.references}
          pending={metadata.isPending || ownerPr.isPending}
          hostUnavailable={metadata.hostUnavailable}
          error={metadata.error !== null || ownerPr.error}
          openPrInApp={openPrInApp}
        />
      </span>
      {props.supplementalContent === null ? null : (
        <div className="border-t border-border px-3 py-2">
          {props.supplementalContent}
        </div>
      )}
      <OwnerMetadataRefreshFooter
        checkedAt={metadata.checkedAt}
        refreshing={props.refreshing || metadata.isRefreshing}
        canRefresh={client !== null}
        onRefresh={props.onRefresh}
      />
    </div>
  );
}

/**
 * The last row OF THE FOLDER LIST: how old the folder facts are, and the action
 * that re-derives them. It refreshes the folders and nothing else - not the run
 * settings above - so it carries the folder list's own hairline rather than the
 * `border-border/70` section rule that divides settings from folders. At the
 * section weight it read as a card-wide banner, as if Refresh would re-fetch
 * the model and permission mode too.
 *
 * The rule is INSET by the card's `px-3` (padding on the outer span, border on
 * the inner one) so it matches the folder dividers exactly - those come from a
 * `divide-y` inside the scroll container's own padding, so they stop short of
 * both edges. An edge-to-edge rule at the same weight still read as a section
 * break rather than as one more line in the list.
 *
 * Outside the scroll container on purpose: a long folder list scrolls under a
 * pinned Refresh rather than scrolling it out of reach.
 *
 * Refresh is a press and has no key. The card opens under a resting pointer
 * while the caret stays wherever it already was, so a letter bound here is
 * taken from whatever the person is typing into - a rename two rows up, or the
 * composer.
 */
function OwnerMetadataRefreshFooter(props: {
  readonly checkedAt: number | null;
  readonly refreshing: boolean;
  readonly canRefresh: boolean;
  readonly onRefresh: () => void;
}): ReactNode {
  return (
    <span className="block px-3">
      <span className="flex items-center justify-between gap-2 border-t border-border/25 py-1.5">
        <OwnerMetadataCheckedAt
          checkedAt={props.checkedAt}
          refreshing={props.refreshing}
        />
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-label="Refresh folder details"
          disabled={!props.canRefresh || props.refreshing}
          // The pointer is what holds a HoverCard open; letting the button take
          // focus on press would pull it away from the trigger.
          onPointerDown={(event) => event.preventDefault()}
          onClick={props.onRefresh}
          data-testid="owner-workspace-refresh"
        >
          {props.refreshing ? (
            <AgentSpinningDots
              className={undefined}
              testId="owner-workspace-refresh-spinner"
              variant={undefined}
              tone="muted"
            />
          ) : null}
          Refresh
        </Button>
      </span>
    </span>
  );
}

/**
 * Isolated in its own leaf because `useCompactRelativeTime` re-renders on a
 * shared 60s tick - keeping it here means the tick repaints this one span
 * rather than the whole card.
 */
function OwnerMetadataCheckedAt(props: {
  readonly checkedAt: number | null;
  readonly refreshing: boolean;
}): ReactNode {
  if (props.refreshing) {
    return <span className="text-ui-xs text-muted-foreground">Checking…</span>;
  }
  if (props.checkedAt === null) return <span />;
  return <OwnerMetadataCheckedAtText checkedAt={props.checkedAt} />;
}

function OwnerMetadataCheckedAtText(props: {
  readonly checkedAt: number;
}): ReactNode {
  const relative = useCompactRelativeTime(props.checkedAt);
  return (
    <span
      className="text-ui-xs whitespace-nowrap text-muted-foreground"
      data-testid="owner-workspace-checked-at"
    >
      Folder snapshot · {relative}
    </span>
  );
}
