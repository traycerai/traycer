import {
  use,
  useContext,
  useRef,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { toast } from "sonner";
import type { MentionAttachment } from "@traycer/protocol/common/composer-mention-attrs";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ListedChatRow } from "@/components/chat/agent-reference-resolution";
import { useTaskReference } from "@/components/chat/task-reference-chip";
import { useListedChatRows } from "@/components/chat/use-listed-chat-rows";
import { useMaybeBrowserSessionsContext } from "@/components/epic-canvas/renderers/browser-sessions-context";
import { isLiveBrowserInventory } from "@/components/epic-canvas/sidebar/use-browser-list-model";
import {
  useEpicTerminalRowOpen,
  useEpicTerminalRows,
} from "@/components/epic-canvas/sidebar/use-epic-terminals-panel";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import {
  openListedTaskChat,
  openTaskArtifact,
  openTaskChat,
} from "@/components/task-bots/task-panel/task-panel-open";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useTaskRecordRequester } from "@/hooks/epic/use-task-record-requester";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { browserSessionsCoordinatorsForEpic } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import {
  modifiersFromMouseEvent,
  tileIntent,
} from "@/lib/canvas/tile-open/intent";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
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
import { makeBrowserSessionTileRef } from "@/stores/epics/canvas/tile-schema/browser-tile";
import { isOpenableEpicNodeKind } from "@/stores/epics/canvas/types";

/** What an @-mention in a sent message names. */
type MentionTarget =
  | { readonly kind: "task"; readonly taskId: string }
  | {
      readonly kind: "chat";
      readonly taskId: string;
      readonly chatId: string;
    }
  | {
      readonly kind: "artifact";
      readonly taskId: string;
      readonly artifactId: string;
    }
  | {
      readonly kind: "terminal";
      readonly taskId: string;
      readonly terminalId: string;
    }
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "link"; readonly url: string }
  | {
      readonly kind: "browser-tab";
      readonly sessionId: string;
      readonly tabId: string;
    };

/**
 * What an @-mention in a sent message opens, or `null` for one that names
 * nothing the app can open: a folder, a git ref, a worktree, a computer.
 */
export function mentionTarget(
  mention: MentionAttachment,
): MentionTarget | null {
  switch (mention.contextType) {
    case "file":
      return { kind: "file", path: mention.absolutePath ?? mention.path };
    case "github_pull_request":
    case "github_issue":
      return mention.url === "" ? null : { kind: "link", url: mention.url };
    case "browser-tab":
      return {
        kind: "browser-tab",
        sessionId: mention.sessionId,
        tabId: mention.tabId,
      };
    case "folder":
    case "git":
    case "worktree":
    case "host":
      return null;
    default:
      return entityTarget(mention);
  }
}

/** A task, or a chat, an artifact or a terminal of a task. */
function entityTarget(mention: MentionAttachment): MentionTarget | null {
  if (!("epicId" in mention)) return null;
  const taskId = mention.epicId;
  // A chat, a bot or a terminal the mention does not record opens its task.
  const inTask = (chatId: string | null): MentionTarget =>
    chatId === null
      ? { kind: "task", taskId }
      : { kind: "chat", taskId, chatId };
  switch (mention.contextType) {
    case "epic":
      return { kind: "task", taskId };
    case "chat":
      return inTask(mention.chatId);
    case "terminal-agent":
      return inTask(mention.terminalAgentId);
    case "bot":
      return inTask(mention.botTrunkChatId);
    case "terminal":
      return mention.terminalId === null
        ? { kind: "task", taskId }
        : { kind: "terminal", taskId, terminalId: mention.terminalId };
    default:
      return mention.artifactId === null
        ? { kind: "task", taskId }
        : { kind: "artifact", taskId, artifactId: mention.artifactId };
  }
}

/**
 * What a click on a mention comes to, decided at the click from what the
 * window knows then: it opens, or nothing opens and a notice says why.
 */
type MentionOpening =
  | {
      readonly kind: "open";
      readonly run: (event: MouseEvent<HTMLButtonElement>) => void;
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
const CHAT_GONE: MentionOpening = {
  kind: "gone",
  notice: "This chat is no longer in the task",
};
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

/** How far a press may move and still be a click, not a drag. */
const CLICK_SLOP_PX = 4;

/**
 * The one button every kind draws, which acts on what the click resolves
 * to. A press takes no focus, so a tap selects no message for its actions,
 * while a key still reaches it. A drag that starts on it opens nothing, even
 * one released on it; a key's click has no press.
 */
function ChipButton(
  props: ChipProps & {
    readonly resolve: () => MentionOpening;
  },
): ReactNode {
  const { resolve, className, onClick, onMouseDown, ...rest } = props;
  const press = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const act = (event: MouseEvent<HTMLButtonElement>): void => {
    // A key's click (no pointer, `detail` 0) skips any press a drag released
    // elsewhere left behind.
    const start = event.detail === 0 ? null : press.current;
    press.current = null;
    if (
      start !== null &&
      (Math.abs(event.clientX - start.x) > CLICK_SLOP_PX ||
        Math.abs(event.clientY - start.y) > CLICK_SLOP_PX)
    ) {
      return;
    }
    const opening = resolve();
    if (opening.kind === "open") {
      opening.run(event);
      return;
    }
    toast.error(opening.notice);
  };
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
        press.current = { x: event.clientX, y: event.clientY };
        event.preventDefault();
      }}
      onClick={(event) => {
        onClick?.(event);
        act(event);
      }}
      onAuxClick={(event) => {
        if (event.button === 1) act(event);
      }}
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
          return;
        }
        if (focusArtifactId === null) {
          openEpicFromList(navigate, taskId, router.state.location.pathname, {
            title,
            source: "message_mention_chip",
          });
          return;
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
      },
    };
  };
  return <ChipButton {...rest} resolve={resolve} />;
}

/**
 * A chat of the open task, found among the chats its list names under every
 * owner once the list has answered. A chat it names under no owner is gone,
 * and one it names under several could be either; neither opens.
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
    const matches = rows.filter((row) => row.record.id === chatId);
    if (matches.length === 0) return CHAT_GONE;
    if (matches.length > 1) return CHAT_AMBIGUOUS;
    const row: ListedChatRow = matches[0];
    if (row.pendingMove) return CHAT_NOT_READY;
    // The person's own chat is the projection's, which knows a bot from a
    // thread; another person's is opened as the list names it.
    const own =
      row.projectionOwnerUserId !== undefined &&
      row.projectionOwnerUserId === row.ownerUserId;
    const opened = (): boolean =>
      own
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
        if (!opened()) toast.error(CHAT_NOT_READY.notice);
      },
    };
  };
  return <ChipButton {...rest} resolve={resolve} />;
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
        if (tile === null) return;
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
      },
    };
  };
  return <ChipButton {...rest} resolve={resolve} />;
}

function LinkChip(props: ChipProps & { readonly url: string }): ReactNode {
  const { url, ...rest } = props;
  const openLink = useOpenLink();
  const links = use(MarkdownLinkContext);
  const resolve = (): MentionOpening => ({
    kind: "open",
    run: (event) => {
      // A file still being looked up from an earlier click must not open
      // over this one.
      links?.supersedePendingFileLink();
      void openLink(url, "github", event);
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
      },
    };
  };
  return <ChipButton {...rest} resolve={resolve} />;
}
