// Boards of one artifact in the real selection provider and board frames, with
// only the far ends faked: each board's page, played by messages, and the
// computer that writes comment ids into the files.
import { createHash } from "node:crypto";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, onTestFinished, vi } from "vitest";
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
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import {
  pageIn,
  runnerHost,
  type PageRequest,
  type ServedPage,
} from "@/components/sandbox/__tests__/served-page-test-support";
import { CommentSidebar } from "@/components/comments/comment-sidebar";
import {
  composerEditorAt,
  typeIntoEditor,
} from "@/components/comments/__tests__/comment-submit-test-support";
import {
  answerError,
  ARTIFACT_ID,
  EPIC_ID,
  HOST_ID,
  type CommentSession,
} from "@/lib/comments/__tests__/pending-comment-test-support";
import { queryClient } from "@/lib/query-client";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import type { CanvasFrameEvents } from "../canvas-frame";
import type { CanvasSelection } from "../canvas-selection-store";
import { CanvasSelectionProvider } from "../canvas-selection-provider";
import { canvasElement } from "./canvas-edit-test-support";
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
  ): EpicEditArtboardResponse => {
    const { boardPath, servedSha256, locator, edit } = request;
    const text = this.text(boardPath);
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
    private readonly served: ServedPage,
    html: string,
  ) {
    this.elements = Array.from(
      html.matchAll(/<(p|b|h1)(?: data-tid="([^"]*)")?(?: [^>]*)?>/g),
      (match) => ({
        marker: match.index,
        tid: match.at(2) ?? null,
        tagName: match[1],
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

  private describe(element: PageElement | undefined) {
    if (element === undefined) return null;
    return canvasElement({
      marker: element.marker,
      tid: element.tid,
      tagName: element.tagName,
      box: this.box(element),
    });
  }

  private box(element: PageElement) {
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
      case "traycer/canvas/shift-markers": {
        for (const element of this.elements)
          if (element.marker > Number(params.at))
            element.marker += Number(params.delta);
        return { shifted: true };
      }
      default:
        return {};
    }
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
  /** Serves the page loading to replace the board's, from its file. */
  readonly serveReplacement: (path: string) => Promise<void>;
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

/** Mounts one board per path, each with its page served. */
export async function openLiveBoards(
  session: CommentSession,
  boards: Readonly<Record<string, string>>,
): Promise<LiveBoards> {
  const [only] = await openSurfaces(session, boards, ["tile-1"]);
  return only;
}

/** The same boards in two tiles, each with pages of its own. */
export async function openTwoSurfaces(
  session: CommentSession,
  boards: Readonly<Record<string, string>>,
): Promise<readonly [LiveBoards, LiveBoards]> {
  const [first, second] = await openSurfaces(session, boards, [
    "tile-1",
    "tile-2",
  ]);
  return [first, second];
}

async function openSurfaces(
  session: CommentSession,
  boards: Readonly<Record<string, string>>,
  tiles: readonly string[],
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
  // The sender reads lists again in the app's own client.
  onTestFinished(() => queryClient.clear());
  const events = new Map<string, CanvasFrameEvents>();
  const onEvents = new Map(
    tiles.map((tile) => [
      tile,
      (next: CanvasFrameEvents): void => {
        events.set(tile, next);
      },
    ]),
  );
  let sendEdit: ArtboardEditSend | null = null;
  const onSend = (next: ArtboardEditSend): void => {
    sendEdit = next;
  };
  const paths = Object.keys(boards);
  const tree = (shown: ReadonlyMap<string, readonly string[]>) => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostContext.Provider value={host}>
        <EpicSessionContext.Provider
          value={getOpenEpicRegistry().peek(EPIC_ID)}
        >
          <EpicSessionHostClientContext.Provider value={session.client}>
            {tiles.map((tile) => (
              <div key={tile} data-surface={tile}>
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
                    onEvents={onEvents.get(tile) ?? (() => undefined)}
                  />
                </CanvasSelectionProvider>
              </div>
            ))}
            <EditProbe onSend={onSend} />
            <CommentSidebar
              epicId={EPIC_ID}
              hostClient={session.client}
              artifactType="canvas"
              artifactId={ARTIFACT_ID}
              laneThreads={null}
              laneDroppedAt={null}
              commentRoomAvailability={{ kind: "available" }}
              anchorPositions={{ positions: new Map() }}
              currentUserId="viewer"
              canModerate
              onActivateThread={() => undefined}
            />
          </EpicSessionHostClientContext.Provider>
        </EpicSessionContext.Provider>
      </RunnerHostContext.Provider>
    </QueryClientProvider>
  );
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
  // One board at a time: a page is proven by the newest mount's nonce.
  for (const tile of tiles) {
    for (const [index, path] of paths.entries()) {
      shown.set(tile, paths.slice(0, index + 1));
      view.rerender(tree(shown));
      await settle();
      const frame = boardOf(tile, path).querySelector("iframe[title]");
      if (!(frame instanceof HTMLIFrameElement))
        throw new Error(`no page of ${path}`);
      const served = pageIn(frame);
      await served.serve();
      pages.set(pageKey(tile, path), new LivePage(served, files.text(path)));
    }
  }
  const eventsOf = (tile: string): CanvasFrameEvents => {
    const found = events.get(tile);
    if (found === undefined) throw new Error("no frame events");
    return found;
  };
  for (const tile of tiles)
    act(() => {
      eventsOf(tile).onCanvasView?.({
        tool: "comment",
        play: false,
        playedBoard: null,
        commenting: true,
        setCommenting: () => undefined,
        order: paths,
        sourceForBoard: (path) => files.source(path, heads.get(path) ?? ""),
        revealBoard: () => true,
        revealCanvasPoint: () => true,
        clearNodeSelection: () => undefined,
      });
    });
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
    const press = async (
      path: string,
      index: number,
      text: string,
    ): Promise<void> => {
      pointAt(path, index);
      await until(() => expect(screen.getByRole("dialog")).toBeDefined());
      typeIntoEditor(composerEditorAt(0), text);
      fireEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: /^Comment/,
        }),
      );
    };
    const serveReplacement = async (path: string): Promise<void> => {
      const waiting = Array.from(
        boardOf(tile, path).querySelectorAll("iframe"),
      ).find((frame) => !frame.hasAttribute("title"));
      if (waiting === undefined)
        throw new Error(`${path} is not being replaced`);
      const served = pageIn(waiting);
      await served.serve();
      pages.set(pageKey(tile, path), new LivePage(served, files.text(path)));
      await settle();
    };
    return {
      pointAt,
      press,
      serveReplacement,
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
