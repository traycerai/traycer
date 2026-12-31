// Boards of one artifact in the real selection provider and board frames, with
// only the far ends faked: each board's page, played by messages, and the
// computer that writes comment ids into the files.
import { createHash } from "node:crypto";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, onTestFinished, vi } from "vitest";
import { insertTid, setAttribute } from "@traycer/html-source";
import type {
  ArtboardEdit,
  EpicEditArtboardRequest,
  EpicEditArtboardResponse,
} from "@traycer/protocol/host/epic/artboard-edit";
import type { RpcErrorCode } from "@traycer/protocol/framework/versioned-rpc-types";
import type {
  CreateCommentThreadAnchor,
  CreateCommentThreadRequest,
  CreateCommentThreadResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving";
import { fenceArtifactReadSpan } from "@/lib/sandbox/artifact-serving/artifact-server";
import { canvasSourceAuthority } from "@/lib/query-keys/canvas-query-keys";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import {
  iframesIn,
  installServedPageHooks,
  pageIn,
  runnerHost,
  type PageRequest,
  type ServedPage,
} from "@/components/sandbox/__tests__/served-page-test-support";
import { CommentSidebar } from "@/components/comments/comment-sidebar";
import { TileFindContext } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  composerEditorAt,
  createDeferred,
  typeIntoEditor,
} from "@/components/comments/__tests__/comment-submit-test-support";
import {
  answerError,
  ARTIFACT_ID,
  closeCommentSession,
  EPIC_ID,
  HOST_ID,
  openCommentSession,
  type CommentSession,
  type SentCreate,
} from "@/lib/comments/__tests__/pending-comment-test-support";
import { clearCommentEditorRegistryForTests } from "@/lib/comments/comment-editor-registry";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { queryClient } from "@/lib/query-client";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAnchorPositionsStore } from "@/stores/comments/anchor-positions-store";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import type { CanvasFrameEvents } from "../canvas-frame";
import type { CanvasLayoutStorePort } from "../canvas-layout-store";
import {
  useCanvasSelectionStore,
  type CanvasSelection,
} from "../canvas-selection-store";
import { CanvasSelectionProvider } from "../canvas-selection-provider";
import { canvasElement } from "./canvas-edit-test-support";
import { answerTextEdit } from "./canvas-host-edit-test-support";
import type { CanvasDrawnItems, PlacedBoard } from "../canvas-model";
import {
  EditProbe,
  LiveBoardStage,
  type ArtboardEditSend,
} from "./live-board-stage";

export const BOARD = "boards/a.html";
/** A board whose elements have no ids yet. */
export const BOARD_HTML = "<main><p>One</p><p>Two</p></main>";

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** The artifact's files as the computer holds them. */
export class BoardFiles {
  private readonly texts = new Map<string, string>();
  private readonly served = new Map<string, Uint8Array>();
  private stylesheet: string | null = null;
  /** Answers a read of a board's bytes, so a test can hold or fail one. */
  beforeRead: () => Promise<void> = () => Promise.resolve();

  /** One reader for every head: a board with another one is loaded again. */
  private readonly readSpan: ArtifactReadSpan = async (
    hash,
    offset,
    length,
  ) => {
    await this.beforeRead();
    const bytes = this.served.get(hash);
    if (bytes === undefined) return { unavailable: "missing" };
    return {
      bytes: bytes.slice(offset, offset + length),
      totalBytes: bytes.length,
      mediaType: "text/html",
    };
  };

  /** The reader every head is served through: the unfenced one until replaced. */
  private reader: ArtifactReadSpan = this.readSpan;

  /**
   * Serves every head through a new fenced reader (an authority of its own)
   * from the next `source`.
   */
  readThroughNewFencedReader(): void {
    this.reader = fenceArtifactReadSpan(
      (hash, offset, length, signal) =>
        this.readSpan(hash, offset, length, signal),
      () => true,
    );
  }

  /** Serves every head through the unfenced reader again, from the next `source`. */
  readThroughUnfencedReader(): void {
    this.reader = this.readSpan;
  }

  /** What the board's file, as it is now, is read under (`canvasSourceAuthority`). */
  authorityOf(path: string): number | null {
    return canvasSourceAuthority(this.source(path, sha256(this.text(path))));
  }

  write(path: string, text: string): string {
    this.texts.set(path, text);
    const hash = sha256(text);
    this.served.set(hash, new TextEncoder().encode(text));
    return hash;
  }

  text(path: string): string {
    const text = this.texts.get(path);
    if (text === undefined) throw new Error(`no file ${path}`);
    return text;
  }

  /** A file every board can read changes, as an agent's write of one does. */
  changeStylesheet(): void {
    this.stylesheet = sha256(`${this.stylesheet ?? ""} `);
  }

  /** The manifest head with this revision of the board. */
  source(path: string, hash: string): SandboxSource {
    const bytes = this.served.get(hash);
    if (bytes === undefined) throw new Error(`no revision of ${path}`);
    return {
      kind: "artifact",
      canvas: true,
      artifactId: ARTIFACT_ID,
      treePath: "",
      entryPath: path,
      manifest: {
        files: {
          [path]: {
            sha256: hash,
            byteLength: bytes.length,
            mediaType: "text/html",
            status: "published",
          },
          ...(this.stylesheet === null
            ? {}
            : {
                "style.css": {
                  sha256: this.stylesheet,
                  byteLength: 1,
                  mediaType: "text/css",
                  status: "published",
                },
              }),
        },
      },
      readSpan: this.reader,
      resolveOutsideReference: () => null,
    };
  }

  private readonly threads = new Map<string, CreateCommentThreadResponse>();

  /** What the computer does with an element edit. */
  readonly edit = (
    request: EpicEditArtboardRequest,
  ): EpicEditArtboardResponse | Promise<EpicEditArtboardResponse> => {
    const { boardPath, servedSha256, locator, edit } = request;
    const text = this.text(boardPath);
    if (edit.kind === "set-text-node")
      return this.editText(request, { text, sha256: sha256(text) });
    if (locator.kind === "position" && sha256(text) !== servedSha256)
      return { ok: false, reason: "stale", detail: "The artboard changed." };
    const tid = crypto.randomUUID();
    const result =
      edit.kind === "set-attribute"
        ? setAttribute(text, locator, edit.name, edit.value)
        : insertTid(text, locator, tid);
    if (!result.ok)
      return {
        ok: false,
        reason: result.reason,
        detail: `The computer refused: ${result.reason}.`,
      };
    return {
      ok: true,
      tid: result.element.effectiveTid ?? tid,
      sha256After: this.write(boardPath, result.text),
      splices: result.splices,
    };
  };

  private async editText(
    request: EpicEditArtboardRequest,
    before: { readonly text: string; readonly sha256: string },
  ): Promise<EpicEditArtboardResponse> {
    const { board, response } = await answerTextEdit(
      before,
      request,
      crypto.randomUUID(),
    );
    this.write(request.boardPath, board.text);
    return response;
  }

  /** Writes the anchor's id into its board, as strictly as the computer. */
  private insert(
    request: CreateCommentThreadRequest,
    anchor: Extract<CreateCommentThreadAnchor, { kind: "element" | "text" }>,
  ): { sha256After: string } {
    if (anchor.insert === undefined)
      return refuse(request, "E_INVALID_ARGUMENT");
    const { boardPath, servedSha256, startTagOffset, tagName } = anchor.insert;
    if (boardPath !== anchor.artboard || request.ids === undefined)
      return refuse(request, "E_INVALID_ARGUMENT");
    const text = this.text(boardPath);
    const inserted = insertTid(
      text,
      { kind: "position", startTagOffset, tagName },
      anchor.elementId,
    );
    if (sha256(text) !== servedSha256 || !inserted.ok)
      return refuse(request, "E_COMMENT_BOARD_STALE");
    return { sha256After: this.write(boardPath, inserted.text) };
  }

  /** What the computer does with a create. */
  readonly save = (
    request: CreateCommentThreadRequest,
  ): CreateCommentThreadResponse => {
    const { anchor, ids } = request;
    const stored =
      ids === undefined ? undefined : this.threads.get(ids.threadId);
    if (stored !== undefined) return stored;
    let saved: CreateCommentThreadResponse = {
      threadId: ids?.threadId ?? "thread-without-ids",
      commentId: ids?.commentId ?? "",
    };
    if (
      (anchor?.kind === "element" || anchor?.kind === "text") &&
      anchor.insert !== undefined
    )
      saved = { ...saved, board: this.insert(request, anchor) };
    if (ids !== undefined) this.threads.set(ids.threadId, saved);
    return saved;
  };
}

/** Throws the computer's own error answer. */
function refuse(
  request: CreateCommentThreadRequest,
  code: RpcErrorCode,
): never {
  void answerError(code)(request);
  throw new Error("answerError did not throw");
}

interface PageElement {
  marker: number;
  tid: string | null;
  readonly tagName: string;
  /** The element's own first text. */
  text: string;
}

/** A board's page: the elements of the file it was served, and their markers. */
export class LivePage {
  readonly elements: PageElement[];
  /** The page answers these that it did not do them. */
  readonly refused = new Set<string>();
  /** The page never answers these. */
  readonly silent = new Set<string>();
  private handled: number;

  constructor(
    readonly served: ServedPage,
    html: string,
  ) {
    this.elements = Array.from(
      html.matchAll(/<(p|b|h1)(?: data-tid="([^"]*)")?(?: [^>]*)?>([^<]*)/g),
      (match) => ({
        marker: match.index,
        tid: match.at(2) ?? null,
        tagName: match[1],
        text: match[3],
      }),
    );
    this.handled = served.requests.length;
  }

  answerNew(): void {
    while (this.handled < this.served.requests.length) {
      const request = this.served.requests[this.handled];
      this.handled += 1;
      this.answer(request);
    }
  }

  /** The page's script copies an element, its marker with it. */
  clone(index: number): void {
    this.elements.push({ ...this.elements[index] });
  }

  /** As in the page's own script, two matches are none. */
  private find(params: Record<string, unknown>): PageElement | undefined {
    const found = this.elements.filter((element) =>
      typeof params.tid === "string" && params.marker === undefined
        ? element.tid === params.tid
        : element.marker === params.marker,
    );
    return found.length === 1 ? found[0] : undefined;
  }

  /** The reader's double-click on an element, outside comment mode. */
  doubleClick(index: number): void {
    this.served.notify("traycer/canvas/double-click", {
      element: this.describe(this.elements[index]),
    });
  }

  private describe(element: PageElement | undefined) {
    if (element === undefined) return null;
    return canvasElement({
      marker: element.marker,
      tid: element.tid,
      tagName: element.tagName,
      textPreview: element.text,
      textSnapshot: {
        content: element.text,
        nodes: [element.text],
        textOnly: true,
      },
      box: this.box(element),
    });
  }

  /** The page's tile is not laid out, so everything in it measures nothing. */
  concealed = false;

  private box(element: PageElement) {
    if (this.concealed) return { x: 0, y: 0, width: 0, height: 0 };
    const x = this.elements.indexOf(element) * 100;
    return { x, y: 0, width: 50, height: 20 };
  }

  private result(method: string, params: Record<string, unknown>): object {
    switch (method) {
      case "traycer/canvas/hit-test":
        return {
          element: this.describe(this.elements[Number(params.x) / 100]),
        };
      case "traycer/canvas/describe-element":
        return { element: this.describe(this.find(params)) };
      case "traycer/canvas/element-box": {
        const element = this.find(params);
        return { box: element === undefined ? null : this.box(element) };
      }
      case "traycer/canvas/stamp-tid": {
        const element = this.find({ marker: params.marker });
        if (element === undefined) return { stamped: false };
        element.tid = String(params.tid);
        return { stamped: true };
      }
      case "traycer/canvas/unstamp-tid": {
        for (const element of this.elements)
          if (element.tid === params.tid) element.tid = null;
        return { unstamped: true };
      }
      case "traycer/canvas/shift-markers":
        this.shiftMarkers(params);
        return { shifted: true };
      case "traycer/canvas/set-text":
        return { changed: this.setText(params) };
      default:
        return {};
    }
  }

  private shiftMarkers(shift: Record<string, unknown>): void {
    for (const element of this.elements)
      if (element.marker > Number(shift.at))
        element.marker += Number(shift.delta);
  }

  private setText(params: Record<string, unknown>): boolean {
    const element = this.find(
      params.marker === null ? { tid: params.tid } : params,
    );
    if (element === undefined || element.text !== params.before) return false;
    element.text = String(params.after);
    element.tid = String(params.tid);
    if (Array.isArray(params.shifts))
      for (const shift of params.shifts.filter(isRecord))
        this.shiftMarkers(shift);
    return true;
  }

  private answer({ id, method, params }: PageRequest): void {
    if (this.silent.has(method)) return;
    if (method === "ping") {
      this.served.reply(id);
      return;
    }
    const result = this.refused.has(method) ? {} : this.result(method, params);
    this.served.send({
      jsonrpc: "2.0",
      id,
      result: { ...result, nonce: params.nonce },
    });
  }
}

/** What the canvas is showing: its mode, and the boards it has. */
export interface LiveCanvasView {
  readonly play: boolean;
  readonly playedBoard: string | null;
  readonly commenting: boolean;
  readonly order: readonly string[];
  readonly drawn: CanvasDrawnItems;
  /** The page each drawn item is on, by the item's id. */
  readonly notePages: ReadonlyMap<string, string>;
  readonly placedBoards: ReadonlyMap<string, PlacedBoard>;
}

export interface LiveBoards {
  readonly files: BoardFiles;
  /** The page on screen for a board. */
  readonly page: (path: string) => LivePage;
  /** Lets the app and the pages exchange what is outstanding. */
  readonly settle: () => Promise<void>;
  /** Waits until `check` passes, the pages answering meanwhile. */
  readonly until: (check: () => void) => Promise<void>;
  /** The computer's board file reaches the app as the head. */
  readonly show: (path: string) => Promise<void>;
  /** The reader's press on an element, in comment mode. */
  readonly pointAt: (path: string, index: number) => void;
  /** Picks the element, writes the comment and presses Comment. */
  readonly press: (path: string, index: number, text: string) => Promise<void>;
  /**
   * Serves the page loading to replace the board's, from its file, and lets the
   * app decide whether it takes the screen.
   */
  readonly serveReplacement: (path: string) => Promise<void>;
  /**
   * Whether the canvas is in comment mode, as it is when opened. From the first
   * call on, the boards can be edited.
   */
  readonly setCommenting: (commenting: boolean) => void;
  readonly setCanvasView: (view: LiveCanvasView) => void;
  /**
   * The view tab whose comments panel the sidebar is, `null` while it is no
   * tab's panel, as when opened.
   */
  readonly listInPanel: (viewTabId: string | null) => void;
  /** Whether this tile's pane is the one on screen, as it is when opened. */
  readonly setPaneVisible: (visible: boolean) => void;
  /**
   * Whether this tile is its pane's front tab, as it is when opened. A covered
   * tab is hidden either without a layout, so its pages measure nothing, or
   * only from view, so they measure as before.
   */
  readonly setTabFront: (
    front: boolean,
    hidden: "display-none" | "visibility-hidden",
  ) => void;
  /** Whether the computer refuses to serve a page mounted from now on. */
  readonly refuseMounts: (refused: boolean) => void;
  /**
   * A comment on a spot of a canvas page, or on the item drawn there: picked,
   * written and sent.
   */
  readonly commentOnSpot: (
    page: string,
    text: string,
    on: { readonly noteId: string; readonly quote: string } | null,
  ) => Promise<void>;
  /** Closes this tile. */
  readonly close: () => void;
  /** Opens the closed tile again; its pages load until `serve`. */
  readonly reopen: () => Promise<void>;
  readonly reportStatus: CanvasFrameEvents["onStatus"];
  /** The page of a board reopened in this tile arrives. */
  readonly serve: (path: string) => Promise<void>;
  /** Where the board's play has taken its page; null once play stops. */
  readonly play: (path: string, hash: string | null) => Promise<void>;
  /** A press the box closes on: the comment is pending. */
  readonly comment: (
    path: string,
    index: number,
    text: string,
  ) => Promise<void>;
  /** The element as a pick on the board's file as it is now selects it. */
  readonly selectionOf: (path: string, index: number) => CanvasSelection;
  /** An element edit through the app's edit hook. */
  readonly edit: (
    selection: CanvasSelection,
    edit: ArtboardEdit,
  ) => Promise<EpicEditArtboardResponse>;
}

function placedInTile(
  placement: SurfaceLayout["placement"],
  tileInstanceId: string,
  surface: ReactNode,
): ReactNode {
  if (placement === "outside-tiles") return surface;
  return (
    <TileFindContext
      value={{ tileInstanceId, registerAdapter: () => () => undefined }}
    >
      {surface}
    </TileFindContext>
  );
}

/** Mounts one board per path, each with its page served. */
export async function openLiveBoards(
  session: CommentSession,
  boards: Readonly<Record<string, string>>,
): Promise<LiveBoards> {
  const [only] = await openSurfaces(
    session,
    boards,
    { tiles: ["tile-1"], placement: "outside-tiles" },
    null,
  );
  return only;
}

/**
 * The same, drawn inside the tile `tile-1`, where a surface can be asked to
 * show a place.
 */
export async function openLiveBoardsInTile(
  session: CommentSession,
  boards: Readonly<Record<string, string>>,
): Promise<LiveBoards> {
  const [only] = await openSurfaces(
    session,
    boards,
    { tiles: ["tile-1"], placement: "in-tiles" },
    null,
  );
  return only;
}

/** The same, on a canvas whose undo history is `store`'s. */
export async function openLiveBoardsWithHistory(
  session: CommentSession,
  boards: Readonly<Record<string, string>>,
  store: CanvasLayoutStorePort,
): Promise<LiveBoards> {
  const [only] = await openSurfaces(
    session,
    boards,
    { tiles: ["tile-1"], placement: "outside-tiles" },
    store,
  );
  return only;
}

/** The same boards in two tiles, each with pages of its own. */
export async function openTwoSurfaces(
  session: CommentSession,
  boards: Readonly<Record<string, string>>,
): Promise<readonly [LiveBoards, LiveBoards]> {
  const [first, second] = await openSurfaces(
    session,
    boards,
    { tiles: ["tile-1", "tile-2"], placement: "outside-tiles" },
    null,
  );
  return [first, second];
}

interface SurfaceLayout {
  readonly tiles: readonly string[];
  /** A surface outside every tile can be asked to show no place. */
  readonly placement: "in-tiles" | "outside-tiles";
}

async function openSurfaces(
  session: CommentSession,
  boards: Readonly<Record<string, string>>,
  { tiles, placement }: SurfaceLayout,
  store: CanvasLayoutStorePort | null,
): Promise<LiveBoards[]> {
  // Without layout every box is zero-sized and no pin is placed.
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 800, 600),
  );
  const files = new BoardFiles();
  session.answer = files.save;
  session.editAnswer = files.edit;
  const heads = new Map(
    Object.entries(boards).map(([path, text]) => [
      path,
      files.write(path, text),
    ]),
  );
  const pages = new Map<string, LivePage>();
  const pageKey = (tile: string, path: string): string => `${tile} ${path}`;
  const host = runnerHost();
  const bridge = host.sandboxArtifacts;
  if (bridge === null) throw new Error("no artifact server");
  const serveMount = bridge.register.bind(bridge);
  let mountsRefused = false;
  vi.spyOn(bridge, "register").mockImplementation((...args) =>
    mountsRefused
      ? Promise.reject(new Error("The mount was refused."))
      : serveMount(...args),
  );
  // The sender reads lists again in the app's own client.
  onTestFinished(() => queryClient.clear());
  const events = new Map<string, CanvasFrameEvents>();
  const savedTextChecks: Array<Promise<boolean>> = [];
  const onEvents = new Map(
    tiles.map((tile) => [
      tile,
      (next: CanvasFrameEvents): void => {
        events.set(tile, next);
        const check = next.isBehindSavedText;
        if (check === undefined) return;
        vi.spyOn(next, "isBehindSavedText").mockImplementation(
          (path, source) => {
            const behind = check(path, source);
            savedTextChecks.push(behind);
            return behind;
          },
        );
      },
    ]),
  );
  let sendEdit: ArtboardEditSend | null = null;
  const onSend = (next: ArtboardEditSend): void => {
    sendEdit = next;
  };
  const paths = Object.keys(boards);
  let panelTab: string | null = null;
  const hiddenTiles = new Set<string>();
  const closedTiles = new Set<string>();
  const coveredTiles = new Set<string>();
  const tree = (shown: ReadonlyMap<string, readonly string[]>) => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostContext.Provider value={host}>
        <EpicSessionContext.Provider
          value={getOpenEpicRegistry().peek(EPIC_ID)}
        >
          <EpicSessionHostClientContext.Provider value={session.client}>
            {tiles.map((tile) =>
              closedTiles.has(tile) ? null : (
                <PaneVisibilityContext.Provider
                  key={tile}
                  value={!hiddenTiles.has(tile)}
                >
                  <TabBodySelectedContext.Provider
                    value={!coveredTiles.has(tile)}
                  >
                    {placedInTile(
                      placement,
                      tile,
                      <div data-surface={tile}>
                        <CanvasSelectionProvider
                          epicId={EPIC_ID}
                          artifactId={ARTIFACT_ID}
                          artifactTitle="Canvas"
                          artifactType="canvas"
                          hostId={HOST_ID}
                          viewTabId="tab-1"
                          draftOwner={tile}
                        >
                          <LiveBoardStage
                            paths={shown.get(tile) ?? []}
                            sourceOf={(path) =>
                              files.source(path, heads.get(path) ?? "")
                            }
                            navigationOf={(path) =>
                              navigations.get(path) ?? null
                            }
                            onEvents={onEvents.get(tile) ?? (() => undefined)}
                            editing={editing}
                            store={store}
                          />
                        </CanvasSelectionProvider>
                      </div>,
                    )}
                  </TabBodySelectedContext.Provider>
                </PaneVisibilityContext.Provider>
              ),
            )}
            <EditProbe onSend={onSend} />
            <EpicViewTabContext.Provider value={panelTab}>
              <CommentSidebar
                epicId={EPIC_ID}
                hostClient={session.client}
                artifactType="canvas"
                artifactId={ARTIFACT_ID}
                laneThreads={null}
                laneDroppedAt={null}
                commentRoomAvailability={{ kind: "available" }}
                anchorPositions={{ positions: new Map() }}
                anchorsRead
                currentUserId="viewer"
                canModerate
                onActivateThread={() => undefined}
              />
            </EpicViewTabContext.Provider>
          </EpicSessionHostClientContext.Provider>
        </EpicSessionContext.Provider>
      </RunnerHostContext.Provider>
    </QueryClientProvider>
  );
  const navigations = new Map<
    string,
    { readonly search: string; readonly hash: string; readonly visit: number }
  >();
  let editing = false;
  const settle = async (): Promise<void> => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    for (const page of pages.values()) page.answerNew();
  };
  const until = async (check: () => void): Promise<void> => {
    await vi.waitFor(
      async () => {
        await settle();
        check();
      },
      // A slow machine takes seconds to draw the first comment box.
      { interval: 5, timeout: 10_000 },
    );
  };
  const boardOf = (tile: string, path: string): Element => {
    const board = document.querySelector(
      `[data-surface="${tile}"] [data-board="${path}"]`,
    );
    if (board === null) throw new Error(`no board ${path} in ${tile}`);
    return board;
  };
  const shown = new Map<string, readonly string[]>();
  const view = render(tree(shown));
  const serve = async (tile: string, path: string): Promise<void> => {
    const frame = boardOf(tile, path).querySelector("iframe[title]");
    if (!(frame instanceof HTMLIFrameElement))
      throw new Error(`no page of ${path}`);
    const served = pageIn(frame);
    await served.serve();
    pages.set(pageKey(tile, path), new LivePage(served, files.text(path)));
  };
  // One board at a time: a page is proven by the newest mount's nonce.
  for (const tile of tiles) {
    for (const [index, path] of paths.entries()) {
      shown.set(tile, paths.slice(0, index + 1));
      view.rerender(tree(shown));
      await settle();
      await serve(tile, path);
    }
  }
  const eventsOf = (tile: string): CanvasFrameEvents => {
    const found = events.get(tile);
    if (found === undefined) throw new Error("no frame events");
    return found;
  };
  const setCanvasView = (tile: string, canvas: LiveCanvasView): void => {
    act(() => {
      eventsOf(tile).onCanvasView?.({
        ...canvas,
        tool: canvas.commenting ? "comment" : "select",
        setCommenting: () => undefined,
        outlinesSelection: true,
        sourceForBoard: (path) => files.source(path, heads.get(path) ?? ""),
        revealBoard: () => true,
        placedOn: () => ({ notes: new Map(), boards: new Map() }),
        revealCanvasPin: () => true,
        page: null,
        clearNodeSelection: () => undefined,
      });
    });
  };
  const setCommenting = (tile: string, commenting: boolean): void => {
    setCanvasView(tile, {
      play: false,
      playedBoard: null,
      commenting,
      order: paths,
      drawn: { pages: [""], boards: paths },
      notePages: new Map(),
      placedBoards: new Map(),
    });
  };
  for (const tile of tiles) setCommenting(tile, true);
  const surface = (tile: string): LiveBoards => {
    const page = (path: string): LivePage => {
      const found = pages.get(pageKey(tile, path));
      if (found === undefined) throw new Error(`no page for ${path}`);
      return found;
    };
    const pointAt = (path: string, index: number): void => {
      act(() => {
        eventsOf(tile).onEditPointer(path, { x: index * 100, y: 0 });
      });
    };
    const send = (text: string): void => {
      typeIntoEditor(composerEditorAt(0), text);
      fireEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: /^Comment/,
        }),
      );
    };
    const press = async (
      path: string,
      index: number,
      text: string,
    ): Promise<void> => {
      pointAt(path, index);
      await until(() => expect(screen.getByRole("dialog")).toBeDefined());
      send(text);
    };
    const serveReplacement = async (path: string): Promise<void> => {
      const waiting = Array.from(boardOf(tile, path).querySelectorAll("iframe"))
        .filter((frame) => !frame.hasAttribute("title"))
        .at(-1);
      if (waiting === undefined)
        throw new Error(`${path} is not being replaced`);
      const served = pageIn(waiting);
      const checked = savedTextChecks.length;
      await served.serve();
      const loaded = new LivePage(served, files.text(path));
      await until(() =>
        expect(savedTextChecks.length).toBeGreaterThan(checked),
      );
      await act(() => savedTextChecks.at(-1));
      // What a page that may take the screen is asked before it does.
      for (let asked = served.answer(); asked.length > 0;) {
        await settle();
        asked = served.answer();
      }
      await settle();
      if (!waiting.hasAttribute("title")) return;
      // The page it replaced covers it until then.
      served.painted();
      pages.set(pageKey(tile, path), loaded);
    };
    return {
      pointAt,
      press,
      serveReplacement,
      setCommenting: (commenting) => {
        editing = true;
        view.rerender(tree(shown));
        setCommenting(tile, commenting);
      },
      setCanvasView: (canvas) => setCanvasView(tile, canvas),
      listInPanel: (viewTabId) => {
        panelTab = viewTabId;
        view.rerender(tree(shown));
      },
      setPaneVisible: (visible) => {
        if (visible) hiddenTiles.delete(tile);
        else hiddenTiles.add(tile);
        view.rerender(tree(shown));
      },
      setTabFront: (front, hidden) => {
        if (front) coveredTiles.delete(tile);
        else coveredTiles.add(tile);
        for (const path of paths)
          page(path).concealed = !front && hidden === "display-none";
        view.rerender(tree(shown));
      },
      refuseMounts: (refused) => {
        mountsRefused = refused;
      },
      commentOnSpot: async (spotPage, text, on) => {
        act(() => {
          eventsOf(tile).onPaneComment?.({
            canvas: { x: 40, y: 12 },
            page: spotPage,
            on,
          });
        });
        await until(() => expect(screen.getByRole("dialog")).toBeDefined());
        send(text);
      },
      close: () => {
        closedTiles.add(tile);
        for (const path of paths) pages.delete(pageKey(tile, path));
        view.rerender(tree(shown));
      },
      reopen: async () => {
        closedTiles.delete(tile);
        view.rerender(tree(shown));
        await settle();
        setCommenting(tile, true);
      },
      reportStatus: (path, status) =>
        act(() => eventsOf(tile).onStatus(path, status)),
      serve: (path) => serve(tile, path),
      play: async (path, hash) => {
        if (hash === null) navigations.delete(path);
        else navigations.set(path, { search: "", hash, visit: 1 });
        view.rerender(tree(shown));
        await settle();
      },
      files,
      page,
      settle,
      until,
      show: async (path) => {
        heads.set(path, sha256(files.text(path)));
        view.rerender(tree(shown));
        await settle();
      },
      comment: async (path, index, text) => {
        await press(path, index, text);
        await until(() =>
          expect(
            useAnchoredDraftStore.getState().byEpicId[EPIC_ID],
          ).toBeUndefined(),
        );
      },
      selectionOf: (path, index) => {
        const { marker, tid, tagName } = page(path).elements[index];
        return {
          artifactId: ARTIFACT_ID,
          boardPath: path,
          page: null,
          servedSha256: sha256(files.text(path)),
          element: canvasElement({ marker, tid, tagName }),
          textRange: null,
        };
      },
      edit: (selection, edit) => {
        if (sendEdit === null) throw new Error("no edit hook");
        return sendEdit({ selection, edit });
      },
    };
  };
  return tiles.map(surface);
}

/**
 * A comment session of its own for each case of the file that calls this, with
 * the stores a comment writes emptied around it.
 */
export function installLiveCommentHooks(
  opened: (session: CommentSession) => void,
): void {
  installServedPageHooks();
  beforeEach(() => {
    opened(openCommentSession());
    useAnchoredDraftStore.setState({ byEpicId: {} });
    useAnchorPositionsStore.setState({ mapByKey: {} });
    useCommentThreadsStore.setState({ activeByEpicId: {} });
    useCanvasSelectionStore.getState().clear();
  });
  afterEach(() => {
    cleanup();
    closeCommentSession();
    clearCommentEditorRegistryForTests();
    useAnchoredDraftStore.setState({ byEpicId: {} });
    useCanvasSelectionStore.getState().clear();
    vi.restoreAllMocks();
  });
}

export function elementAnchor(sent: SentCreate) {
  const { anchor } = sent.request;
  if (anchor?.kind !== "element") throw new Error("not an element comment");
  return anchor;
}

export const sentId = (session: CommentSession, index: number): string =>
  elementAnchor(session.sends[index]).elementId;

/** Comments, and waits for the computer's answer to be taken. */
export async function commentAndSave(
  session: CommentSession,
  boards: LiveBoards,
  index: number,
  text: string,
): Promise<void> {
  const sends = session.sends.length;
  await boards.comment(BOARD, index, text);
  await boards.until(() => expect(session.sends).toHaveLength(sends + 1));
  await boards.settle();
}

/** The computer holds each answer until the test lets it go. */
export function holdAnswers(session: CommentSession, boards: LiveBoards) {
  const held: Array<() => void> = [];
  const refusals: Array<(code: "FORBIDDEN") => void> = [];
  session.answer = (request) => {
    const answer = createDeferred<CreateCommentThreadResponse>();
    held.push(() => answer.resolve(boards.files.save(request)));
    refusals.push((code) => {
      try {
        void answerError(code)(request);
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        answer.reject(error);
      }
    });
    return answer.promise;
  };
  return { held, refusals };
}

export const pinNames = (): (string | null)[] =>
  Array.from(document.querySelectorAll("[data-comment-pin]"), (pin) =>
    pin.getAttribute("aria-label"),
  ).sort();

/** The frames a board has: the page on screen, and any loading to replace it. */
export function framesOf(path: string): HTMLIFrameElement[] {
  const board = document.querySelector(`[data-board="${path}"]`);
  if (board === null) throw new Error(`no board ${path}`);
  return iframesIn(board);
}
