import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { useStore } from "zustand";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import {
  canvasNoteSchema,
  type CanvasNote,
} from "@traycer/protocol/persistence/epic/canvas-layout";
import type { EpicReadArtifactObjectRequest } from "@traycer/protocol/host/epic/artifact-objects";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type {
  SandboxArtifactBridge,
  SandboxArtifactCancel,
  SandboxArtifactOriginParts,
  SandboxArtifactReply,
  SandboxArtifactRequest,
} from "@traycer-clients/shared/platform/sandbox-artifacts";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import {
  NO_OUTSIDE_REFERENCE,
  type ArtifactManifest,
  type ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving";
import { parseArtifactAddress } from "@/lib/sandbox/artifact-serving/artifact-address";
import { CanvasArtifactSurface } from "@/components/canvas-artifact/canvas-artifact-surface";
import { CanvasSelectionProvider } from "@/components/canvas-artifact/canvas-selection-provider";
import { CanvasFrameRegistry } from "@/components/canvas-artifact/canvas-frame-registry";
import { isPictureMarked } from "@/components/canvas-artifact/canvas-marks";
import { noteFrame } from "@/components/canvas-artifact/canvas-model";
import { openProofCanvas } from "@/components/canvas-artifact/canvas-proof-fixture";
import { pageView } from "@/components/canvas-artifact/test-support/page-view";
import { CanvasArtifactFixtureProvider } from "@/components/canvas-artifact/canvas-surface-context";
import { HtmlArtifactCommentSurface } from "@/components/html-artifact/html-artifact-comment-surface";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { createAppQueryClient } from "@/lib/query-client";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { BrowserAnnotationCard } from "@/components/chat/composer/browser-annotation-card";
import { Toaster } from "@/components/ui/sonner";
import { useLandingImageFetcher } from "@/hooks/composer/use-landing-image-fetcher";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { sessionObjectUrl } from "@/lib/composer/landing-image-store";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { CANVAS_PICTURE, type CanvasBox } from "@/lib/sandbox/canvas-bridge";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * The canvas of `canvas-selection.tsx` as a person sends from it: in a pane with
 * a panel on each side, over a task with one bot, the desktop's window capture
 * standing in as a bridge, and the composer's card for what arrives.
 *
 * `?scrolls` gives the first board a page that scrolls. `?page` shows that page
 * in the pane as an HTML artifact, in the canvas's place, one tab of two, the
 * other a plain colour. `?named` gives the page's element an id in its file, and
 * `?hollow` gives the first board an outline larger than the board shows.
 */
const EPIC_ID = "send-epic";
const ARTIFACT_ID = "send-artifact";
const VIEW_TAB_ID = "send-view";
const HOST_ID = "send-host";
const CHAT_ID = "send-chat";

const query = new URLSearchParams(window.location.search);
/**
 * With `?stacked`, the first board has two more elements: the edge of a later
 * board lies over one, and a spec puts a note over the other.
 */
const isStacked = query.has("stacked");
/** With `?circled`, a circle is drawn round the first board's element. */
const isCircled = query.has("circled");
/**
 * With `?backed=<hex>`, the boards' corners are round, and the first board's
 * element is all of it, over an earlier board of that colour.
 */
const backed = query.get("backed");
/**
 * With `?alike`, a script adds two cards that are alike for more levels than a
 * selector takes in, told apart by their text and colour.
 */
const isAlike = query.has("alike");
/** With `?tagged`, the first board's element has an id of its own. */
const isTagged = query.has("tagged");
/**
 * With `?heavy`, the second board weighs more than all the pages the app keeps
 * loaded: while it is in view the first board's page is unloaded.
 */
const isHeavy = query.has("heavy");
/**
 * With `?paged`, the canvas has a second page, with a board where the first page
 * has its first: earlier in the order than that one, or with `?paged=over`
 * later, and so over it while both are loaded.
 */
const paged = query.get("paged");

const elsewhere = {
  name: "elsewhere",
  x: 0,
  y: 0,
  sha: "f".repeat(64),
  colour: "#7722aa",
  page: "second",
};

const FIRST_BOARD = {
  name: "first",
  x: 0,
  y: 0,
  sha: "a".repeat(64),
  colour: "#00aa77",
  page: "page",
};
/**
 * Two boards alike in layout, told apart by their element's colour, far enough
 * apart that the pane shows one.
 */
const BOARDS = [
  ...(paged === "" ? [elsewhere] : []),
  ...(backed === null
    ? []
    : [
        {
          name: "behind",
          x: -100,
          y: -100,
          sha: "d".repeat(64),
          colour: `#${backed}`,
          page: "page",
        },
      ]),
  FIRST_BOARD,
  {
    name: "lookalike",
    x: 2000,
    y: 0,
    sha: "b".repeat(64),
    colour: "#cc2222",
    page: "page",
  },
  ...(isStacked
    ? [
        {
          name: "over",
          x: 880,
          y: 560,
          sha: "c".repeat(64),
          colour: "#3344cc",
          page: "page",
        },
      ]
    : []),
  ...(paged === "over" ? [elsewhere] : []),
];
const pathOf = (name: string): string => `boards/${name}.html`;

/**
 * With `?undrawable`, the element of the first board, and of the page, holds a
 * video or has one beside it, which no drawing of a page can show: its picture
 * can only be a photograph.
 */
const isUndrawable = query.has("undrawable");
const VIDEO = isUndrawable ? "<video></video>" : "";

const SHOWS_PAGE = query.has("page");
/** A ring in the element says that a scrolling page is one saved later. */
const PAGE_STYLE = `html,body{margin:0}body{height:2000px;font:14px sans-serif;background:#111111;color:#eee}section{background:#00aa77}body[data-revision="2"] section{box-shadow:inset 0 0 0 2px #5500aa}aside{background:#885522}video{position:absolute;right:16px;bottom:16px;width:40px;height:30px}`;
const NAMED = query.has("named") ? ' data-tid="profiles"' : "";
/** A page that scrolls, its element one plain colour and a block of another. */
const scrollingPage = (
  elementTop: number,
  blockTop: number,
  revision: number,
): string =>
  `<!doctype html><html><head><meta charset="utf-8"><style>${PAGE_STYLE}section,aside{position:absolute;left:100px;width:583px;height:200px}section{top:${String(elementTop)}px}aside{top:${String(blockTop)}px}</style></head><body data-revision="${String(revision)}"><section aria-label="Profiles"${NAMED}>Profiles${VIDEO}</section><aside aria-label="Billing">Billing</aside></body></html>`;
/** A scroll by 220px brings the block to where the element was. */
const SCROLLING_PAGE = scrollingPage(256, 476, 1);
const SCROLLING_PAGE_SHA = "4".repeat(64);
/** An outline with nothing in it, wider and taller than a board. */
const HOLLOW_PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0}body{width:3000px;height:3000px;background:#111111}svg{position:absolute;left:100px;top:256px}</style></head><body><svg width="2000" height="2000"><rect data-tid="profiles" x="10" y="10" width="1980" height="1980" fill="none" stroke="#00aa77" stroke-width="20"/></svg>${isUndrawable ? `<video style="position:absolute;left:300px;top:400px;width:40px;height:30px"></video>` : ""}</body></html>`;

/** With `?whole`, the boards have round corners, as some devices' do. */
function roundness(): number {
  if (query.has("whole")) return 24;
  return backed === null ? 0 : 12;
}
const boardRadius = roundness();

/** What a board's page has beside its element, as the query says. */
function extrasOf({ name, colour }: (typeof BOARDS)[number]): string {
  if (name === "behind") return `<style>body{background:${colour}}</style>`;
  if (name !== "first") return "";
  if (isAlike)
    return `<script>for(const [left,colour,text] of [[238,"#225588","Ana"],[538,"#885522","Bo"]]){let box=document.createElement("div");box.dataset.card=text;box.style="position:absolute;top:600px;left:"+left+"px";document.body.append(box);for(let level=0;level<9;level++){const next=document.createElement("div");box.append(next);box=next}box.style="width:280px;height:200px;background:"+colour;box.textContent=text}</script>`;
  return backed === null
    ? ""
    : "<style>section{left:0;top:0;width:100%;height:100%}</style>";
}

function boardHtml(board: (typeof BOARDS)[number]): string {
  const { name, colour } = board;
  if (name === "first" && query.has("scrolls")) return SCROLLING_PAGE;
  if (name === "first" && query.has("hollow")) return HOLLOW_PAGE;
  const video = name === "first" ? VIDEO : "";
  const covered =
    isStacked && name === "first"
      ? `<aside style="position:absolute;left:600px;top:600px;width:300px;height:100px;margin:0;background:#884400">Under a board</aside><article style="position:absolute;left:238px;top:600px;width:300px;height:100px;background:#440088">Under a note</article>`
      : "";
  const id = isTagged && name === "first" ? ' data-tid="profiles"' : "";
  const weight =
    isHeavy && name === "lookalike"
      ? `<!--${"x".repeat(3 * 1024 * 1024)}-->`
      : "";
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%}body{font:14px sans-serif;background:#111;color:#eee}section{position:absolute;left:238px;top:256px;width:583px;height:200px;box-sizing:border-box;padding:16px;border:1px solid #fff;background:${colour}}video{position:absolute;right:16px;bottom:16px;width:40px;height:30px}footer{position:absolute;left:24px;bottom:8px}</style></head><body><section${id} aria-label="Profiles">Profiles${video}</section>${covered}${extrasOf(board)}<footer>${name}</footer>${weight}</body></html>`;
}

interface ServedFile {
  readonly status: number;
  readonly mediaType: string;
  readonly base64: string;
}
interface Capture {
  readonly rect: CanvasBox;
  readonly base64: string;
}
interface SendProbe {
  /** Answers one request for a mounted board file, as a native handler would. */
  readonly serve: (url: string) => Promise<ServedFile>;
  /** Raises a toast at the top of the window, which stays. */
  readonly raiseToast: () => void;
  /** Every picture the window has handed over. */
  readonly captures: () => readonly Capture[];
  /** How many the app has asked for and not yet been handed. */
  readonly capturesOwed: () => number;
  /** Someone else saves the first board, with one of `SAVED_PAGES`. */
  readonly saveByAnother: (page: keyof typeof SAVED_PAGES) => void;
  /** The gallery's marks, and the kinds the canvas can hold. */
  readonly gallery: () => {
    readonly marks: readonly { readonly id: string; readonly kind: string }[];
    readonly kinds: readonly string[];
  };
  readonly isCountedIn: (id: string, area: CanvasBox) => boolean;
  /** The cards in the bot's message box, and the board each is about. */
  readonly cards: () => readonly {
    readonly imageHash: string | null;
    readonly board: string | null;
  }[];
}
interface ProbeWindow extends Window {
  /** The spec's: the real composited pixels of a rectangle of the page. */
  __photograph?: (rect: CanvasBox) => Promise<string>;
  __sendProbe?: SendProbe;
}
const probeWindow: ProbeWindow = window;

/** What someone else can save over the first board. */
const SAVED_PAGES = {
  /** Its scrolling page, the element higher and the block where it was. */
  moved: { sha: "1".repeat(64), html: scrollingPage(36, 256, 2) },
  /** Its scrolling page, both where they were. */
  "in-place": { sha: "2".repeat(64), html: scrollingPage(256, 476, 2) },
  /** Its own page, the element 100px lower, and orange. */
  lower: {
    sha: "3".repeat(64),
    html: boardHtml(FIRST_BOARD)
      .replace("top:256px", "top:356px")
      .replace(FIRST_BOARD.colour, "#aa7700"),
  },
};

const htmlBySha = new Map([
  ...BOARDS.map((board) => [board.sha, boardHtml(board)] as const),
  [SCROLLING_PAGE_SHA, SCROLLING_PAGE] as const,
]);
const readSpan: ArtifactReadSpan = (hash, offset, length, signal) => {
  signal.throwIfAborted();
  const html = htmlBySha.get(hash);
  if (html === undefined) return Promise.resolve({ unavailable: "missing" });
  const bytes = new TextEncoder().encode(html);
  return Promise.resolve({
    bytes: bytes.slice(offset, offset + length),
    totalBytes: bytes.length,
    mediaType: "text/html",
  });
};
/** The HTML artifact's one file. */
const PAGE_MANIFEST: ArtifactManifest = {
  files: {
    "index.html": {
      sha256: SCROLLING_PAGE_SHA,
      byteLength: new TextEncoder().encode(SCROLLING_PAGE).length,
      mediaType: "text/html",
      status: "local-only",
    },
  },
};
const files: Record<string, ArtifactObjectRef> = Object.fromEntries(
  BOARDS.map((board) => [
    pathOf(board.name),
    {
      sha256: board.sha,
      byteLength: new TextEncoder().encode(boardHtml(board)).length,
      mediaType: "text/html",
      status: "local-only",
    },
  ]),
);
const artifact: ArtifactProjection = {
  id: ARTIFACT_ID,
  kind: SHOWS_PAGE ? "html" : "canvas",
  title: "Sign-ins",
  layout: "folder",
  folderName: "canvas-selection",
  parentId: null,
  artifactRoomId: "selection-room",
  createdAt: 0,
  updatedAt: 0,
  status: null,
  createdManually: false,
  head: { files, capturedAt: 0 },
};

/** It passes through the margin of the element's picture, clear of the element. */
const CIRCLE = {
  type: "oval",
  x: 99.5,
  y: 206,
  w: 860,
  h: 300,
  size: 8,
  color: "#ff8800",
  page: "page",
  pos: "9",
} as const;

/** A pen stroke once around an ellipse, as the points of a note of its size. */
const ring = (width: number, height: number): string =>
  JSON.stringify(
    Array.from({ length: 121 }, (_, step) => {
      const angle = (step / 120) * 2 * Math.PI;
      return [
        (width / 2) * (1 + Math.cos(angle)),
        (height / 2) * (1 + Math.sin(angle)),
        0.5,
      ];
    }),
  );
const sticky = (x: number, y: number, w: number, h: number): CanvasNote => ({
  type: "sticky",
  x,
  y,
  w,
  h,
  text: "A note",
  color: "#ffee00",
});
/**
 * Marks that a reader could have put by the first board's element, which its
 * picture, 20px of page around it, has from 218 to 841 across and from 236 to
 * 476 down. With `?marked=<name>`, the canvas has that one.
 */
const MARKS: Readonly<Record<string, CanvasNote>> = {
  "pen-across": {
    type: "pen",
    x: 200,
    y: 206,
    w: 660,
    h: 300,
    size: 8,
    color: "#ff8800",
    points: ring(660, 300),
  },
  "frame-across": {
    type: "rect",
    x: 150,
    y: 300,
    w: 82,
    h: 60,
    size: 4,
    color: "#ff8800",
  },
  "oval-across": {
    type: "oval",
    x: 150,
    y: 300,
    w: 82,
    h: 60,
    size: 4,
    color: "#ff8800",
  },
  "line-across": {
    type: "line",
    x: 180,
    y: 330,
    x2: 230,
    y2: 360,
    w: 50,
    h: 30,
    size: 4,
    color: "#ff8800",
  },
  "frame-around": {
    type: "rect",
    x: 190,
    y: 190,
    w: 680,
    h: 310,
    color: "#ff8800",
  },
  "oval-around": {
    type: "oval",
    x: 80,
    y: 156,
    w: 900,
    h: 400,
    color: "#ff8800",
  },
  "pen-around": {
    type: "pen",
    x: 80,
    y: 156,
    w: 900,
    h: 400,
    size: 8,
    color: "#ff8800",
    points: ring(900, 400),
  },
  "line-beside": {
    type: "line",
    x: 100,
    y: 250,
    x2: 190,
    y2: 450,
    w: 90,
    h: 200,
    color: "#ff8800",
  },
  "arrow-beside": {
    type: "arrow",
    x: 900,
    y: 250,
    x2: 900,
    y2: 400,
    w: 12,
    h: 150,
    color: "#ff8800",
  },
  // Its line ends above the picture, and only its head's tip is in it.
  "arrow-head-in": {
    type: "arrow",
    x: 400,
    y: 100,
    x2: 400,
    y2: 230,
    w: 12,
    h: 130,
    size: 14,
    color: "#ff8800",
  },
  // Far above the picture, to be stretched down to it.
  "arrow-to-stretch": {
    type: "arrow",
    x: 400,
    y: 100,
    x2: 400,
    y2: 170,
    w: 12,
    h: 70,
    size: 14,
    color: "#ff8800",
  },
  // 3px left of the picture: further than the pixel of the screen that the rule
  // takes beside it at half size, and within one of a drawing made at a quarter.
  "line-short-of-picture": {
    type: "line",
    x: 214,
    y: 250,
    x2: 214,
    y2: 450,
    w: 12,
    h: 200,
    color: "#ff8800",
  },
  // One canvas pixel left of the picture: within a pixel of the screen at half
  // size, which is two of the canvas's there.
  "line-a-pixel-short": {
    type: "line",
    x: 216,
    y: 250,
    x2: 216,
    y2: 450,
    w: 12,
    h: 200,
    color: "#ff8800",
  },
  // Below the picture, to be dragged onto the element.
  "frame-below": {
    type: "rect",
    x: 300,
    y: 520,
    w: 130,
    h: 60,
    color: "#ff8800",
  },
  // Where the element of the scrolling page is after its page scrolls 220px.
  "frame-over-scrolled": {
    type: "rect",
    x: 150,
    y: 100,
    w: 300,
    h: 50,
    color: "#ff8800",
  },
  // Far from the picture, below it and right.
  "frame-down-right": {
    type: "rect",
    x: 900,
    y: 600,
    w: 120,
    h: 60,
    color: "#ff8800",
  },
  "note-far": sticky(900, 600, 120, 60),
  "title-far": {
    type: "title",
    x: 900,
    y: 600,
    w: 150,
    h: 64,
    text: "A title",
  },
  "picture-far": {
    type: "image",
    x: 900,
    y: 600,
    w: 120,
    h: 80,
    text: "Gone",
  },
  // Just above the picture, in scripts whose letters join.
  "title-joined-lam-alef": {
    type: "title",
    x: 400,
    y: 150,
    w: 200,
    h: 64,
    text: "كلا",
  },
  "title-joined-naql": {
    type: "title",
    x: 400,
    y: 150,
    w: 200,
    h: 64,
    text: "نَقْلٌ",
  },
  // With `?stacked`, over the first board's second element.
  "note-under": sticky(100, 660, 200, 140),
};
const marked = query.get("marked");

type NoteKind = NonNullable<CanvasNote["type"]>;
/** A line or an arrow that goes so far from where it starts. */
const segment = (
  type: "line" | "arrow",
  across: number,
  down: number,
  size: number,
): CanvasNote => {
  const x = across < 0 ? -across : 0;
  const y = down < 0 ? -down : 0;
  return { type, x, y, x2: x + across, y2: y + down, size };
};
const PEN = JSON.stringify(
  Array.from({ length: 40 }, (_, step) => [
    step * 3,
    40 + 38 * Math.sin(step / 5),
    0.2 + (step % 10) / 12,
  ]),
);
const penStroke = (w: number, h: number, size: number): CanvasNote => ({
  type: "pen",
  points: PEN,
  w,
  h,
  size,
});
/**
 * With `?gallery`, the canvas has marks of every kind it can show, all at one
 * spot, and its boards far off. A kind that is added needs marks here.
 */
const GALLERY: Readonly<
  Record<NoteKind, Readonly<Record<string, CanvasNote>>>
> = {
  sticky: { sticky: sticky(0, 0, 120, 90) },
  title: { title: { type: "title", w: 150, h: 64, text: "A title" } },
  image: { image: { type: "image", w: 120, h: 80, text: "Gone" } },
  rect: {
    rect: { type: "rect", w: 130, h: 90 },
    rectThick: { type: "rect", w: 120, h: 80, size: 14, color: "#ff8800" },
    rectTiny: { type: "rect", w: 12, h: 12, size: 1 },
    rectFlat: { type: "rect", w: 120.5, h: 13.25, size: 9 },
  },
  oval: {
    oval: { type: "oval", w: 130, h: 90 },
    ovalThick: { type: "oval", w: 110, h: 70, size: 16 },
    ovalTiny: { type: "oval", w: 12, h: 12, size: 6 },
  },
  line: {
    line: segment("line", 130, 80, 2),
    lineUp: segment("line", 130, -80, 7),
    lineFlat: segment("line", 130, 0, 11),
    lineSteep: segment("line", 3, 100, 1),
  },
  arrow: {
    arrow: segment("arrow", 130, 80, 2),
    arrowBack: segment("arrow", -120, -70, 5),
    arrowUp: segment("arrow", 0, -100, 8),
    arrowShort: segment("arrow", 9, 6, 6),
    arrowOfNoLength: segment("arrow", 0, 0, 6),
  },
  pen: {
    pen: penStroke(120, 80, 4),
    penThick: penStroke(120, 80, 14),
    penStretched: penStroke(160, 40, 8),
    penDot: { type: "pen", points: "[[5,5,0.9]]", w: 12, h: 12, size: 12 },
  },
};
const INK: readonly CanvasNote[] = [
  { type: "rect", w: 130, h: 90 },
  { type: "oval", w: 130, h: 90 },
  segment("line", 130, 80, 2),
  segment("arrow", 130, 80, 2),
  penStroke(120, 80, 8),
];
/** Ink that paints nothing: clear, or of no width. */
const UNPAINTED = INK.flatMap((ink): CanvasNote[] => [
  { ...ink, color: "transparent" },
  { ...ink, size: 0 },
]);
/** Where the gallery's marks are, on the canvas. */
const GALLERY_AT = 200;
const inGallery = (note: CanvasNote): CanvasNote => ({
  ...note,
  x: GALLERY_AT + (note.x ?? 0),
  y: GALLERY_AT + (note.y ?? 0),
  ...(note.x2 === undefined ? {} : { x2: GALLERY_AT + note.x2 }),
  ...(note.y2 === undefined ? {} : { y2: GALLERY_AT + note.y2 }),
});
const unpainted = UNPAINTED.map(
  (note, index) =>
    [`unpainted-${String(note.type)}-${String(index % 2)}`, note] as const,
);
const gallery = query.has("gallery")
  ? [
      ...Object.values(GALLERY).flatMap((marks) => Object.entries(marks)),
      ...unpainted,
    ]
  : [];
/** Far enough that the boards are off the gallery. */
const boardsAway = query.has("gallery") ? 20_000 : 0;

const canvasStore = openProofCanvas(ARTIFACT_ID, {
  v: 1,
  title: "Sign-ins",
  pages: [
    { id: "page", name: "Page", pos: "0" },
    ...(paged === null ? [] : [{ id: "second", name: "Second", pos: "1" }]),
  ],
  boards: Object.fromEntries(
    BOARDS.map((board, index) => [
      pathOf(board.name),
      {
        x: board.x + boardsAway,
        y: board.y + boardsAway,
        w: 960,
        h: 860,
        radius: boardRadius,
        title: board.name,
        page: board.page,
        pos: String(index),
        is_interactive: false,
      },
    ]),
  ),
  notes: {
    ...(isCircled ? { circle: CIRCLE } : {}),
    ...(marked === null
      ? {}
      : { [marked]: { ...MARKS[marked], page: "page", pos: "9" } }),
    ...Object.fromEntries(
      gallery.map(([id, note]) => [
        id,
        { ...inGallery(note), page: "page", pos: id },
      ]),
    ),
  },
  order: BOARDS.map((board) => pathOf(board.name)),
  extra: {},
});

useAuthStore
  .getState()
  .setSignedIn(
    { userId: "user-1", userName: "U", email: "u@example.invalid" },
    { userId: "user-1", username: "U" },
    [],
  );
const epicHandle = openStoreForTest({
  epicId: EPIC_ID,
  userId: "user-1",
  factories: silentLaneFactories(),
  writeCommand: null,
});
handleHostIds.set(epicHandle, HOST_ID);
epicHandle.store.setState({
  durabilityStatus: "local",
  recordsTransportStatus: "open",
  artifacts: { byId: { [ARTIFACT_ID]: artifact }, allIds: [ARTIFACT_ID] },
  chats: {
    allIds: [CHAT_ID],
    byId: {
      [CHAT_ID]: chatProjection(CHAT_ID, {
        title: "Helper",
        hostId: HOST_ID,
        userId: "user-1",
        chatKind: "bot",
        createdAt: 1,
        updatedAt: 1,
      }),
    },
  },
});
recordNegotiatedHostManifest(HOST_ID, {
  "epic.createCommentThread": { major: 1, minor: 3 },
});

const queryClient = createAppQueryClient();
const SPAN_BYTES = 4 * 1024 * 1024;

function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Native handlers reach the page through requests; this one is reached by `serve`. */
class FixtureArtifactBridge implements SandboxArtifactBridge {
  readonly policySource = null;
  private readonly handlers = new Set<
    (request: SandboxArtifactRequest) => void
  >();
  private readonly replies = new Map<
    string,
    (reply: SandboxArtifactReply) => void
  >();
  private requestCounter = 0;

  artifactOrigin({ artifactId, mountId }: SandboxArtifactOriginParts): string {
    return `https://artifact-${artifactId}--${mountId}.traycer-artifact.invalid`;
  }
  register(): Promise<void> {
    return Promise.resolve();
  }
  unregister(): Promise<void> {
    return Promise.resolve();
  }
  onRequest(handler: (request: SandboxArtifactRequest) => void): Disposable {
    this.handlers.add(handler);
    return { dispose: () => this.handlers.delete(handler) };
  }
  onCancel(_handler: (cancel: SandboxArtifactCancel) => void): Disposable {
    return { dispose: () => undefined };
  }
  respond(reply: SandboxArtifactReply): Promise<void> {
    this.replies.get(reply.requestId)?.(reply);
    this.replies.delete(reply.requestId);
    return Promise.resolve();
  }

  private ask(mountId: string, path: string, offset: number) {
    const requestId = `selection-${String((this.requestCounter += 1))}`;
    return new Promise<SandboxArtifactReply>((resolve) => {
      this.replies.set(requestId, resolve);
      for (const handler of this.handlers)
        handler({ requestId, mountId, path, offset, length: SPAN_BYTES });
    });
  }

  async serve(url: string): Promise<ServedFile> {
    const address = parseArtifactAddress(url);
    if (address === null)
      return { status: 404, mediaType: "text/plain", base64: "" };
    const chunks: Uint8Array[] = [];
    let offset = 0;
    for (;;) {
      const reply = await this.ask(address.mountId, address.path, offset);
      if (reply.kind === "unavailable")
        return { status: reply.status, mediaType: "text/plain", base64: "" };
      chunks.push(reply.bytes);
      offset += reply.bytes.length;
      if (offset >= reply.totalBytes || reply.bytes.length === 0) {
        const whole = new Uint8Array(offset);
        let at = 0;
        for (const chunk of chunks) {
          whole.set(chunk, at);
          at += chunk.length;
        }
        return {
          status: 200,
          mediaType: reply.mediaType,
          base64: base64Of(whole),
        };
      }
    }
  }
}
const artifactBridge = new FixtureArtifactBridge();

const mockRunnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/selection",
    version: "0.0.0-fixture",
    pid: 1,
    systemHostName: "fixture",
    displayName: "fixture",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
// The mock declares `sandboxArtifacts` as null; a browser has no native scheme,
// so the frame would show the desktop-only placeholder instead of the board.
const runnerHost: IRunnerHost = Object.assign(
  Object.create(MockRunnerHost.prototype) as IRunnerHost,
  mockRunnerHost,
  { sandboxArtifacts: artifactBridge },
);
let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `selection-${String((requestCounter += 1))}`,
    handlers: {
      "host.status": () => ({
        ready: true,
        hostVersion: "1.2.3",
        protocolVersion: { major: 1, minor: 2 },
        busy: false,
        busySessionCount: 0,
        updateProgress: null,
        busyBreakdown: null,
        updateOperation: null,
        updateTransaction: null,
        storeFormats: null,
        install: null,
        processMemory: null,
        crossHostMessaging: null,
        sessions: null,
        updatesExternallyManaged: null,
        previousExit: null,
        recordsHub: false,
      }),
      "host.notifications.indicatorState": () => ({
        epics: {},
        chats: {},
        complete: true,
        copyDelta: null,
      }),
      "epic.getTaskContexts": () => ({ tasks: {} }),
      // An HTML page reads its comments before it takes one.
      "epic.listCommentThreads": () => ({ threads: [] }),
      // The edit overlay reads the board's source by hash, as it does live.
      "epic.readArtifactObject": (request: EpicReadArtifactObjectRequest) =>
        htmlBySha.has(request.sha256)
          ? {
              kind: "text",
              text: htmlBySha.get(request.sha256) ?? "",
              mediaType: "text/html",
              networkPolicy: "https-only",
            }
          : { kind: "unavailable", reason: "missing" },
    },
  });

const captures: Capture[] = [];
let capturesAsked = 0;
Object.assign(window, {
  runnerHost: {
    platform: {
      window: {
        captureRegion: async (rect: CanvasBox) => {
          capturesAsked += 1;
          const base64 = (await probeWindow.__photograph?.(rect)) ?? "";
          captures.push({ rect, base64 });
          return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
            .buffer;
        },
      },
    },
  },
});
function saveByAnother(page: keyof typeof SAVED_PAGES): void {
  const { sha, html } = SAVED_PAGES[page];
  htmlBySha.set(sha, html);
  const saved: ArtifactProjection = {
    ...artifact,
    head: {
      files: {
        ...files,
        [pathOf("first")]: {
          sha256: sha,
          byteLength: new TextEncoder().encode(html).length,
          mediaType: "text/html",
          status: "local-only",
        },
      },
      capturedAt: 1,
    },
  };
  epicHandle.store.setState({
    artifacts: { byId: { [ARTIFACT_ID]: saved }, allIds: [ARTIFACT_ID] },
  });
}

/** Whether the marks' rule has this note in an area of its canvas. */
function isCountedIn(id: string, area: CanvasBox): boolean {
  const note = canvasStore.getLatestLayout().notes[id];
  const notes = new Map([[id, { note, frame: noteFrame(note) }]]);
  // It starts well before the gallery, as the rule cuts an area at its board's
  // edges.
  const frame = { x: -2_000, y: -2_000, w: 9_000, h: 9_000 };
  const boards = new Map([["board", { page: "page", frame }]]);
  const registry = new CanvasFrameRegistry();
  // The rule takes the canvas's zoom from the size of the board's frame: one in
  // the canvas stands in for it.
  const inCanvas = document.createElement("iframe");
  inCanvas.style.cssText =
    "position:absolute;width:100px;height:100px;border:0;visibility:hidden";
  const canvas = document.querySelector(".react-flow__viewport");
  if (canvas === null) throw new Error("no canvas");
  canvas.append(inCanvas);
  registry.update("board", { frame: inCanvas });
  registry.setView(
    pageView({
      page: "page",
      placedBoards: boards,
      placedOn: () => ({ notes, boards }),
    }),
  );
  // The rule takes an element's box, and adds the margin of its picture.
  const { margin } = CANVAS_PICTURE;
  const isCounted = isPictureMarked(registry, "board", {
    x: area.x - frame.x + margin,
    y: area.y - frame.y + margin,
    width: area.width - 2 * margin,
    height: area.height - 2 * margin,
  });
  inCanvas.remove();
  return isCounted;
}

probeWindow.__sendProbe = {
  serve: (url) => artifactBridge.serve(url),
  saveByAnother,
  raiseToast: () => {
    toast("Copied", { position: "top-center", duration: Infinity });
  },
  captures: () => captures,
  capturesOwed: () => capturesAsked - captures.length,
  gallery: () => ({
    marks: gallery.map(([id, note]) => ({ id, kind: note.type ?? "sticky" })),
    kinds: canvasNoteSchema.shape.type.unwrap().options,
  }),
  isCountedIn,
  cards: () =>
    (
      useComposerDraftStore.getState().drafts[
        chatDraftKey({ epicId: EPIC_ID, chatId: CHAT_ID })
      ]?.browserAnnotations ?? []
    ).map((card) => ({
      imageHash: card.imageHash,
      board: "boardPath" in card.source ? card.source.boardPath : null,
    })),
};

function RequestContext(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  const sessionHostClient = useHostClientForHostId(HOST_ID);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => setReady(true));
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready && binding !== null ? (
    <EpicSessionHostClientContext value={sessionHostClient}>
      {props.children}
    </EpicSessionHostClientContext>
  ) : null;
}

const EMPTY: readonly never[] = [];
/** The chat's message box, as far as its cards go. */
function ComposerCards(): ReactNode {
  const records = useComposerDraftStore(
    (state) =>
      state.drafts[chatDraftKey({ epicId: EPIC_ID, chatId: CHAT_ID })]
        ?.browserAnnotations ?? EMPTY,
  );
  const imageFetcher = useLandingImageFetcher();
  return records.map((record) => (
    <BrowserAnnotationCard
      key={record.annotationId}
      record={record}
      onRemove={null}
      imageFetcher={imageFetcher}
      sessionObjectUrl={sessionObjectUrl}
      opensIn={null}
    />
  ));
}

function Canvas(): ReactNode {
  // The record as the task holds it now, which someone else can have saved.
  const shown = useStore(
    epicHandle.store,
    (state) => state.artifacts.byId[ARTIFACT_ID],
  );
  return (
    <CanvasSelectionProvider
      draftOwner="selection-tile"
      epicId={EPIC_ID}
      artifactId={ARTIFACT_ID}
      artifactTitle={artifact.title}
      artifactType="canvas"
      hostId={HOST_ID}
      viewTabId={VIEW_TAB_ID}
    >
      <CanvasArtifactSurface
        epicId={EPIC_ID}
        artifactId={ARTIFACT_ID}
        artifact={shown}
      />
    </CanvasSelectionProvider>
  );
}

function Page(): ReactNode {
  return (
    <HtmlArtifactCommentSurface
      draftOwner="selection-tile"
      epicId={EPIC_ID}
      artifactId={ARTIFACT_ID}
      artifactTitle={artifact.title}
      hostId={HOST_ID}
      viewTabId={VIEW_TAB_ID}
      source={{
        kind: "artifact",
        artifactId: ARTIFACT_ID,
        treePath: "",
        entryPath: "index.html",
        manifest: PAGE_MANIFEST,
        readSpan,
        resolveOutsideReference: NO_OUTSIDE_REFERENCE,
      }}
      caption={null}
      height={null}
      className="h-full w-full"
      onSize={() => undefined}
      onStatus={() => undefined}
      toolbarControls={null}
      menuItems={null}
      raiseToComment={false}
      commentable
    />
  );
}

/**
 * The page as a pane's tab with another one behind it. The app keeps an HTML tab
 * that is not in front by `visibility`, so the page keeps its box.
 */
function PageTab(): ReactNode {
  return (
    <>
      <div
        data-fixture-tab
        className="pointer-events-auto visible absolute inset-0 min-h-0"
      >
        <Page />
      </div>
      <div
        data-fixture-tab
        className="pointer-events-none invisible absolute inset-0 min-h-0"
        style={{ background: "rgb(34, 68, 204)" }}
      />
    </>
  );
}

export function CanvasSendPictureFixture(): ReactNode {
  return (
    // A desktop window: tabs at the left, the canvas pane, the task panel.
    <div className="relative h-screen w-screen bg-background">
      <aside
        className="absolute inset-y-0 left-0"
        style={{ width: 200, background: "rgb(0, 255, 255)" }}
      />
      {/* A colour no board has, so a picture of the panel can be told. */}
      <aside
        data-fixture-right-panel
        className="absolute inset-y-0 right-0"
        style={{ width: 400, background: "rgb(255, 0, 255)" }}
      >
        <ComposerCards />
      </aside>
      <Toaster />
      <div
        data-fixture-pane
        className="absolute overflow-hidden"
        style={{ top: 36, right: 400, bottom: 0, left: 200 }}
      >
        {SHOWS_PAGE ? <PageTab /> : <Canvas />}
      </div>
    </div>
  );
}

const container = document.querySelector("#root");
if (container === null) throw new Error("fixture root missing");
createRoot(container).render(
  <QueryClientProvider client={queryClient}>
    <RunnerHostProvider runnerHost={runnerHost}>
      <HostRuntimeProvider
        registry={hostRpcRegistry}
        messengerFactory={messengerFactory}
        invalidator={null}
        requestId={null}
        remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
        fallback={<div data-fixture-runtime-fallback />}
      >
        <RequestContext>
          <EpicSessionContext.Provider value={epicHandle}>
            <EpicViewTabContext.Provider value={VIEW_TAB_ID}>
              <TabHostContext.Provider value={HOST_ID}>
                <TooltipProvider>
                  <CanvasArtifactFixtureProvider
                    value={{
                      store: canvasStore,
                      treePath: "canvas-selection",
                      user: { name: "You", color: "#14b8a6" },
                      resolveOutsideReference: () => null,
                      readSpan,
                    }}
                  >
                    <CanvasSendPictureFixture />
                  </CanvasArtifactFixtureProvider>
                </TooltipProvider>
              </TabHostContext.Provider>
            </EpicViewTabContext.Provider>
          </EpicSessionContext.Provider>
        </RequestContext>
      </HostRuntimeProvider>
    </RunnerHostProvider>
  </QueryClientProvider>,
);
