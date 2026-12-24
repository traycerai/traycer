// Boards of one artifact in the real selection provider and board frames, with
// only the far ends faked: each board's page, played by messages, and the
// computer that writes comment ids into the files.
import { createHash } from "node:crypto";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, vi } from "vitest";
import { insertTid } from "@traycer/html-source";
import type { RpcErrorCode } from "@traycer/protocol/framework/versioned-rpc-types";
import type {
  CreateCommentThreadAnchor,
  CreateCommentThreadRequest,
  CreateCommentThreadResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import {
  onScreen,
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
import { createAppQueryClient } from "@/lib/query-client";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import type { CanvasFrameEvents } from "../canvas-frame";
import { CanvasSelectionProvider } from "../canvas-selection-provider";
import { canvasElement } from "./canvas-edit-test-support";
import { LiveBoardStage } from "./live-board-stage";
import { titleOf } from "./live-board-title";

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
      readSpan: this.readSpan,
      resolveOutsideReference: () => null,
    };
  }

  private readonly threads = new Map<string, CreateCommentThreadResponse>();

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
      threadId: ids?.threadId ?? "",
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
}

/** A board's page: the elements of the file it was served, and their markers. */
export class LivePage {
  readonly elements: PageElement[];
  /** The page answers these that it did not do them. */
  readonly refused = new Set<string>();
  private handled: number;

  constructor(
    private readonly served: ServedPage,
    html: string,
  ) {
    this.elements = Array.from(
      html.matchAll(/<p(?: data-tid="([^"]*)")?>/g),
      (match) => ({ marker: match.index, tid: match.at(1) ?? null }),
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

  private find(params: Record<string, unknown>): PageElement | undefined {
    return this.elements.find((element) =>
      typeof params.tid === "string" && params.marker === undefined
        ? element.tid === params.tid
        : element.marker === params.marker,
    );
  }

  private describe(element: PageElement | undefined) {
    if (element === undefined) return null;
    return canvasElement({
      marker: element.marker,
      tid: element.tid,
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
        const element = this.elements.find(
          ({ marker }) => marker === params.marker,
        );
        if (element === undefined) return { stamped: false };
        element.tid = String(params.tid);
        return { stamped: true };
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
}

/** Mounts one board per path, each with its page served. */
export async function openLiveBoards(
  session: CommentSession,
  boards: Readonly<Record<string, string>>,
): Promise<LiveBoards> {
  // Without layout every box is zero-sized and no pin is placed.
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 800, 600),
  );
  const files = new BoardFiles();
  session.answer = files.save;
  const heads = new Map(
    Object.entries(boards).map(([path, text]) => [
      path,
      files.write(path, text),
    ]),
  );
  const pages = new Map<string, LivePage>();
  const host = runnerHost();
  const queryClient = createAppQueryClient();
  let events: CanvasFrameEvents | null = null;
  const onEvents = (next: CanvasFrameEvents): void => {
    events = next;
  };
  const tree = (paths: readonly string[]) => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostContext.Provider value={host}>
        <EpicSessionContext.Provider
          value={getOpenEpicRegistry().peek(EPIC_ID)}
        >
          <EpicSessionHostClientContext.Provider value={session.client}>
            <CanvasSelectionProvider
              epicId={EPIC_ID}
              artifactId={ARTIFACT_ID}
              artifactTitle="Canvas"
              artifactType="canvas"
              hostId={HOST_ID}
              viewTabId="tab-1"
              draftOwner="tile-1"
            >
              <LiveBoardStage
                paths={paths}
                sourceOf={(path) => files.source(path, heads.get(path) ?? "")}
                onEvents={onEvents}
              />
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
            </CanvasSelectionProvider>
          </EpicSessionHostClientContext.Provider>
        </EpicSessionContext.Provider>
      </RunnerHostContext.Provider>
    </QueryClientProvider>
  );
  const currentEvents = (): CanvasFrameEvents => {
    if (events === null) throw new Error("the provider gave no frame events");
    return events;
  };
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
      { interval: 5 },
    );
  };
  const paths = Object.keys(boards);
  const view = render(tree([]));
  // One board at a time: a page is proven by the newest mount's nonce.
  for (const [index, path] of paths.entries()) {
    view.rerender(tree(paths.slice(0, index + 1)));
    await settle();
    const served = pageIn(onScreen(titleOf(path)));
    await served.serve();
    pages.set(path, new LivePage(served, files.text(path)));
  }
  act(() => {
    currentEvents().onCanvasView?.({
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
  const page = (path: string): LivePage => {
    const found = pages.get(path);
    if (found === undefined) throw new Error(`no page for ${path}`);
    return found;
  };
  const pointAt = (path: string, index: number): void => {
    act(() => {
      currentEvents().onEditPointer(path, { x: index * 100, y: 0 });
    });
  };
  const pick = async (path: string, index: number): Promise<void> => {
    pointAt(path, index);
    await until(() => expect(screen.getByRole("dialog")).toBeDefined());
  };
  const press = async (
    path: string,
    index: number,
    text: string,
  ): Promise<void> => {
    await pick(path, index);
    typeIntoEditor(composerEditorAt(0), text);
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: /^Comment/,
      }),
    );
  };
  const serveReplacement = async (path: string): Promise<void> => {
    const board = document.querySelector(`[data-board="${path}"]`);
    const waiting = Array.from(board?.querySelectorAll("iframe") ?? []).find(
      (frame) => !frame.hasAttribute("title"),
    );
    if (waiting === undefined) throw new Error(`${path} is not being replaced`);
    const served = pageIn(waiting);
    await served.serve();
    pages.set(path, new LivePage(served, files.text(path)));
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
      view.rerender(tree(paths));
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
  };
}
