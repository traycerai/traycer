/**
 * The one intent shape every tile open is expressed in, and the one plan shape
 * the resolver answers with.
 *
 * Nothing here touches a store: `resolve-tile-open.ts` turns an intent plus
 * settings/canvas/viewport into a {@link TileOpenPlan}, and the executor
 * is the only thing that runs one.
 */
import type { AnalyticsSource } from "@/lib/analytics";
import type { EdgeDropPosition } from "@/stores/epics/canvas/tile-tree";
import type { TileKindId } from "@/stores/epics/canvas/tile-kinds";
import type { ChatPlacementAuthority } from "@/lib/chats/chat-placement-authority";
import type { ChatPublication } from "@/lib/chats/chat-publication";
import type {
  EpicCanvasTileRef,
  TileRefButChat,
} from "@/stores/epics/canvas/types";

/**
 * What the user did. `explicit` covers every deliberate open that is not a
 * click (button, palette, keyboard, drag-and-drop); `host` is a tile the host
 * pushed at us with no gesture behind it at all.
 */
export type TileOpenGesture = "single" | "double" | "explicit" | "host";

export interface TileOpenModifiers {
  readonly shift: boolean;
  readonly alt: boolean;
  readonly middle: boolean;
}

/**
 * The category a tile KIND places under. Placement is configured per
 * category, never per tile kind, and every tile on the canvas belongs to
 * exactly one of these - they are what category affinity groups by.
 */
export type TileCategory = "content" | "conversation" | "browser";

/**
 * A category an OPEN places under that no tile kind maps to: the tile is a
 * plain `chat`, but the open was a `/btw` side chat, and "where does an aside
 * land relative to its conversation" is a different question from "where
 * does a new agent land". Carried on the placement (`beside`), never derived
 * from the node, so an open that is not an aside can never claim its row.
 */
export type AnchoredTileCategory = "side-chat";

/** Everything the tile placement setting has a row for. */
export type TilePlacementCategory = TileCategory | AnchoredTileCategory;

/**
 * A placement the caller already decided: a drop position, a PaneOpener's own
 * pane, an Electron popup's originating pane. Overrides the setting.
 *
 * `beside` is the half-decided case: the caller names the pane the open is
 * relative to and the category whose setting row applies, and the setting
 * still decides tab-versus-split - a tab in that pane, or a split to its
 * right. A side chat is read next to the conversation it was asked from
 * whichever the user picked; the row only says how "next to" is drawn.
 */
export type ExplicitTilePlacement =
  | {
      readonly kind: "tab";
      readonly paneId: string;
      readonly index: number | null;
    }
  | {
      readonly kind: "split";
      readonly paneId: string;
      readonly edge: EdgeDropPosition;
    }
  | {
      readonly kind: "beside";
      readonly paneId: string;
      readonly category: AnchoredTileCategory;
    };

/** Which epic canvas to open into: a header tab, or the epic behind one. */
export type TileOpenTarget =
  | { readonly tabId: string }
  | { readonly epicId: string };

/**
 * A tile that may be a chat, with what its row says of the chat beyond the
 * tile. What makes a tile from a row gives them as one value. Only the chat
 * open gate reads the rest; it is never written on the tile.
 */
export interface RequestedChatTile {
  /**
   * A chat's live tile, also where its copy is asked for: which copy that is,
   * the gate says.
   */
  readonly node: EpicCanvasTileRef;
  /**
   * Whose chat it is, on evidence alone: the owner of the row it opens from.
   * People's chats can share an address, and a tile names no owner for a chat
   * with nothing in Traycer cloud. `null` for an opener that holds an address:
   * the gate reads whose chat that is from the task's records.
   */
  readonly chatOwnerUserId: string | null;
  /** A row read from the chat computer's own list can stand in for its team. */
  readonly chatOwnerFromHostList?: true;
  /** Its computer cannot be read, so it opens as its copy. */
  readonly asksCopy?: boolean;
  /** Any open tab of it is wanted, live or copy, before a new one. */
  readonly openTabFirst?: boolean;
  /**
   * It is known to open live, so it takes its copy's tab also where its tile
   * names no owner.
   */
  readonly takesCopysTab?: boolean;
  /**
   * The id its copy is under, or that nobody can say: set where this very open
   * has had the answer, and not looked up again.
   */
  readonly publication?: ChatPublication;
}

/** The tile an open asks for: one that is no chat, or a {@link RequestedChatTile}. */
export type RequestedTile =
  | {
      readonly node: TileRefButChat;
      readonly chatOwnerUserId?: undefined;
      readonly chatOwnerFromHostList?: undefined;
      readonly asksCopy?: undefined;
      readonly openTabFirst?: undefined;
      readonly takesCopysTab?: undefined;
      readonly publication?: undefined;
    }
  | RequestedChatTile;

export type TileOpenIntent = RequestedTile & TileOpenManner;

/** How and where an open places its tile. */
interface TileOpenManner {
  readonly target: TileOpenTarget;
  readonly gesture: TileOpenGesture;
  /** `null` for triggers with no event behind them (host, keyboard, DnD). */
  readonly modifiers: TileOpenModifiers | null;
  readonly placement: ExplicitTilePlacement | null;
  /** `false` only for the PaneOpener's "open a second view". */
  readonly dedupe: boolean;
  readonly source: AnalyticsSource;
  /**
   * Set by an opener that names the HTML version to show (the chat's inline
   * Expand): a tile already open on the artifact switches to the node's
   * `htmlVersion`, or back to Latest when the node has none. Every other
   * opener leaves an open tile on the version its reader picked.
   */
  readonly adoptHtmlVersion?: boolean;
  /**
   * Set by an opener that brings a tile up for the person to act on (a
   * notification that the tab needs them): a browser tab lands on the canvas
   * where the `pip` setting would float a preview of it. Every other opener
   * follows the setting.
   */
  readonly landsOnCanvas?: boolean;
  /**
   * Set by an open by address, to the owner the answer verified. A tile at
   * the address tagged with another owner is neither landed on nor opened
   * beside: such an open places nothing. The created ref stays untagged.
   */
  readonly addressOwnerUserId?: string;
  readonly addressAuthority?: ChatPlacementAuthority;
}

/**
 * The common intent: no event modifiers, no caller-chosen placement, dedupe on.
 * Most opens are this - a literal spelling out three constants is noise. A site
 * that carries a real click, a drop position or the PaneOpener's second view
 * writes the object literal instead.
 */
export function tileIntent(
  node: TileRefButChat,
  target: TileOpenTarget,
  gesture: TileOpenGesture,
  source: AnalyticsSource,
): TileOpenIntent {
  return {
    node,
    target,
    gesture,
    modifiers: null,
    placement: null,
    dedupe: true,
    source,
  };
}

/** {@link tileIntent} for a tile that may be a chat. */
export function chatTileIntent(
  requested: RequestedChatTile,
  target: TileOpenTarget,
  gesture: TileOpenGesture,
  source: AnalyticsSource,
): TileOpenIntent {
  return {
    ...requested,
    target,
    gesture,
    modifiers: null,
    placement: null,
    dedupe: true,
    source,
  };
}

export type TileOpenMode = "preview" | "permanent" | "background";

/** The phone shell's two tile slots. */
export type MobileTileSlot = "primary" | "secondary";

/**
 * What the two tile slots hold when an open is decided, and which one this open
 * lands in. Only where two tiles fit; everywhere else the resolver is given
 * `null` and the shell's one tile takes the open, as it always has.
 */
export interface MobileTileOpenSlots {
  readonly target: MobileTileSlot;
  readonly primaryInstanceId: string | null;
  readonly secondaryInstanceId: string | null;
}

/**
 * Where inside a pane an open lands: `mode` picks pinned / preview /
 * membership-only semantics and `index` the strip position (`null` appends).
 * One bag rather than two positional arguments - the pane openers already
 * carry `tabId`, `paneId` and the ref, and `(..., "permanent", null)` at a
 * call site says nothing about what the `null` is.
 */
export interface PaneTileOpenOptions {
  readonly mode: TileOpenMode;
  readonly index: number | null;
}

/**
 * `paneId: null` on `open-in-pane` means "no pane resolved" - the empty
 * canvas. The executor lets `openTile` seed a root pane, exactly as today.
 */
export type TileOpenPlan =
  | {
      /**
       * `promote` clears the pane's preview slot: a permanent re-open of the
       * tile that currently holds it pins the tile, exactly as the old
       * `openTile(preview: false)` dedupe hit did. `false` for a preview
       * gesture and for a hit that is not the pane's preview - promoting
       * there would pin a tile this gesture never touched.
       */
      readonly kind: "focus-existing";
      readonly tabId: string;
      readonly paneId: string;
      readonly instanceId: string;
      readonly promote: boolean;
    }
  | {
      readonly kind: "open-in-pane";
      readonly tabId: string;
      readonly paneId: string | null;
      readonly mode: TileOpenMode;
      readonly index: number | null;
    }
  | {
      readonly kind: "split";
      readonly tabId: string;
      readonly paneId: string;
      readonly edge: EdgeDropPosition;
      readonly mode: "preview" | "permanent";
    }
  | { readonly kind: "pip"; readonly tabId: string }
  /**
   * The phone shell's second tile takes it, and the tile the person is reading
   * keeps the activation: `existingInstanceId` when the tile is on the canvas,
   * `null` to add it. `transient` is the `preview` of this slot.
   */
  | {
      readonly kind: "show-in-mobile-secondary";
      readonly tabId: string;
      readonly existingInstanceId: string | null;
      readonly transient: boolean;
    }
  /**
   * Nothing to do: a background open (host push, middle-click) whose tile is
   * already on the canvas. `openTileInBackgroundTab` was idempotent by
   * construction - it never moved focus - so re-registration must not steal
   * the active tab the way a `focus-existing` plan would.
   */
  | { readonly kind: "noop" };

/**
 * The placement category of a tile kind. A `Record` over `TileKindId`
 * rather than a switch: adding a kind fails the type-check here (same trick as
 * `isTileKind`) rather than silently landing in someone else's category.
 *
 * `blank` maps to `content`. It is keyboard-only and never routed through an
 * intent, so the entry exists purely to keep the record total.
 */
const TILE_CATEGORY_BY_KIND: Record<TileKindId, TileCategory> = {
  chat: "conversation",
  "chat-opening": "conversation",
  terminal: "conversation",
  "browser-session": "browser",
  spec: "content",
  ticket: "content",
  story: "content",
  review: "content",
  html: "content",
  canvas: "content",
  file: "content",
  "workspace-file": "content",
  "git-diff": "content",
  "snapshot-diff": "content",
  "managed-command-output": "content",
  "comm-graph": "content",
  "bots-depth": "content",
  "published-chat": "content",
  "pr-detail": "content",
  "pr-diff": "content",
  dashboard: "content",
  "deleted-artifacts": "content",
  "agent-conversation": "content",
  "chat-draft": "content",
  // A device viewer, placed where browsers are: the two are the same kind of
  // surface to a person laying out a canvas.
  simulator: "browser",
  blank: "content",
};

export function tileCategoryOf(node: EpicCanvasTileRef): TileCategory {
  return TILE_CATEGORY_BY_KIND[node.type];
}

/**
 * The modifier triple behind a real click. Takes the structural shape
 * rather than `React.MouseEvent` so a native `MouseEvent` and a synthetic one
 * both fit, and so a test can hand it a literal.
 */
export function modifiersFromMouseEvent(event: {
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly button: number;
}): TileOpenModifiers {
  return {
    shift: event.shiftKey,
    alt: event.altKey,
    middle: event.button === 1,
  };
}
