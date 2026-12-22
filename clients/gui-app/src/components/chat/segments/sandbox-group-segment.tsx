import { useContext, useMemo, useState, type ReactNode } from "react";
import { Box, ChevronRight } from "lucide-react";
import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { ToolCallSandboxCreated } from "@traycer/protocol/persistence/epic/content-blocks";
import type { SandboxCreatedSegment } from "@/components/chat/chat-activity-groups";
import { ChatBlockNavigationAnchor } from "@/components/chat/chat-navigation-highlight";
import { ChatViewerContext } from "@/components/chat/chat-status-capabilities";
import { LiveSandboxTile } from "@/components/sandboxes/live-sandbox-status-row";
import { SandboxStateDot } from "@/components/sandboxes/sandbox-status-row";
import { SandboxTile } from "@/components/sandboxes/sandbox-tile";
import { SandboxTileList } from "@/components/sandboxes/sandbox-tile-list";
import { SandboxWorker } from "@/components/sandboxes/sandbox-worker";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  useSandboxPresences,
  type SandboxPresence,
} from "@/hooks/sandboxes/use-sandbox-presence";
import { useSandboxesCostToday } from "@/hooks/sandboxes/use-sandboxes-cost-today";
import {
  SANDBOX_STATUS_UNAVAILABLE_PILL,
  sandboxDestroyedPills,
  sandboxShapeTags,
  sandboxStatePill,
  type SandboxStatusPill,
} from "@/lib/sandboxes/sandbox-status-row";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import { cn } from "@/lib/utils";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useAuthStore } from "@/stores/auth/auth-store";
import { openSandboxUsageFromCard } from "@/stores/sandboxes/sandbox-usage-navigation";

/** A created sandbox beside what the app can say about it now. */
interface GroupedSandbox {
  readonly segment: SandboxCreatedSegment;
  readonly presence: SandboxPresence;
}

/**
 * The sandboxes an agent created between two messages, as one card: a tile
 * for each, added in place as the agent creates more.
 *
 * A sandbox outlives the turn that created it, so the card keeps changing
 * after its blocks were written: state is read LIVE off the app's sandbox
 * list by the id each block stamps. The stamp names a sandbox where the list
 * cannot: a list that has not answered, and a sandbox the list no longer
 * holds, which reads Destroyed only once something says it was. Once every
 * one of them was destroyed the card is a single line.
 */
export function SandboxGroupSegment(props: {
  readonly segments: ReadonlyArray<SandboxCreatedSegment>;
}): ReactNode {
  const { segments } = props;
  const stamps = useMemo(
    () => segments.map((segment) => segment.sandbox),
    [segments],
  );
  const presences = useSandboxPresences(stamps);
  const sandboxes = segments.map((segment, index) => ({
    segment,
    presence: presences[index],
  }));
  return (
    <div
      // Live state, not the call's text: find has nothing here to anchor to.
      data-find-skip
      data-testid="sandbox-group-card"
      // muted-fill-ok: the transcript is bg-background, and the border
      // survives a --muted/--background collapse anyway.
      className="rounded-md border border-border/40 bg-muted/30"
    >
      {presences.every((presence) => presence.kind === "ended") ? (
        <DestroyedSandboxes sandboxes={sandboxes} />
      ) : (
        <SandboxTiles sandboxes={sandboxes} />
      )}
    </div>
  );
}

function sandboxCountLabel(count: number): string {
  return count === 1 ? "1 sandbox" : `${String(count)} sandboxes`;
}

/** The size from the live row, else from the stamp. */
function shapeOf({ segment, presence }: GroupedSandbox): string {
  return sandboxShapeTags(
    presence.kind === "present" || presence.kind === "stale"
      ? presence.summary
      : segment.sandbox,
  ).join(" · ");
}

function SandboxTiles(props: {
  readonly sandboxes: ReadonlyArray<GroupedSandbox>;
}): ReactNode {
  const { sandboxes } = props;
  const shapes = sandboxes.map(shapeOf);
  const sharedShape = shapes.every((shape) => shape === shapes[0])
    ? shapes[0]
    : null;
  return (
    <div className="@container/sandbox-tiles">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 px-3 pt-2 pb-1.5">
        <Box aria-hidden className="size-4 shrink-0 text-foreground" />
        <span className="shrink-0 text-ui-sm font-semibold text-foreground">
          {sandboxCountLabel(sandboxes.length)}
        </span>
        {sharedShape === null ? null : (
          <span
            data-testid="sandbox-group-shape"
            className="order-last w-full pl-6.5 text-ui-xs text-muted-foreground @lg/sandbox-tiles:order-none @lg/sandbox-tiles:w-auto @lg/sandbox-tiles:pl-0"
          >
            {sandboxes.length === 1 ? sharedShape : `${sharedShape} each`}
          </span>
        )}
        <SandboxGroupStatus sandboxes={sandboxes} />
      </div>
      <div className="px-2 pb-2">
        <SandboxTileList
          tiles={sandboxes.map((sandbox, index) => ({
            id: sandbox.segment.id,
            tile: (
              <ChatBlockNavigationAnchor
                blockId={sandbox.segment.id}
                className="h-full"
              >
                <GroupedSandboxTile
                  sandbox={sandbox}
                  shape={sharedShape === null ? shapes[index] : null}
                />
              </ChatBlockNavigationAnchor>
            ),
          }))}
        />
      </div>
    </div>
  );
}

/**
 * How many are coming up, and what they cost today once none is. The cost list
 * drops a destroyed sandbox, so a card that lost one shows no total rather
 * than one that leaves its cost out.
 */
function SandboxGroupStatus(props: {
  readonly sandboxes: ReadonlyArray<GroupedSandbox>;
}): ReactNode {
  const listed = props.sandboxes.flatMap(({ presence }) =>
    presence.kind === "present" ? [presence.summary] : [],
  );
  const comingUp = listed.filter(
    (summary) =>
      sandboxCapacityWait(summary) === null &&
      (summary.state === "creating" ||
        summary.state === "resuming" ||
        summary.state === "starting"),
  );
  if (comingUp.length > 0) {
    const words = new Set(
      comingUp.map((summary) => sandboxStatePill(summary).word.toLowerCase()),
    );
    const [word] = words;
    return (
      <span
        data-testid="sandbox-group-status"
        className="ml-auto flex shrink-0 items-center gap-1.5 text-ui-xs text-info-foreground tabular-nums"
      >
        <SandboxStateDot dot="pulse" />
        {`${String(comingUp.length)} ${words.size === 1 ? word : "starting"}`}
      </span>
    );
  }
  return listed.length < props.sandboxes.length ? null : (
    <SandboxGroupCost sandboxIds={listed.map((summary) => summary.id)} />
  );
}

function SandboxGroupCost(props: {
  readonly sandboxIds: ReadonlyArray<string>;
}): ReactNode {
  const cost = useSandboxesCostToday(props.sandboxIds);
  return cost === null ? null : (
    <span
      data-testid="sandbox-group-status"
      className="ml-auto shrink-0 text-ui-xs text-muted-foreground tabular-nums"
    >
      {`${formatSandboxMillicredits(cost)} today`}
    </span>
  );
}

/** A sandbox in one of these states will not be given a worker. */
const PAST_WORKERS: ReadonlySet<HostSandboxState> = new Set([
  "destroying",
  "destroyed",
  "failed",
  "released",
]);

function GroupedSandboxTile(props: {
  readonly sandbox: GroupedSandbox;
  readonly shape: string | null;
}): ReactNode {
  const { segment, presence } = props.sandbox;
  const { sandbox } = segment;
  const epic = useMaybeOpenEpicHandle();
  const viewer = useContext(ChatViewerContext);
  const viewerUserId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  if (presence.kind === "present") {
    return (
      <LiveSandboxTile
        summary={presence.summary}
        creatingSince={segment.startedAt}
        readOnly={viewer}
        worker={
          <SandboxWorker
            hostId={sandbox.hostId}
            // A viewer may not be able to see the worker's chat.
            absent={
              viewer || PAST_WORKERS.has(presence.summary.state)
                ? null
                : "No worker yet"
            }
          />
        }
        shape={props.shape}
      />
    );
  }
  // The row's own name while the list still has one, since a sandbox can be
  // renamed; the stamp's once it does not.
  const name =
    presence.kind === "stale" ? presence.summary.displayName : sandbox.name;
  return (
    <SandboxTile
      name={name}
      pills={unlistedPills(presence, viewerUserId)}
      timer={null}
      worker={<SandboxWorker hostId={sandbox.hostId} absent={null} />}
      shape={props.shape}
      cost={null}
      onSelect={
        epic === null
          ? null
          : () => openSandboxUsageFromCard(epic.epicId, sandbox.sandboxId, name)
      }
      actions={null}
      notice={null}
      quiet={presence.kind === "ended"}
    />
  );
}

/**
 * What a tile says of a sandbox without a live row. A row kept through a
 * failed read says its status is unavailable; a list that has not answered,
 * or answers without the sandbox, claims nothing.
 */
function unlistedPills(
  presence: Exclude<SandboxPresence, { kind: "present" }>,
  viewerUserId: string | null,
): readonly SandboxStatusPill[] {
  switch (presence.kind) {
    case "stale":
      return [SANDBOX_STATUS_UNAVAILABLE_PILL];
    case "ended":
      return sandboxDestroyedPills(presence.end, viewerUserId);
    case "unknown":
      return [];
  }
}

/** The card once every sandbox on it was destroyed: one line that opens. */
function DestroyedSandboxes(props: {
  readonly sandboxes: ReadonlyArray<GroupedSandbox>;
}): ReactNode {
  const { sandboxes } = props;
  const [open, setOpen] = useState(false);
  const viewerUserId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <SandboxAnchors sandboxes={sandboxes}>
        <div className="px-2 py-1">
          <CollapsibleTrigger
            variant="quiet"
            className="flex w-full min-w-0 items-center text-left text-ui-sm"
          >
            <Box aria-hidden className="size-4 shrink-0" />
            <span className="shrink-0 font-medium">
              {sandboxCountLabel(sandboxes.length)}
            </span>
            <span className="min-w-0 flex-1 truncate text-ui-xs">
              Destroyed
            </span>
            <ChevronRight
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 transition-transform",
                open && "rotate-90",
              )}
            />
          </CollapsibleTrigger>
        </div>
      </SandboxAnchors>
      <CollapsibleContent>
        <ul className="m-0 list-none border-t border-border/40 px-3 py-1.5">
          {sandboxes.map(({ segment, presence }) => (
            <li
              key={segment.id}
              className="flex min-w-0 flex-wrap items-center gap-x-3 py-0.5 text-ui-sm text-muted-foreground"
            >
              <DestroyedSandboxName sandbox={segment.sandbox} />
              <span className="flex min-w-0 flex-1 items-center">
                <SandboxWorker hostId={segment.sandbox.hostId} absent={null} />
              </span>
              <span className="shrink-0 text-ui-xs">
                {presence.kind === "ended"
                  ? sandboxDestroyedPills(presence.end, viewerUserId)
                      .slice(1)
                      .map((pill) => pill.word)
                      .join(" · ")
                  : null}
              </span>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Lands a jump to any of the sandboxes on the one thing drawn for them all. */
function SandboxAnchors(props: {
  readonly sandboxes: ReadonlyArray<GroupedSandbox>;
  readonly children: ReactNode;
}): ReactNode {
  return props.sandboxes.reduce(
    (inner, { segment }) => (
      <ChatBlockNavigationAnchor blockId={segment.id}>
        {inner}
      </ChatBlockNavigationAnchor>
    ),
    props.children,
  );
}

/** A destroyed sandbox's name, which still opens what it cost. */
function DestroyedSandboxName(props: {
  readonly sandbox: ToolCallSandboxCreated;
}): ReactNode {
  const { sandboxId, name } = props.sandbox;
  const epic = useMaybeOpenEpicHandle();
  if (epic === null) return <span className="min-w-0 truncate">{name}</span>;
  return (
    <button
      type="button"
      aria-label={`View usage for ${name}`}
      aria-haspopup="dialog"
      className="min-w-0 truncate rounded-sm underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      onClick={() => openSandboxUsageFromCard(epic.epicId, sandboxId, name)}
    >
      {name}
    </button>
  );
}
