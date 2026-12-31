import { segmentKey } from "@/stores/chats/segment-block-ids";
import { Fragment, useContext, useMemo, type ReactNode } from "react";
import { Box, ChevronDown, ChevronRight } from "lucide-react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { ToolCallSandboxCreated } from "@traycer/protocol/persistence/epic/content-blocks";
import type { SandboxCreatedSegment } from "@/components/chat/chat-activity-groups";
import { ChatBlockNavigationAnchor } from "@/components/chat/chat-navigation-highlight";
import { ChatViewerContext } from "@/components/chat/chat-status-capabilities";
import { LiveSandboxTile } from "@/components/sandboxes/live-sandbox-status-row";
import { SandboxStateDot } from "@/components/sandboxes/sandbox-status-row";
import { SandboxTile } from "@/components/sandboxes/sandbox-tile";
import { SandboxTileList } from "@/components/sandboxes/sandbox-tile-list";
import {
  SANDBOX_DOT_TONE,
  SANDBOX_WORD_TONE,
} from "@/components/sandboxes/sandbox-tone";
import { SandboxWorker } from "@/components/sandboxes/sandbox-worker";
import {
  useSandboxPresences,
  type SandboxPresence,
} from "@/hooks/sandboxes/use-sandbox-presence";
import { useSandboxPayerLost } from "@/hooks/sandboxes/use-account-credits";
import { useSandboxesCostToday } from "@/hooks/sandboxes/use-sandboxes-cost-today";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import {
  chatAgentSandboxStateCounts,
  type ChatAgentSandboxStateCount,
} from "@/lib/sandboxes/chat-agent-sandboxes";
import {
  SANDBOX_DESTROYED_PILL,
  SANDBOX_STATUS_UNAVAILABLE_PILL,
  sandboxDestroyedPills,
  sandboxShapeTags,
  sandboxFrozenPill,
  type SandboxStatusPill,
} from "@/lib/sandboxes/sandbox-status-row";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import { cn } from "@/lib/utils";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  scopedChatOpenId,
  useChatOpenStoreScope,
} from "@/stores/chats/open-store-scope";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import { openSandboxUsageFromCard } from "@/stores/sandboxes/sandbox-usage-navigation";

/** A created sandbox beside what the app can say about it now. */
interface GroupedSandbox {
  readonly segment: SandboxCreatedSegment;
  readonly presence: SandboxPresence;
}

/**
 * The sandboxes an agent created between two messages, as one line of the
 * transcript that opens to a tile for each.
 *
 * A sandbox outlives the turn that created it, so the line keeps changing
 * after its blocks were written: state is read LIVE off the app's sandbox
 * list by the id each block stamps. The stamp names a sandbox where the list
 * cannot: a list that has not answered, and a sandbox the list no longer
 * holds, which reads Destroyed only once something says it was.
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
  const listed = presences.flatMap((presence) =>
    presence.kind === "present" ? [presence.summary] : [],
  );
  // The first sandbox names the group: later ones join it without closing it.
  const openId = segments[0].id;
  const openScope = useChatOpenStoreScope();
  const open = useToolOpenStore((state) =>
    state.openIds.has(scopedChatOpenId(openScope, openId)),
  );
  const setOpen = useToolOpenStore((state) => state.setOpen);
  const readingWidth = useReadingWidthStyle();
  const ChevronIcon = open ? ChevronDown : ChevronRight;
  return (
    <div
      // Live state, not the call's text: find has nothing here to anchor to.
      data-find-skip
      data-testid="sandbox-group-card"
      className="flex w-full flex-col gap-1"
    >
      <div className="relative isolate flex items-center gap-3">
        <SandboxAnchors sandboxes={sandboxes} />
        <span aria-hidden className="h-px min-w-3 flex-1 bg-border/60" />
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(openScope, openId, !open)}
          className="flex min-w-0 items-center gap-2 rounded-sm text-ui-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
        >
          <Box aria-hidden className="size-3.5 shrink-0" />
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
            <span className="text-foreground/85">
              {sandboxCountLabel(sandboxes.length)}
            </span>
            <SandboxGroupStates presences={presences} listed={listed} />
            {listed.length < sandboxes.length ? null : (
              <SandboxGroupCost sandboxIds={listed.map(({ id }) => id)} />
            )}
          </span>
          <ChevronIcon aria-hidden className="size-3 shrink-0" />
        </button>
        <span aria-hidden className="h-px min-w-3 flex-1 bg-border/60" />
      </div>
      {open ? (
        // muted-fill-ok: the transcript is bg-background, and the border
        // survives a --muted/--background collapse anyway.
        <div
          className={cn(
            "mx-auto w-full rounded-md border border-border/60 bg-muted/30 p-2",
            readingWidth.className,
          )}
          style={{ maxWidth: readingWidth.maxWidth }}
        >
          {presences.every((presence) => presence.kind === "ended") ? (
            <DestroyedSandboxes sandboxes={sandboxes} />
          ) : (
            <SandboxTiles sandboxes={sandboxes} />
          )}
        </div>
      ) : null}
    </div>
  );
}

function sandboxCountLabel(count: number): string {
  return count === 1 ? "1 sandbox" : `${String(count)} sandboxes`;
}

function Separator(): ReactNode {
  return (
    <span aria-hidden className="text-muted-foreground/40">
      ·
    </span>
  );
}

/** Each word once, with how many sandboxes it is said of. */
function countPills(
  pills: ReadonlyArray<SandboxStatusPill>,
): ReadonlyArray<ChatAgentSandboxStateCount> {
  return [...Map.groupBy(pills, ({ word }) => word).values()].map((same) => ({
    pill: same[0],
    count: same.length,
  }));
}

/**
 * How many sandboxes are in each state, and how many are out of credits. A
 * state they all share needs no count, and a sandbox whose state is not known
 * is in none.
 */
function SandboxGroupStates(props: {
  readonly presences: ReadonlyArray<SandboxPresence>;
  readonly listed: ReadonlyArray<SandboxSummary>;
}): ReactNode {
  const { presences, listed } = props;
  const payerLost = useSandboxPayerLost();
  // The list keeps a destroyed sandbox's row until it is next read.
  const standing = listed.filter((summary) => summary.state !== "destroyed");
  const ended = presences.filter(({ kind }) => kind === "ended").length;
  const states: ReadonlyArray<ChatAgentSandboxStateCount> = [
    ...chatAgentSandboxStateCounts(standing),
    {
      pill: SANDBOX_DESTROYED_PILL,
      count: ended + listed.length - standing.length,
    },
    ...countPills(
      standing.flatMap(
        (summary) => sandboxFrozenPill(summary, payerLost(summary)) ?? [],
      ),
    ),
    {
      pill: SANDBOX_STATUS_UNAVAILABLE_PILL,
      count: presences.filter(({ kind }) => kind === "stale").length,
    },
  ];
  return states
    .filter(({ count }) => count > 0)
    .map(({ pill, count }) => (
      <Fragment key={pill.word}>
        <Separator />
        <span
          className={cn(
            "flex items-center gap-1.5 tabular-nums",
            SANDBOX_WORD_TONE[pill.tone],
          )}
        >
          <span className={cn("flex", SANDBOX_DOT_TONE[pill.tone])}>
            <SandboxStateDot dot={pill.dot} />
          </span>
          {count === presences.length
            ? pill.word
            : `${String(count)} ${pill.word.toLowerCase()}`}
        </span>
      </Fragment>
    ));
}

/**
 * What the sandboxes cost today. Drawn only while every one of them is
 * listed: the cost list drops a destroyed sandbox, so a total without it
 * would leave its cost out.
 */
function SandboxGroupCost(props: {
  readonly sandboxIds: ReadonlyArray<string>;
}): ReactNode {
  const cost = useSandboxesCostToday(props.sandboxIds);
  return cost === null ? null : (
    <>
      <Separator />
      <span className="tabular-nums">
        {`${formatSandboxMillicredits(cost)} today`}
      </span>
    </>
  );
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
    <div className="flex flex-col gap-1.5">
      {sharedShape === null ? null : (
        <span
          data-testid="sandbox-group-shape"
          className="px-1 text-ui-xs text-muted-foreground"
        >
          {sandboxes.length === 1 ? sharedShape : `${sharedShape} each`}
        </span>
      )}
      <SandboxTileList
        tiles={sandboxes.map((sandbox, index) => ({
          id: sandbox.segment.id,
          tile: (
            <GroupedSandboxTile
              sandbox={sandbox}
              shape={sharedShape === null ? shapes[index] : null}
            />
          ),
        }))}
      />
    </div>
  );
}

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
        worker={<SandboxWorker hostId={sandbox.hostId} />}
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
      worker={<SandboxWorker hostId={sandbox.hostId} />}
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

/** What is left to say of sandboxes that were all destroyed: what ended each. */
function DestroyedSandboxes(props: {
  readonly sandboxes: ReadonlyArray<GroupedSandbox>;
}): ReactNode {
  const viewerUserId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  return (
    <ul className="m-0 list-none px-1 py-0">
      {props.sandboxes.map(({ segment, presence }) => (
        <li
          key={segmentKey(segment)}
          className="flex min-w-0 flex-wrap items-center gap-x-3 py-0.5 text-ui-sm text-muted-foreground"
        >
          <DestroyedSandboxName sandbox={segment.sandbox} />
          <span className="flex min-w-0 flex-1 items-center">
            <SandboxWorker hostId={segment.sandbox.hostId} />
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
  );
}

/**
 * Lands a jump to any of the sandboxes on the one line drawn for them all.
 * They lie behind the line instead of wrapping it, so a sandbox that joins
 * the group leaves the line's button, and the focus on it, in place.
 */
function SandboxAnchors(props: {
  readonly sandboxes: ReadonlyArray<GroupedSandbox>;
}): ReactNode {
  return props.sandboxes.map(({ segment }) => (
    <div
      key={segmentKey(segment)}
      className="pointer-events-none absolute inset-0 -z-10"
    >
      <ChatBlockNavigationAnchor
        blockId={segment.id}
        segment={segment}
        className="h-full"
      >
        <span />
      </ChatBlockNavigationAnchor>
    </div>
  ));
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
