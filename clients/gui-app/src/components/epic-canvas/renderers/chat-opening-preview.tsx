import {
  use,
  useLayoutEffect,
  useMemo,
  useState,
  useRef,
  type RefObject,
} from "react";
import { z } from "zod";
import type { OpenViewPage } from "@traycer/protocol/host/open-view";
import { RestoredComposerContext } from "@/components/chat/composer/restored-chat-composer-context";
import { saveOpeningChatPosition } from "@/components/chat/chat-scroll-restoration";
import { rememberChatPreview } from "@/lib/perf/task-open-paint";
import { peekSavedChatTabState } from "@/stores/chats/chat-tab-state-cache";
import type { ChatTabPersistenceIdentity } from "@/stores/chats/chat-tab-persistence-key";
import {
  chatTranscriptJumpForTile,
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import { Button } from "@/components/ui/button";
import type { SelectedPaneProps } from "../opening/selected-pane";

type ChatContent = Extract<OpenViewPage["content"], { kind: "chat" }>;

const occurrence = z.object({
  kind: z.literal("occurrence"),
  generation: z.string(),
  orderKey: z.string(),
  rowId: z.string(),
});

export interface PreviewPosition {
  readonly anchor: string;
  readonly follow: boolean;
  readonly moved: boolean;
  readonly offset: number;
}

function selectedRow(
  page: OpenViewPage,
  content: ChatContent,
  resource: SelectedPaneProps["request"]["resource"],
) {
  try {
    const selected = occurrence.parse(JSON.parse(page.cut.anchor));
    if (selected.generation !== content.generation) return -1;
    // Only the first window answers the saved request. Paging selects a new row.
    if (
      page.cut.window === 0 &&
      resource.kind === "chat" &&
      resource.target.kind === "occurrence"
    ) {
      const { generation, orderKey, rowId } = resource.target;
      if (
        selected.generation !== generation ||
        selected.orderKey !== orderKey ||
        selected.rowId !== rowId
      )
        return -1;
    }
    return content.rows.findIndex(
      (row) =>
        row.orderKey === selected.orderKey && row.rowId === selected.rowId,
    );
  } catch {
    return -1;
  }
}

function savedPreviewOffset(
  identity: ChatTabPersistenceIdentity,
  rowId: string,
  restore: boolean,
): number {
  if (!restore) return 0;
  const saved = peekSavedChatTabState(identity);
  return saved?.mode === "free-scrolling" && saved.anchorRowKey === rowId
    ? saved.offset
    : 0;
}

function pendingJump(node: SelectedPaneProps["node"]) {
  const { hostId, id, instanceId } = node;
  const store = useChatTranscriptJumpStore.getState();
  return chatTranscriptJumpForTile(
    store.requestsByChatId[chatTranscriptJumpKey(hostId, id)],
    instanceId,
  );
}

// A later jump must still reach the live tile. Only deliberate movement
// supersedes the exact request this preview was opened to answer.
function initialJump(pane: SelectedPaneProps) {
  const { node, request } = pane;
  const { resource } = request;
  if (node.type !== "chat" || resource.kind !== "chat") return null;
  const jump = pendingJump(node);
  if (!jump) return null;
  const target = jump.target.kind === "end" ? { kind: "tail" } : jump.target;
  if (JSON.stringify(target) !== JSON.stringify(resource.target)) return null;
  return { hostId: node.hostId, id: node.id, requestId: jump.requestId };
}

export function ChatOpeningPreview(props: {
  readonly pane: SelectedPaneProps;
  readonly page: OpenViewPage;
  readonly positionRef: RefObject<PreviewPosition | null>;
}) {
  const { pane, page, positionRef } = props;
  const { content } = page;
  const { epicId, node } = pane;
  const identity = useMemo(
    () => ({
      epicId,
      chatId: node.id,
      hostId: node.hostId,
      tileInstanceId: node.instanceId,
    }),
    [epicId, node.id, node.hostId, node.instanceId],
  );
  const [jump] = useState(() => initialJump(pane));
  const movedByUser = useRef(false);
  const takePosition = () => {
    if (movedByUser.current) return;
    movedByUser.current = true;
    if (jump)
      useChatTranscriptJumpStore
        .getState()
        .consumeJump(jump.hostId, jump.id, jump.requestId);
  };
  const pageTo = (cursor: string) => {
    takePosition();
    pane.page(cursor);
  };
  const { request, signal, phase, onPaint, anchor, discard } = pane;
  const previousTop = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);
  const dock = use(RestoredComposerContext)?.dock;
  useLayoutEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const measure = () => {
      root.style.marginBottom = dock ? dock.offsetHeight + "px" : "";
      // A scroll can reach the DOM before its event. Let the reader's move
      // win over a concurrent resize instead of pulling them back to the end.
      if (
        root.scrollTop !== previousTop.current &&
        root.scrollHeight - root.clientHeight - root.scrollTop > 1
      )
        return;
      if (positionRef.current?.follow) root.scrollTop = root.scrollHeight;
      previousTop.current = root.scrollTop;
    };
    measure();
    const observer = new ResizeObserver(measure);
    // The recovery notice or a keyboard can resize the viewport on its own.
    observer.observe(root);
    if (dock) observer.observe(dock);
    return () => {
      observer.disconnect();
      root.style.marginBottom = "";
    };
  }, [dock, positionRef]);
  const selected =
    content.kind === "chat" ? selectedRow(page, content, request.resource) : -1;
  const installed = useRef<OpenViewPage | null>(null);
  const valid =
    content.kind === "chat" &&
    selected >= 0 &&
    !page.cut.empty &&
    content.rows.every((row) => row.text.trim() !== "") &&
    new Set(content.rows.map((row) => row.orderKey)).size ===
      content.rows.length;
  useLayoutEffect(() => {
    const root = scroller.current;
    if (!valid || root === null) {
      discard();
      return;
    }
    if (installed.current !== page) {
      installed.current = page;
      const target = root.children.item(selected);
      if (!target) {
        discard();
        return;
      }
      const follow =
        content.atEnd &&
        selected === content.rows.length - 1 &&
        request.resource.kind === "chat" &&
        request.resource.target.kind === "tail";
      const row = content.rows[selected];
      const savedOffset = savedPreviewOffset(
        identity,
        row.rowId,
        positionRef.current === null && jump === null,
      );
      root.scrollTop = follow
        ? root.scrollHeight
        : target.getBoundingClientRect().top -
          root.getBoundingClientRect().top +
          root.scrollTop -
          savedOffset;
      previousTop.current = root.scrollTop;
      const key =
        follow && request.hostId !== null
          ? JSON.stringify({ kind: "tail" })
          : page.cut.anchor;
      positionRef.current = {
        follow,
        moved: movedByUser.current,
        anchor: key,
        offset:
          target.getBoundingClientRect().top - root.getBoundingClientRect().top,
      };
      if (movedByUser.current)
        saveOpeningChatPosition(identity, row, {
          follow,
          offset: positionRef.current.offset,
          hostId: request.hostId,
          generation: content.generation,
        });
      if (key !== page.cut.anchor) anchor(key);
    }
    if (phase === "preview") onPaint();
  }, [
    phase,
    valid,
    page,
    content,
    identity,
    jump,
    positionRef,
    selected,
    request,
    anchor,
    onPaint,
    discard,
  ]);
  if (!valid) return null;

  function moved(root: HTMLDivElement, window: ChatContent) {
    if (
      signal.aborted ||
      (phase !== "preview" && phase !== "confirmed") ||
      installed.current !== page ||
      previousTop.current === root.scrollTop
    )
      return;
    previousTop.current = root.scrollTop;
    const top = root.getBoundingClientRect().top;
    const follow =
      window.atEnd &&
      root.scrollHeight - root.clientHeight - root.scrollTop <= 1;
    const index = follow
      ? window.rows.length - 1
      : Array.from(root.children).findIndex(
          (child) => child.getBoundingClientRect().bottom > top,
        );
    const row = window.rows[index];
    const element = root.children.item(index);
    if (!element) return;
    const key =
      follow && request.hostId !== null
        ? JSON.stringify({ kind: "tail" })
        : JSON.stringify({
            kind: "occurrence",
            generation: window.generation,
            orderKey: row.orderKey,
            rowId: row.rowId,
            ...(request.hostId === null
              ? {
                  firstOrderKey: window.rows[0]?.orderKey,
                  lastOrderKey: window.rows.at(-1)?.orderKey,
                }
              : {}),
          });
    takePosition();
    const previous = positionRef.current;
    positionRef.current = {
      moved: true,
      anchor: key,
      offset: element.getBoundingClientRect().top - top,
      follow,
    };
    saveOpeningChatPosition(identity, row, {
      follow,
      offset: positionRef.current.offset,
      hostId: request.hostId,
      generation: window.generation,
    });
    if (key !== previous?.anchor) anchor(key);
  }
  const { before, after } = page;
  return (
    <section
      className="flex h-full min-h-0 flex-col"
      aria-label="Conversation preview"
      data-pane-read=""
    >
      <div className="flex shrink-0 items-center gap-2 px-3 py-1 text-xs text-muted-foreground">
        <span>Saved conversation</span>
        {before !== null && (
          <Button size="sm" variant="ghost" onClick={() => pageTo(before)}>
            Earlier
          </Button>
        )}
        {after !== null && (
          <Button size="sm" variant="ghost" onClick={() => pageTo(after)}>
            Later
          </Button>
        )}
      </div>
      <div
        className="min-h-0 flex-1 overflow-y-auto px-4"
        ref={scroller}
        role="region"
        aria-label="Messages"
        onScroll={(event) => moved(event.currentTarget, content)}
      >
        {content.rows.map((row, index) => (
          <p
            key={row.orderKey}
            className="py-2 whitespace-pre-wrap break-words"
          >
            {index === selected && page.cut.window === 0 ? (
              <span
                data-open-inert=""
                ref={(text) =>
                  rememberChatPreview(
                    text,
                    jump?.requestId,
                    () => pendingJump(node)?.requestId,
                  )
                }
              >
                {row.text}
              </span>
            ) : (
              row.text
            )}
            {row.truncated ? (
              <span className="text-xs text-muted-foreground">
                {" "}
                … (excerpt)
              </span>
            ) : null}
          </p>
        ))}
      </div>
    </section>
  );
}
