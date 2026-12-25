import type {
  ArtifactManifest,
  ArtifactManifestEntry,
} from "@/lib/sandbox/artifact-serving/artifact-manifest";
import type { SandboxStatus } from "@/lib/sandbox/bridge-host";
import type { CanvasPageError } from "@/lib/sandbox/canvas-bridge";
import type { SandboxTheme } from "@/lib/sandbox/theme-map";
import type {
  CanvasBoard,
  CanvasNote,
} from "@traycer/protocol/persistence/epic/canvas-layout";
import type { CreateCommentThreadAnchor } from "@traycer/protocol/host/epic/unary-schemas";

/** What the viewer page and the app say to each other, as JSON text. */

export interface ViewerSource {
  readonly artifactId: string;
  /** The artifact's folder under the task's artifacts, empty at the top. */
  readonly treePath: string;
  readonly manifest: ArtifactManifest;
}

/** The part of a canvas page on screen: its top left corner and its zoom. */
export interface CanvasView {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface BoardDestination {
  readonly path: string;
  readonly search: string;
  readonly hash: string;
}

export interface CanvasItems {
  readonly boards: readonly (readonly [string, CanvasBoard])[];
  readonly notes: readonly (readonly [string, CanvasNote])[];
  /** Every board of the canvas, which links can lead to. */
  readonly paths: readonly string[];
}

/** A comment on the page shown, placed by the id of the element it is on. */
export interface ViewerPin {
  readonly threadId: string;
  readonly label: string;
  readonly page: string;
  readonly elementId: string;
  readonly resolved: boolean;
}

interface SceneBase {
  readonly source: ViewerSource;
  readonly theme: SandboxTheme;
  /** The room the viewer has on screen, in points. */
  readonly size: { readonly width: number; readonly height: number };
}

export interface HtmlScene extends SceneBase {
  readonly kind: "html";
  readonly entryPath: string;
  readonly path: string;
  readonly scale: number;
  readonly pins: readonly ViewerPin[];
}

export interface CanvasScene extends SceneBase {
  readonly kind: "canvas";
  readonly items: CanvasItems;
  readonly view: CanvasView | null;
  /** A board to play and bring into view, reached by a link. */
  readonly play: BoardDestination | null;
}

export interface BoardScene extends SceneBase {
  readonly kind: "board";
  readonly destination: BoardDestination;
  readonly title: string;
  readonly frame: { readonly w: number; readonly h: number };
  readonly fill: boolean;
  readonly paths: readonly string[];
}

/** One file of a file artifact, shown by the browser itself. */
export interface MediaScene extends SceneBase {
  readonly kind: "media";
  readonly path: string;
  readonly mediaType: string;
  readonly title: string;
}

/** A presentation of a file artifact. */
export interface SlidesScene extends SceneBase {
  readonly kind: "slides";
  readonly file: Pick<ArtifactManifestEntry, "sha256" | "byteLength">;
  /** `page` is the name of the slide. */
  readonly pins: readonly ViewerPin[];
}

export type ViewerScene =
  | HtmlScene
  | CanvasScene
  | BoardScene
  | MediaScene
  | SlidesScene;

export type ReadReply =
  | {
      readonly base64: string;
      readonly totalBytes: number;
      readonly mediaType: string;
    }
  | { readonly unavailable: string };

export type OutsideReply = ArtifactManifestEntry | "missing" | "unavailable";

export type ToViewer =
  | { readonly type: "read"; readonly id: number; readonly reply: ReadReply }
  | {
      readonly type: "resolved";
      readonly id: number;
      readonly reply: OutsideReply;
    }
  | { readonly type: "link"; readonly id: number; readonly opened: boolean }
  | { readonly type: "theme"; readonly theme: SandboxTheme }
  | { readonly type: "manifest"; readonly manifest: ArtifactManifest }
  | { readonly type: "items"; readonly items: CanvasItems }
  | { readonly type: "stop" }
  /** Brings a board of the page shown to the middle. */
  | { readonly type: "center"; readonly path: string }
  | { readonly type: "page"; readonly path: string }
  | { readonly type: "scale"; readonly scale: number }
  | { readonly type: "commenting"; readonly on: boolean }
  | { readonly type: "draft-closed" }
  | { readonly type: "pins"; readonly pins: readonly ViewerPin[] }
  | { readonly type: "show-pin"; readonly threadId: string }
  /** Brings a slide to the top, counted from 1. */
  | { readonly type: "go-to"; readonly slide: number };

export type ElementAnchor = Extract<
  CreateCommentThreadAnchor,
  { kind: "element" | "text" }
>;

export type FromViewer =
  | {
      readonly type: "read";
      readonly id: number;
      readonly sha256: string;
      readonly offset: number;
      readonly length: number;
    }
  | { readonly type: "resolve"; readonly id: number; readonly path: string }
  | { readonly type: "cancel"; readonly id: number }
  | {
      readonly type: "status";
      readonly board: string | null;
      readonly status: SandboxStatus;
    }
  | { readonly type: "page"; readonly path: string }
  /** How tall an html page is, laid out at the viewer's width. */
  | { readonly type: "height"; readonly height: number }
  | { readonly type: "missing" }
  | { readonly type: "unreachable" }
  | { readonly type: "scale"; readonly scale: number }
  | { readonly type: "link"; readonly id: number; readonly url: string }
  | { readonly type: "link-gone"; readonly id: number }
  /** A link led to another artifact of the task, or nowhere in it. */
  | { readonly type: "artifact-link"; readonly folder: string | null }
  | { readonly type: "view"; readonly view: CanvasView }
  | { readonly type: "playing"; readonly path: string | null }
  | { readonly type: "open-board"; readonly path: string }
  /** A link led to a board that is not on the canvas page shown. */
  | { readonly type: "board-link"; readonly destination: BoardDestination }
  | {
      readonly type: "error";
      readonly path: string;
      readonly error: CanvasPageError;
    }
  | {
      readonly type: "pick";
      readonly anchor: ElementAnchor;
      readonly quote: string;
    }
  | { readonly type: "pin"; readonly threadId: string }
  /** The slide on screen, counted from 1. */
  | { readonly type: "slide"; readonly slide: number; readonly count: number }
  | { readonly type: "media-failed" };
