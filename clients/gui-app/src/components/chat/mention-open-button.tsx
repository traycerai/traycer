import {
  use,
  useContext,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ListedChatRow } from "@/components/chat/agent-reference-resolution";
import type { MentionTarget } from "@/components/chat/mention-target";
import { useTaskReference } from "@/components/chat/use-task-reference";
import { useClickNotDrag } from "@/components/chat/use-click-not-drag";
import {
  listedChatRowsIn,
  useListedChatRows,
} from "@/components/chat/use-listed-chat-rows";
import { useMaybeBrowserSessionsContext } from "@/components/epic-canvas/renderers/browser-sessions-context";
import { isLiveBrowserInventory } from "@/components/epic-canvas/sidebar/use-browser-list-model";
import {
  useEpicTerminalRowOpen,
  useEpicTerminalRows,
} from "@/components/epic-canvas/sidebar/use-epic-terminals-panel";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import {
  openHeldTaskChat,
  openListedTaskChat,
  openTaskArtifact,
  openTaskChat,
  whenTaskChatRead,
} from "@/components/task-bots/task-panel/task-panel-open";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useTaskRecordRequester } from "@/hooks/epic/use-task-record-requester";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { browserSessionsCoordinatorsForEpic } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import {
  modifiersFromMouseEvent,
  tileIntent,
} from "@/lib/canvas/tile-open/intent";
import {
  MobileTileOpenTargetContext,
  type MobileTileOpenTarget,
} from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { chatLookupVerdict } from "@/lib/chats/ensure-chats-held";
import { openEpicFromList } from "@/lib/commands/actions/open-epic-from-list";
import { openEpicInBackground } from "@/lib/commands/actions/open-epic-in-background";
import {
  useEpicChatRecordListAuthoritative,
  useMaybeOpenEpicId,
} from "@/lib/epic-selectors";
import { useOptionalHostClient, type HostRpcRegistry } from "@/lib/host";
import { useOpenLink } from "@/lib/links/open-link";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { activateTabIntent } from "@/lib/tab-navigation";
import { openEpicFromListIntent } from "@/lib/tab-navigation/intents";
import { cn } from "@/lib/utils";
import { MarkdownLinkContext } from "@/markdown/links/markdown-link-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { makeBrowserSessionTileRef } from "@/stores/epics/canvas/tile-schema/browser-tile";
import { isOpenableEpicNodeKind } from "@/stores/epics/canvas/types";

/**
 * What a click on a mention comes to, decided at the click from what the
 * window knows then: it opens, or nothing opens and a notice says why.
 */
type MentionOpening =
  | {
      readonly kind: "open";
      readonly run: (
        event: MouseEvent<HTMLButtonElement>,
      ) => "opened" | "refused" | "file-link";
    }
  | { readonly kind: "gone"; readonly notice: string }
  | { readonly kind: "not-allowed"; readonly notice: string }
  | { readonly kind: "not-ready"; readonly notice: string };

const TASK_UNAVAILABLE: MentionOpening = {
  kind: "not-allowed",
  notice: "This task isn't available",
};
const TASK_NOT_READY: MentionOpening = {
  kind: "not-ready",
  notice: "This task can't be opened yet",
};
const CHAT_GONE = {
  kind: "gone",
  notice: "This chat is no longer in the task",
} as const satisfies MentionOpening;
const CHAT_AMBIGUOUS: MentionOpening = {
  kind: "not-allowed",
  notice: "This mention could name more than one chat",
};
const CHAT_NOT_READY = {
  kind: "not-ready",
  notice: "This chat can't be opened yet",
} as const satisfies MentionOpening;
const ARTIFACT_GONE: MentionOpening = {
  kind: "gone",
  notice: "This artifact is no longer in the task",
};
const ARTIFACT_NOT_HERE: MentionOpening = {
  kind: "not-allowed",
  notice: "This artifact can't be opened here",
};
const TERMINAL_GONE: MentionOpening = {
  kind: "gone",
  notice: "This terminal is no longer open",
};
const TERMINAL_AMBIGUOUS: MentionOpening = {
  kind: "not-allowed",
  notice: "This mention could name terminals on more than one computer",
};
const TERMINAL_NOT_READY: MentionOpening = {
  kind: "not-ready",
  notice: "The task's terminals aren't loaded yet",
};
const TERMINAL_NOT_HERE: MentionOpening = {
  kind: "not-allowed",
  notice: "This terminal can't be opened here",
};
const BROWSER_TAB_GONE: MentionOpening = {
  kind: "gone",
  notice: "This browser tab is no longer open",
};
const BROWSER_TAB_AMBIGUOUS: MentionOpening = {
  kind: "not-allowed",
  notice: "This mention could name browser tabs on more than one computer",
};
const BROWSER_TAB_NOT_READY: MentionOpening = {
  kind: "not-ready",
  notice: "The task's browser tabs aren't loaded yet",
};
const FILE_NOT_HERE = {
  kind: "not-allowed",
  notice: "This file can't be opened here",
} as const satisfies MentionOpening;

type ChipProps = ComponentProps<"button"> & {
  readonly children: ReactNode;
};

/**
 * A sent @-mention's chip as the control that opens what it names, with the
 * chip's own look: only the pointer and a key's focus ring tell it is one. It
 * takes the props a tooltip's trigger hands its child.
 *
 * It opens only what is certain at the click, and otherwise opens nothing
 * and says why:
 * - nothing of a task the person cannot open, or whose answer is not in;
 * - a task as a task's chip in a message does;
 * - a chat of the open task once the task's chat list has answered and names
 *   exactly one chat by that id, as a chat of the task panel opens;
 * - an artifact of the open task as its row in the task panel does;
 * - a terminal of the open task once every computer of the task has listed
 *   its terminals and exactly one row has that id, as the terminals panel
 *   opens it;
 * - a browser tab of the open task once every computer of the task streams
 *   a full list and exactly one lists that tab, as the browsers panel opens
 *   it;
 * - for an artifact of another task, that task on it; for a chat or a
 *   terminal of another task, that task;
 * - a file as a file link in the chat does, but only a file found there; a
 *   pull request or an issue as a GitHub link.
 */
export function MentionOpenButton(
  props: ChipProps & {
    readonly target: MentionTarget;
    readonly title: string;
  },
): ReactNode {
  const { target, title, ...rest } = props;
  const openEpicId = useMaybeOpenEpicId();
  switch (target.kind) {
    case "file":
      return <FileChip {...rest} path={target.path} />;
    case "link":
      return <LinkChip {...rest} url={target.url} />;
    case "browser-tab":
      return openEpicId === null ? (
        <ChipButton {...rest} resolve={() => BROWSER_TAB_NOT_READY} />
      ) : (
        <TaskAccessCheck
          taskId={openEpicId}
          render={(access) => (
            <BrowserTabChip
              {...rest}
              access={access}
              taskId={openEpicId}
              sessionId={target.sessionId}
              tabId={target.tabId}
            />
          )}
        />
      );
    case "task":
    case "chat":
    case "artifact":
    case "terminal":
      return (
        <TaskAccessCheck
          taskId={target.taskId}
          render={(access) => {
            const here = target.taskId === openEpicId;
            if (here && target.kind === "chat") {
              return (
                <ChatChip
                  {...rest}
                  access={access}
                  taskId={target.taskId}
                  chatId={target.chatId}
                />
              );
            }
            if (here && target.kind === "artifact") {
              return (
                <ArtifactChip
                  {...rest}
                  access={access}
                  taskId={target.taskId}
                  artifactId={target.artifactId}
                />
              );
            }
            if (here && target.kind === "terminal") {
              return (
                <TerminalChip
                  {...rest}
                  access={access}
                  taskId={target.taskId}
                  terminalId={target.terminalId}
                />
              );
            }
            return (
              <TaskChip
                {...rest}
                access={access}
                taskId={target.taskId}
                focusArtifactId={
                  target.kind === "artifact" ? target.artifactId : null
                }
                label={title}
              />
            );
          }}
        />
      );
  }
}

/**
 * The one button every kind draws, which acts on what the click resolves
 * to, with a mention's press rules (`useClickNotDrag`).
 */
function ChipButton(
  props: ChipProps & {
    readonly resolve: () => MentionOpening;
  },
): ReactNode {
  const { resolve, className, onClick, onMouseDown, ...rest } = props;
  const links = use(MarkdownLinkContext);
  const press = useClickNotDrag((event) => {
    const opening = resolve();
    if (opening.kind === "open") {
      // File links take their own click token. A refused choice leaves the
      // earlier lookup or projection wait intact.
      if (opening.run(event) === "opened") links?.supersedePendingFileLink();
      return;
    }
    toast.error(opening.notice);
  });
  return (
    <button
      type="button"
      {...rest}
      className={cn(
        className,
        "cursor-pointer focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
      )}
      onMouseDown={(event) => {
        onMouseDown?.(event);
        press.onMouseDown(event);
      }}
      onClick={(event) => {
        onClick?.(event);
        press.onClick(event);
      }}
      onAuxClick={press.onAuxClick}
    />
  );
}

/**
 * Whether the person may open the task a mention names, by the task chip's
 * own verdict: anything else is a refusal every kind gives before its own
 * lookup.
 */
type TaskAccess =
  | { readonly kind: "allowed"; readonly title: string | null }
  | { readonly kind: "refused"; readonly opening: MentionOpening };

function TaskAccessCheck(props: {
  readonly taskId: string;
  readonly render: (access: TaskAccess) => ReactNode;
}): ReactNode {
  const queryClient = useContext(QueryClientContext);
  const requester = useTaskRecordRequester(useOptionalHostClient());
  if (queryClient === undefined || requester === null) {
    return props.render({ kind: "refused", opening: TASK_NOT_READY });
  }
  return (
    <CheckedTaskAccess
      taskId={props.taskId}
      requester={requester}
      render={props.render}
    />
  );
}

function CheckedTaskAccess(props: {
  readonly taskId: string;
  readonly requester: HostClient<HostRpcRegistry>;
  readonly render: (access: TaskAccess) => ReactNode;
}): ReactNode {
  const reference = useTaskReference(props.taskId, props.requester);
  switch (reference.kind) {
    case "not-a-task":
      return props.render({ kind: "refused", opening: TASK_UNAVAILABLE });
    case "unsettled":
      return props.render({ kind: "refused", opening: TASK_NOT_READY });
    case "task":
      return props.render({ kind: "allowed", title: reference.title });
  }
}

function TaskChip(
  props: ChipProps & {
    readonly access: TaskAccess;
    readonly taskId: string;
    /** An artifact of the task to land on, or `null` for its own landing. */
    readonly focusArtifactId: string | null;
    readonly label: string;
  },
): ReactNode {
  const { access, taskId, focusArtifactId, label, ...rest } = props;
  const navigate = useNavigate();
  const router = useRouter();
  const resolve = (): MentionOpening => {
    if (access.kind === "refused") return access.opening;
    const title = access.title ?? label;
    return {
      kind: "open",
      run: (event) => {
        if (event.metaKey || event.ctrlKey || event.button === 1) {
          openEpicInBackground(taskId, title, "message_mention_chip");
          return "opened";
        }
        if (focusArtifactId === null) {
          openEpicFromList(navigate, taskId, router.state.location.pathname, {
            title,
            source: "message_mention_chip",
          });
          return "opened";
        }
        Analytics.getInstance().track(AnalyticsEvent.TaskOpened, {
          source: "message_mention_chip",
        });
        activateTabIntent(
          navigate,
          openEpicFromListIntent({
            epicId: taskId,
            focus: {
              focusArtifactId,
              focusAgentPublicId: undefined,
              focusedAt: Date.now(),
              focusThreadId: undefined,
              migrationSource: undefined,
            },
            name: title,
            replaceEmptyDraftId: null,
          }),
          undefined,
        );
        return "opened";
      },
    };
  };
  return <ChipButton {...rest} resolve={resolve} />;
}

/**
 * A chat of the open task, found among the chats its list names under every
 * owner once the list has answered. A chat it names under several owners
 * could be either, and does not open. One it names under no owner is gone
 * while the list holds every chat; while it holds only unarchived chats, it
 * is gone only once the task says it has no chat of the id, and otherwise is
 * read by id and opened as the list then names it.
 */
function ChatChip(
  props: ChipProps & {
    readonly access: TaskAccess;
    readonly taskId: string;
    readonly chatId: string;
  },
): ReactNode {
  const { access, taskId, chatId, ...rest } = props;
  const rows = useListedChatRows();
  const listAnswered = useEpicChatRecordListAuthoritative();
  const mobileTarget = use(MobileTileOpenTargetContext);
  const resolve = (): MentionOpening => {
    if (access.kind === "refused") return access.opening;
    if (!listAnswered) return CHAT_NOT_READY;
    return (
      listedChatOpening(taskId, chatId, rows, mobileTarget) ??
      unlistedChatOpening(taskId, chatId, mobileTarget)
    );
  };
  return <ChipButton {...rest} resolve={resolve} />;
}

/** How a chat mention opens from the rows its task lists; `null` for none under its id. */
function listedChatOpening(
  taskId: string,
  chatId: string,
  rows: ReadonlyArray<ListedChatRow>,
  mobileTarget: MobileTileOpenTarget | null,
): MentionOpening | null {
  const matches = rows.filter((row) => row.record.id === chatId);
  if (matches.length === 0) return null;
  if (matches.length > 1) return CHAT_AMBIGUOUS;
  const row: ListedChatRow = matches[0];
  if (row.pendingMove) return CHAT_NOT_READY;
  const opened = (): boolean =>
    ownListedChat(row)
      ? openTaskChat(taskId, chatId, mobileTarget)
      : openListedTaskChat(
          taskId,
          {
            chatId,
            name: row.record.name,
            ownerHostId: row.record.hostId,
            ownerUserId: row.ownerUserId,
          },
          mobileTarget,
        );
  return {
    kind: "open",
    run: () => {
      if (opened()) return "opened";
      toast.error(CHAT_NOT_READY.notice);
      return "refused";
    },
  };
}

/**
 * Whether a listed chat is the person's own, which the projection holds and
 * knows a bot from a thread; another person's is opened as the list names it.
 */
function ownListedChat(row: ListedChatRow): boolean {
  return (
    row.projectionOwnerUserId !== undefined &&
    row.projectionOwnerUserId === row.ownerUserId
  );
}

/**
 * A chat mention its task lists under no owner: gone while the list holds
 * every chat, or once the task says it has no chat of the id. A read by id
 * that failed or found no chat opens nothing. Otherwise the click reads it by
 * id and opens it as the list then names it, or says why it cannot
 * ({@link whenTaskChatRead}).
 */
function unlistedChatOpening(
  taskId: string,
  chatId: string,
  mobileTarget: MobileTileOpenTarget | null,
): MentionOpening {
  const store = getOpenEpicRegistry().peek(taskId)?.store ?? null;
  if (store === null || store.getState().chatListCoverage === "whole")
    return CHAT_GONE;
  switch (chatLookupVerdict(store, chatId)) {
    case "gone":
      return CHAT_GONE;
    case "notChat":
    case "failed":
      return CHAT_NOT_READY;
    case "held":
    case "unknown":
      break;
  }
  return {
    kind: "open",
    run: (event) => {
      const waiting = whenTaskChatRead(
        taskId,
        chatId,
        () =>
          openReadChat({
            taskId,
            chatId,
            rows: listedChatRowsIn(store.getState()),
            mobileTarget,
            event,
          }),
        (refusal) => {
          toast.error(
            refusal === "gone" ? CHAT_GONE.notice : CHAT_NOT_READY.notice,
          );
        },
      );
      if (waiting) return "opened";
      toast.error(CHAT_NOT_READY.notice);
      return "refused";
    },
  };
}

/**
 * Opens a chat mention its task has read by id as the list now names it, or
 * says why it cannot, and says whether the click is over. It is not while the
 * list names no chat of the id, nor while the person's own chat is not in
 * the projection yet, which a read reaches after the list, or has no kind
 * yet, as a child read before its parent.
 */
function openReadChat(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly rows: ReadonlyArray<ListedChatRow>;
  readonly mobileTarget: MobileTileOpenTarget | null;
  readonly event: MouseEvent<HTMLButtonElement>;
}): boolean {
  const { taskId, chatId, rows, mobileTarget, event } = input;
  const opening = listedChatOpening(taskId, chatId, rows, mobileTarget);
  if (opening === null) return false;
  if (opening.kind !== "open") {
    toast.error(opening.notice);
    return true;
  }
  const viewerUserId = useAuthStore.getState().contextMetadata?.userId ?? null;
  const row = rows.find((listed) => listed.record.id === chatId);
  if (
    row === undefined ||
    (row.ownerUserId !== viewerUserId && !ownListedChat(row))
  ) {
    opening.run(event);
    return true;
  }
  const opened = openHeldTaskChat(taskId, chatId, mobileTarget);
  if (opened === "not-held" || opened === "unsettled") return false;
  if (opened === "refused") toast.error(CHAT_NOT_READY.notice);
  return true;
}

function ArtifactChip(
  props: ChipProps & {
    readonly access: TaskAccess;
    readonly taskId: string;
    readonly artifactId: string;
  },
): ReactNode {
  const { access, taskId, artifactId, ...rest } = props;
  const resolve = (): MentionOpening => {
    if (access.kind === "refused") return access.opening;
    const handle = getOpenEpicRegistry().peek(taskId);
    if (handle === null) return ARTIFACT_GONE;
    const artifacts = handle.store.getState().artifacts.byId;
    if (!Object.hasOwn(artifacts, artifactId)) return ARTIFACT_GONE;
    const artifact = artifacts[artifactId];
    if (!isOpenableEpicNodeKind(artifact.kind)) return ARTIFACT_NOT_HERE;
    return {
      kind: "open",
      run: () => {
        openTaskArtifact(taskId, artifact, handle.hostId);
        return "opened";
      },
    };
  };
  return <ChipButton {...rest} resolve={resolve} />;
}

/**
 * A terminal of the open task, found among the rows its terminals panel
 * lists, only once every computer of the task has listed its terminals:
 * terminal ids are a computer's own, so until then a row with the id could
 * still turn up on another computer.
 */
function TerminalChip(
  props: ChipProps & {
    readonly access: TaskAccess;
    readonly taskId: string;
    readonly terminalId: string;
  },
): ReactNode {
  const { access, taskId, terminalId, ...rest } = props;
  const read = useEpicTerminalRows(taskId);
  const prepareOpenRow = useEpicTerminalRowOpen(taskId);
  const { openTile } = useEpicTileNavigation();
  const viewTabId = useEpicViewTabId();
  const resolve = (): MentionOpening => {
    if (access.kind === "refused") return access.opening;
    if (read.computerNeeded || viewTabId === null) return TERMINAL_NOT_HERE;
    const capability = read.durableAuthority.capability.status;
    const everyComputerListed =
      capability !== "unknown" &&
      !read.incompleteFleet &&
      read.list.isSuccess &&
      !read.durableFailed &&
      (capability !== "capable" ||
        read.durableAuthority.collection !== undefined);
    if (!everyComputerListed) return TERMINAL_NOT_READY;
    const matches = read.rows.filter(
      (row) => row.session.sessionId === terminalId,
    );
    if (matches.length === 0) return TERMINAL_GONE;
    if (matches.length > 1) return TERMINAL_AMBIGUOUS;
    const row = matches[0];
    return {
      kind: "open",
      run: (event) => {
        const tile = prepareOpenRow(row);
        if (tile === null) return "refused";
        openTile(
          {
            node: tile,
            target: { tabId: viewTabId },
            gesture: "explicit",
            modifiers: modifiersFromMouseEvent(event),
            placement: null,
            dedupe: true,
            source: "direct_ui",
          },
          "user",
        );
        return "opened";
      },
    };
  };
  return <ChipButton {...rest} resolve={resolve} />;
}

function FileChip(props: ChipProps & { readonly path: string }): ReactNode {
  const { path, ...rest } = props;
  const links = use(MarkdownLinkContext);
  const resolve = (): MentionOpening => {
    if (links === null) return FILE_NOT_HERE;
    return {
      kind: "open",
      run: () => {
        const handled = links.openFileLink({
          path,
          line: null,
          col: null,
          isDirectory: false,
          mustExist: true,
        });
        if (!handled) toast.error(FILE_NOT_HERE.notice);
        return handled ? "file-link" : "refused";
      },
    };
  };
  return <ChipButton {...rest} resolve={resolve} />;
}

function LinkChip(props: ChipProps & { readonly url: string }): ReactNode {
  const { url, ...rest } = props;
  const openLink = useOpenLink();
  const resolve = (): MentionOpening => ({
    kind: "open",
    run: (event) => {
      void openLink(url, "github", event);
      return "opened";
    },
  });
  return <ChipButton {...rest} resolve={resolve} />;
}

/**
 * A browser tab of the open task, opened as its row in the browsers panel
 * opens it, and only when every sessions stream of the task is live with
 * its full list (the panel's own test for a list it can trust) and exactly
 * one computer lists the tab.
 */
function BrowserTabChip(
  props: ChipProps & {
    readonly access: TaskAccess;
    readonly taskId: string;
    readonly sessionId: string;
    readonly tabId: string;
  },
): ReactNode {
  const { access, taskId, sessionId, tabId, ...rest } = props;
  const ambient = useMaybeBrowserSessionsContext();
  const { openTile } = useEpicTileNavigation();
  const viewTabId = useEpicViewTabId();
  const resolve = (): MentionOpening => {
    if (access.kind === "refused") return access.opening;
    if (viewTabId === null) return BROWSER_TAB_NOT_READY;
    const states = [
      ...(ambient === null ? [] : [ambient]),
      ...browserSessionsCoordinatorsForEpic(taskId).map((entry) => entry.state),
    ];
    if (states.length === 0 || !states.every(isLiveBrowserInventory)) {
      return BROWSER_TAB_NOT_READY;
    }
    const hostIds = new Set(
      states
        .filter((state) =>
          state.items.some(
            (session) =>
              session.sessionId === sessionId &&
              session.tabs.some((tab) => tab.tabId === tabId),
          ),
        )
        .flatMap((state) => (state.hostId === null ? [] : [state.hostId])),
    );
    if (hostIds.size === 0) return BROWSER_TAB_GONE;
    if (hostIds.size > 1) return BROWSER_TAB_AMBIGUOUS;
    const [hostId] = hostIds;
    return {
      kind: "open",
      run: () => {
        openTile(
          tileIntent(
            makeBrowserSessionTileRef({ hostId, sessionId, tabId }),
            { tabId: viewTabId },
            "single",
            "direct_ui",
          ),
          "user",
        );
        return "opened";
      },
    };
  };
  return <ChipButton {...rest} resolve={resolve} />;
}
