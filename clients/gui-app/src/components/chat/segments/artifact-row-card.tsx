import { useCallback, useState, type ReactNode } from "react";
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
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { SandboxSize, SandboxStatus } from "@/lib/sandbox/bridge-host";

const MIN_PAGE_HEIGHT_PX = 80;
const MAX_PAGE_HEIGHT_PX = 4000;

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
  const { view } = props;
  const viewTabId = useEpicViewTabId();
  const [height, setHeight] = useState(MIN_PAGE_HEIGHT_PX);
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
            setHeight(MIN_PAGE_HEIGHT_PX);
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
        toolCallId={props.toolCallId}
        stamp={props.stamp}
        scope={props.scope}
        viewTabId={viewTabId}
        view={view}
        pick={props.pick}
        height={height}
        onSize={handleSize}
        onStatus={handleStatus}
        onPick={props.onPick}
      />
    );
  }

  return (
    <figure
      aria-label={`Artifact: ${props.stamp.title}`}
      data-testid="artifact-row"
      data-find-skip=""
      data-quote-exclude=""
      className="m-0 flex w-full flex-col"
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
  readonly onSize: (size: SandboxSize) => void;
  readonly onStatus: (status: SandboxStatus) => void;
  readonly onPick: (version: HtmlArtifactVersionSelection | null) => void;
}) {
  const { stamp, scope, viewTabId, view } = props;
  const { source, selected } = view;
  const tileInstanceId = useChatCollapsibleTileInstanceId();
  const caption =
    view.captureMissing && props.pick.kind === "capture" ? (
      <figcaption className="mb-2 text-ui-xs text-muted-foreground">
        Showing latest
      </figcaption>
    ) : null;
  const phone = useIsMobileViewport();
  const openArtifact = (
    <OpenArtifactButton
      source={source}
      scope={scope}
      title={stamp.title}
      htmlVersion={selected}
    />
  );
  // A phone's card is a preview: everything else is on the artifact's own tile.
  const actions = phone ? (
    openArtifact
  ) : (
    <>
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
          height={props.height}
          className="w-full"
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
          height={props.height}
          commenting={false}
          onCommentPage={null}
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

function OpenArtifactButton(props: {
  readonly source: ArtifactFrameSource;
  readonly scope: ChatAttachmentScopeValue;
  readonly title: string;
  /**
   * The version Open in panel opens the tile on, clicked or dragged: the one
   * this card shows, or `null` (Latest) when that is the artifact's current
   * version, so the tile reads as Latest and follows the next save instead of
   * freezing on the bundle that happened to be current at the click.
   */
  readonly htmlVersion: HtmlArtifactVersionSelection | null;
}) {
  const { openTile } = useEpicTileNavigation();
  const look = useOpenButtonLook(props.title);
  const viewTabId = useEpicViewTabId();
  // The expanded view covers the panes, so a drag would have nowhere to land.
  const expanded = useArtifactExpanded();
  const artifact = {
    id: props.source.artifactId,
    type: "html" as const,
    name: props.title,
    hostId: props.scope.hostId,
  };
  const { isDraggable, setNodeRef, listeners, isDragging } =
    useArtifactDragSource({
      epicId: props.scope.epicId,
      viewTabId,
      identity: { ...artifact, shownHtmlVersion: props.htmlVersion },
      enabled: !expanded,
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
        onClick={() => {
          openTile(
            {
              node: {
                ...artifact,
                instanceId: crypto.randomUUID(),
                ...(props.htmlVersion === null
                  ? {}
                  : { htmlVersion: props.htmlVersion }),
              },
              target: { epicId: props.scope.epicId },
              gesture: "explicit",
              modifiers: null,
              placement: null,
              // One tile per artifact, like every other opener. A tile that
              // is already open adopts this card's version on the hit, Latest
              // included (`executeTileOpen`), so it shows what the card shows.
              dedupe: true,
              source: "direct_ui",
              adoptHtmlVersion: true,
            },
            "user",
          );
        }}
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
