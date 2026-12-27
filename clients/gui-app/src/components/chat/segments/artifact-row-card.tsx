import {
  useCallback,
  useEffect,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { PanelsTopLeft, TextQuote } from "lucide-react";
import {
  useArtifactExpanded,
  useArtifactExpansion,
} from "@/components/artifacts/artifact-expanded-context";
import { appendArtifactMentionToDraft } from "@/components/chat/quote/append-artifact-quote-to-draft";
import { ArtifactExpansion } from "@/components/artifacts/artifact-expansion";
import type { ToolCallArtifactStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import type { HtmlArtifactVersionSelection } from "@traycer/protocol/host/epic/html-artifact-versions";
import type { ChatAttachmentScopeValue } from "@/components/chat/chat-attachment-scope-context";
import { ArtifactPagesFrame } from "@/components/html-artifact/artifact-pages-frame";
import { HtmlArtifactCommentSurface } from "@/components/html-artifact/html-artifact-comment-surface";
import { SpriteSheetPreviewAction } from "@/components/html-artifact/sprite-sheet-preview-action";
import { HtmlArtifactLinks } from "@/components/html-artifact/html-artifact-links";
import { HtmlArtifactVersionPicker } from "@/components/html-artifact/html-artifact-version-picker";
import { useChatCollapsibleTileInstanceId } from "@/stores/chats/chat-find-force-store-context";
import { useArtifactDragSource } from "@/components/epic-canvas/dnd/use-artifact-drag-source";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { HtmlArtifactDownloadButton } from "@/components/html-artifact/html-artifact-download-button";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useHtmlArtifactVersion } from "@/hooks/epic/use-epic-html-artifact-version";
import type { PagePlacement } from "@/hooks/epic/use-index-artifact-content";
import type { CardPick } from "./artifact-row-state";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useShortLandscape } from "@/hooks/ui/use-short-landscape";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { SandboxSize, SandboxStatus } from "@/lib/sandbox/bridge-host";
import { cn } from "@/lib/utils";

const MIN_PAGE_HEIGHT_PX = 80;
const MAX_PAGE_HEIGHT_PX = 4000;

/** How much of an artifact a phone's chat shows, upright and on its side. */
const PHONE_PREVIEW_HEIGHT_PX = 240;
const PHONE_SIDEWAYS_PREVIEW_HEIGHT_PX = 140;

/** How long a page keeps one height before its card gives up unused room. */
const HEIGHT_SETTLE_MS = 500;

/**
 * The height each phone card's page settled at, by its tool call. A card
 * scrolled out of the chat unmounts, and one scrolled back to has its height at
 * once.
 */
const settledHeights = new Map<string, number>();

/**
 * The room a phone's card keeps for its page. Most pages fill the preview, so
 * it is the whole preview until a shorter page has settled: a page still
 * arriving, or drawing itself after its load, does not move the chat.
 */
function useRoomKept(
  toolCallId: string,
  height: number | null,
  previewHeight: number | null,
): number {
  const settled = useDebouncedValue(
    previewHeight === null ? null : height,
    HEIGHT_SETTLE_MS,
  );
  useEffect(() => {
    if (settled !== null) settledHeights.set(toolCallId, settled);
  }, [toolCallId, settled]);
  if (previewHeight === null) return 0;
  return Math.min(previewHeight, settled ?? previewHeight);
}

function usePreviewHeight(): number | null {
  const phone = useIsMobileViewport();
  const sideways = useShortLandscape();
  if (!phone) return null;
  return sideways ? PHONE_SIDEWAYS_PREVIEW_HEIGHT_PX : PHONE_PREVIEW_HEIGHT_PX;
}

export type ArtifactFrameSource = Extract<SandboxSource, { kind: "artifact" }>;

/** The page a card shows, and what its controls read. */
export interface CardPageView {
  readonly kind: "page";
  readonly source: ArtifactFrameSource;
  /** The version on show as the picker reads it: `null` is the current one. */
  readonly selected: HtmlArtifactVersionSelection | null;
  /** The capture's bytes are gone, so the card stands in the current version. */
  readonly captureMissing: boolean;
  /** Whether the artifact is an html artifact, whose history is listed. */
  readonly html: boolean;
  /** The bundle the artifact serves now, `null` where none is known. */
  readonly live: HtmlArtifactVersionSelection | null;
  /** Where the page is held to be; see `HtmlArtifactLinks`. */
  readonly pagePlacement: PagePlacement | null;
  /** Whether the card may open the artifact in a tile now. */
  readonly openable: boolean;
}

/** A chosen version that cannot be shown, with the picker to choose again. */
export interface VersionUnavailableView {
  readonly kind: "version-unavailable";
  /** The version chosen, as the picker reads it: `null` is the current one. */
  readonly selected: HtmlArtifactVersionSelection | null;
  readonly html: boolean;
  readonly live: HtmlArtifactVersionSelection | null;
}

export type ArtifactRowView =
  | { readonly kind: "deleted" | "loading" | "unavailable" }
  | CardPageView
  | VersionUnavailableView;

/** What a card says where it has no page to show. */
const CARD_NOTICES: Readonly<
  Record<
    Exclude<ArtifactRowView["kind"], "page" | "version-unavailable">,
    string
  >
> = {
  deleted: "This artifact was deleted.",
  loading: "Loading artifact",
  unavailable: "Artifact unavailable.",
};

/**
 * A chat turn's artifact card: its page, or what stands in for it. Its size
 * and a crashed page's reload are kept across whatever it shows.
 */
export function ArtifactRowBody(props: {
  readonly toolCallId: string;
  readonly stamp: ToolCallArtifactStamp;
  readonly scope: ChatAttachmentScopeValue;
  readonly view: ArtifactRowView;
  readonly pick: CardPick;
  readonly onPick: (version: HtmlArtifactVersionSelection | null) => void;
}) {
  const { view, toolCallId } = props;
  const viewTabId = useEpicViewTabId();
  const previewHeight = usePreviewHeight();
  // `null` until the page has measured itself.
  const [height, setHeight] = useState<number | null>(() =>
    previewHeight === null ? null : (settledHeights.get(toolCallId) ?? null),
  );
  const [crashedSource, setCrashedSource] = useState<SandboxSource | null>(
    null,
  );
  const [generation, setGeneration] = useState(0);
  const source = view.kind === "page" ? view.source : null;
  const handleStatus = useCallback(
    (status: SandboxStatus): void => {
      if (status === "crashed") setCrashedSource(source);
    },
    [source],
  );
  const handleSize = useCallback((size: SandboxSize): void => {
    if (size.height === null) return;
    setHeight(
      Math.min(MAX_PAGE_HEIGHT_PX, Math.max(MIN_PAGE_HEIGHT_PX, size.height)),
    );
  }, []);
  // A failed read can outlast the normal height settling delay. Keep the
  // space the reader saw even if the page eventually turns out to be short.
  const [retryRoom, setRetryRoom] = useState(0);
  const roomKept = useRoomKept(toolCallId, height, previewHeight);
  const reserved = Math.max(roomKept, Math.min(retryRoom, previewHeight ?? 0));

  let content: ReactNode;
  if (view.kind === "version-unavailable") {
    content = (
      <div className="flex flex-col items-start gap-2 p-4 text-ui-sm text-muted-foreground">
        <span>This version can't be shown here.</span>
        {viewTabId === null ? null : (
          <CardVersionPicker
            epicId={props.scope.epicId}
            artifactId={props.stamp.artifactId}
            html={view.html}
            live={view.live}
            selected={view.selected}
            onPick={props.onPick}
          />
        )}
      </div>
    );
  } else if (view.kind !== "page") {
    content = (
      <div className="p-4 text-ui-sm text-muted-foreground">
        {CARD_NOTICES[view.kind]}
      </div>
    );
  } else if (crashedSource === view.source) {
    content = (
      <div className="flex flex-col items-start gap-2 p-4 text-ui-sm text-muted-foreground">
        <span>This artifact stopped responding.</span>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setCrashedSource(null);
            setHeight(null);
            setGeneration((value) => value + 1);
          }}
        >
          Reload
        </Button>
      </div>
    );
  } else {
    content = (
      <CardPage
        key={generation}
        toolCallId={toolCallId}
        stamp={props.stamp}
        scope={props.scope}
        viewTabId={viewTabId}
        view={view}
        pick={props.pick}
        height={height ?? MIN_PAGE_HEIGHT_PX}
        previewHeight={previewHeight}
        onPageWaiting={() => setRetryRoom(reserved)}
        onSize={handleSize}
        onStatus={handleStatus}
        onPick={props.onPick}
      />
    );
  }

  const showsPage = view.kind === "page" || view.kind === "loading";
  const cut =
    view.kind === "page" &&
    previewHeight !== null &&
    height !== null &&
    height > previewHeight;
  return (
    <figure
      aria-label={`Artifact: ${props.stamp.title}`}
      data-testid="artifact-row"
      data-find-skip=""
      data-quote-exclude=""
      className={cn(
        "m-0 flex min-h-(--room-kept) w-full flex-col",
        // With a line above the page, the preview is still no taller.
        cut && "max-h-(--preview-height) overflow-clip",
      )}
      style={
        {
          "--room-kept": `${String(showsPage ? reserved : 0)}px`,
          "--preview-height": `${String(previewHeight ?? 0)}px`,
        } as CSSProperties
      }
    >
      {content}
    </figure>
  );
}

/**
 * The page on show with the card's controls. In a task view the card carries
 * the tile's version picker; outside one there is no version history and
 * nowhere for a comment to go, so it is the plain page with its actions.
 */
function CardPage(props: {
  readonly toolCallId: string;
  readonly stamp: ToolCallArtifactStamp;
  readonly scope: ChatAttachmentScopeValue;
  readonly viewTabId: string | null;
  readonly view: CardPageView;
  readonly pick: CardPick;
  readonly height: number;
  /** Where a phone's chat cuts a longer page; `null` shows all of it. */
  readonly previewHeight: number | null;
  readonly onPageWaiting: () => void;
  readonly onSize: (size: SandboxSize) => void;
  readonly onStatus: (status: SandboxStatus) => void;
  readonly onPick: (version: HtmlArtifactVersionSelection | null) => void;
}) {
  const { stamp, scope, viewTabId, view, previewHeight } = props;
  const { source, selected } = view;
  const tileInstanceId = useChatCollapsibleTileInstanceId();
  const caption =
    view.captureMissing && props.pick.kind === "capture" ? (
      <figcaption className="mb-2 text-ui-xs text-muted-foreground">
        Showing latest
      </figcaption>
    ) : null;
  const phone = useIsMobileViewport();
  const artifact: CardArtifact = {
    id: source.artifactId,
    type: "html",
    name: stamp.title,
    hostId: scope.hostId,
  };
  const openInTile = useOpenCardArtifact(scope.epicId, artifact, selected);
  const open = (): void => {
    if (view.openable) openInTile();
  };
  const cut = previewHeight !== null && props.height > previewHeight;
  const height = cut ? previewHeight : props.height;
  const openArtifact = (
    <OpenArtifactButton
      epicId={scope.epicId}
      artifact={artifact}
      htmlVersion={selected}
      openable={view.openable}
      onOpen={open}
    />
  );
  // A phone's card is a preview: everything else is on the artifact's own tile.
  const actions = phone ? (
    openArtifact
  ) : (
    <>
      {view.html && selected === null ? (
        <SpriteSheetPreviewAction taskId={scope.epicId} source={source} />
      ) : null}
      <HtmlArtifactDownloadButton
        source={source}
        title={stamp.title}
        hostId={scope.hostId}
      />
      {openArtifact}
    </>
  );
  if (viewTabId !== null) {
    // One surface whatever version is on show, so moving between versions,
    // by a pick or by a save that leaves the capture behind, never takes down
    // the raise or a draft. Comments anchor to the live page, as in the tile:
    // only the version the artifact serves now takes one, and an older one
    // keeps the toggle in its place, unavailable.
    return (
      <HtmlArtifactLinks
        epicId={scope.epicId}
        viewTabId={viewTabId}
        pagePlacement={view.pagePlacement}
      >
        <HtmlArtifactCommentSurface
          draftOwner={tileInstanceId}
          commentCardId={props.toolCallId}
          epicId={scope.epicId}
          artifactId={stamp.artifactId}
          artifactTitle={stamp.title}
          hostId={scope.hostId}
          viewTabId={viewTabId}
          source={source}
          caption={caption}
          height={height}
          onCutPress={cut ? open : undefined}
          className="w-full"
          onPageWaiting={props.onPageWaiting}
          onSize={props.onSize}
          onStatus={props.onStatus}
          toolbarControls={
            <>
              {phone ? null : (
                <CardVersionActions
                  scope={scope}
                  stamp={stamp}
                  view={view}
                  onPick={props.onPick}
                />
              )}
              {actions}
            </>
          }
          menuItems={undefined}
          raiseToComment
          commentable={selected === null}
        />
      </HtmlArtifactLinks>
    );
  }
  return (
    <ArtifactExpansion title={stamp.title} commentsInline>
      {caption}
      <HtmlArtifactLinks
        epicId={scope.epicId}
        viewTabId={null}
        pagePlacement={view.pagePlacement}
      >
        <ArtifactPagesFrame
          source={source}
          title={stamp.title}
          className="w-full"
          height={height}
          onCutPress={cut ? open : undefined}
          commenting={false}
          onCommentPage={null}
          onPageWaiting={props.onPageWaiting}
          onSize={props.onSize}
          onStatus={props.onStatus}
          onBridge={null}
          onTextSelection={null}
          onFrame={null}
          overlay={null}
          sourceEquivalent={undefined}
          toolbarControls={actions}
        />
      </HtmlArtifactLinks>
    </ArtifactExpansion>
  );
}

/** The tile's version picker, over the version this card holds. */
function CardVersionPicker(props: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly html: boolean;
  readonly live: HtmlArtifactVersionSelection | null;
  readonly selected: HtmlArtifactVersionSelection | null;
  readonly onPick: (version: HtmlArtifactVersionSelection | null) => void;
}) {
  const version = useHtmlArtifactVersion({
    epicId: props.epicId,
    artifactId: props.artifactId,
    html: props.html,
    live: props.live,
    pinned: props.selected,
    onSelect: props.onPick,
  });
  return <HtmlArtifactVersionPicker version={version} />;
}

function CardVersionActions(props: {
  readonly scope: ChatAttachmentScopeValue;
  readonly stamp: ToolCallArtifactStamp;
  readonly view: CardPageView;
  readonly onPick: (version: HtmlArtifactVersionSelection | null) => void;
}) {
  const { scope, stamp, view } = props;
  const expansion = useArtifactExpansion();
  const coarsePointer = useCoarsePointer();
  function quoteInChat(): void {
    if (expansion?.expanded) expansion.collapse();
    appendArtifactMentionToDraft(
      { epicId: scope.epicId, chatId: scope.chatId },
      {
        epicId: scope.epicId,
        artifactId: stamp.artifactId,
        artifactKind: "html",
        artifactTitle: stamp.title,
        artifactStatus: null,
      },
    );
  }
  return (
    <>
      <CardVersionPicker
        epicId={scope.epicId}
        artifactId={stamp.artifactId}
        html={view.html}
        live={view.live}
        selected={view.selected}
        onPick={props.onPick}
      />
      <TooltipWrapper
        label="Quote in chat"
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <Button
          type="button"
          variant="ghost"
          size={coarsePointer ? "icon-touch" : "icon-sm"}
          aria-label="Quote in chat"
          onClick={quoteInChat}
        >
          <TextQuote className="size-4" />
        </Button>
      </TooltipWrapper>
    </>
  );
}

/** The artifact a card shows, as the tile it opens names it. */
interface CardArtifact {
  readonly id: string;
  readonly type: "html";
  readonly name: string;
  readonly hostId: string;
}

/**
 * Opens the tile on `htmlVersion`: the version the card shows, or `null`
 * (Latest) when that is the artifact's current version, so the tile reads as
 * Latest and follows the next save instead of freezing on the bundle that
 * happened to be current at the click.
 */
function useOpenCardArtifact(
  epicId: string,
  artifact: CardArtifact,
  htmlVersion: HtmlArtifactVersionSelection | null,
): () => void {
  const { openTile } = useEpicTileNavigation();
  return () =>
    openTile(
      {
        node: {
          ...artifact,
          instanceId: crypto.randomUUID(),
          ...(htmlVersion === null ? {} : { htmlVersion }),
        },
        target: { epicId },
        gesture: "explicit",
        modifiers: null,
        placement: null,
        // One tile per artifact, like every other opener. A tile that is
        // already open adopts this card's version on the hit, Latest included
        // (`executeTileOpen`), so it shows what the card shows.
        dedupe: true,
        source: "direct_ui",
        adoptHtmlVersion: true,
      },
      "user",
    );
}

function OpenArtifactButton(props: {
  readonly epicId: string;
  readonly artifact: CardArtifact;
  /** The version the tile opens on when the button is dragged to a pane. */
  readonly htmlVersion: HtmlArtifactVersionSelection | null;
  readonly openable: boolean;
  readonly onOpen: () => void;
}) {
  const { artifact } = props;
  const look = useOpenButtonLook(artifact.name);
  const viewTabId = useEpicViewTabId();
  // The expanded view covers the panes, so a drag would have nowhere to land.
  const expanded = useArtifactExpanded();
  const { isDraggable, setNodeRef, listeners, isDragging } =
    useArtifactDragSource({
      epicId: props.epicId,
      viewTabId,
      identity: { ...artifact, shownHtmlVersion: props.htmlVersion },
      enabled: !expanded && props.openable,
    });
  const grabCursor = isDragging ? "cursor-grabbing" : "cursor-grab";
  return (
    <TooltipWrapper
      label="Open in panel"
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        ref={setNodeRef}
        {...listeners}
        // Enter and Space open the tile. The root KeyboardSensor's listener
        // would make them start a drag instead.
        onKeyDown={undefined}
        type="button"
        variant={look.variant}
        size={look.size}
        className={isDraggable ? grabCursor : undefined}
        aria-label={look.label}
        disabled={!props.openable}
        onClick={props.onOpen}
      >
        <PanelsTopLeft className="size-4" />
        {look.text}
      </Button>
    </TooltipWrapper>
  );
}

/** One of a row of icons, or on a phone the one button over the preview. */
function useOpenButtonLook(title: string) {
  const phone = useIsMobileViewport();
  const coarsePointer = useCoarsePointer();
  if (phone)
    return {
      variant: "outline",
      size: "sm",
      label: `Open ${title}`,
      text: "Open",
    } as const;
  return {
    variant: "ghost",
    size: coarsePointer ? "icon-touch" : "icon-sm",
    label: "Open in panel",
    text: null,
  } as const;
}
