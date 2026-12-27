/**
 * Docs: see ./README.md
 *
 * Canonical command-palette "new chat" flow. Creates the chat through the
 * host, then waits for the returned ChatV200 id to appear in the live Epic
 * projection before opening the canvas tab.
 *
 *   - `openNewChatInActiveTile` - creates a root chat and opens it in
 *     the active group as a permanent tab once projected.
 *   - `openCreatedChatWhenProjected` - the shared open-when-projected seam
 *     (active-tile / split / target-group intents) reused by the chat
 *     handoff and the host-switch clone flow.
 *
 * Worktree intent - in-Epic new chats may receive an explicit seed copied from
 * the latest visible chat binding. When absent, the chat tab opens as a
 * placeholder and the per-chat worktree binding stays `null` until the user
 * resolves it at send time via the chat tile's create / import picker.
 */
import type { CreateChatResponse } from "@traycer/protocol/host/epic/unary-schemas";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { v4 as uuidv4 } from "uuid";
import { displayTitle } from "@/lib/display-title";
import type { CreateChatMutationInput } from "@/hooks/epic/use-epic-chat-mutations";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { subscribeToRegisteredEpics } from "@/lib/registries/subscribe-to-registered-epics";
import { reportableWarningToast } from "@/lib/reportable-error-toast";
import { appLogger } from "@/lib/logger";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import type { ExplicitTilePlacement } from "@/lib/canvas/tile-open/intent";
import { recordedChatOwner } from "@/lib/canvas/tile-open/listed-chat-owner";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import type { MobileTileOpenTarget } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import type {
  NavigateNestedFocus,
  NestedFocusProvenance,
} from "@/lib/epic-nested-focus-navigation";
import type { AnalyticsSource } from "@/lib/analytics";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";

const CHAT_PROJECTION_WAIT_MS = 30_000;

export interface CreateChatCommandCallbacks {
  readonly onSuccess: (result: CreateChatResponse) => void;
  readonly onError: (error: HostRpcError) => void;
}

// The request names its own `hostId` (built by `buildCreateChatRequest` from
// the caller's target host); the mutation hook only verifies that the client
// it is about to send on still addresses that host.
export type CreateChatCommand = (
  request: CreateChatMutationInput,
  callbacks: CreateChatCommandCallbacks,
) => void;

export interface CreatedChatOpenIntent {
  readonly epicId: string;
  readonly tabId: string;
  readonly chatId: string;
  readonly hostId: string;
  /**
   * Explicit placement for the created tile, or `null` to let the configured
   * conversation placement decide. The opener path (palette
   * open-into-target, side chat beside its source) is the only thing that
   * names a pane.
   */
  readonly placement: ExplicitTilePlacement | null;
  readonly source: AnalyticsSource;
  /**
   * Who asked for the tile this open commits. Not derivable from `source`,
   * which answers an analytics question: a `direct_ui` fork can still be
   * replayed with nobody at the keyboard, because the pending-sandbox queue
   * is persisted and rehydrates on load (`pending-sandbox-sends.tsx`), and a
   * commit claiming the person acted retires an artifact request the route is
   * still waiting on. The caller knows; this type refuses to guess.
   */
  readonly provenance: NestedFocusProvenance;
}

/**
 * `openWhenProjected` returns a cancel - the same one
 * `openCreatedChatWhenProjected` returns. Callers that wrap the
 * action in a React effect should plumb the outer action's returned
 * cancel into the cleanup.
 */
export type OpenWhenProjected = (intent: CreatedChatOpenIntent) => CancelFn;

export type CancelFn = () => void;

export interface OpenCreatedChatWhenProjectedWithNavigationArgs {
  readonly intent: CreatedChatOpenIntent;
  readonly navigateNestedFocus: NavigateNestedFocus;
  /**
   * The phone shell's slot the new chat lands in, from the list that created
   * it (`MobileTileOpenTargetContext`); `null` from anywhere else, where the
   * shell's one tile takes it.
   */
  readonly mobileTarget: MobileTileOpenTarget | null;
}

export interface OpenNewChatInActiveTileArgs {
  readonly epicId: string;
  readonly tabId: string;
  readonly hostId: string;
  /** Parent chat for a CHILD agent, or `null` for a top-level one. */
  readonly parentId: string | null;
  readonly worktreeIntent: WorktreeIntent | null;
  /** Stored title for the new chat - `""` for an ordinary empty chat (the
   *  "no title yet" convention; AI titling fills it on the first send). The
   *  clone flow passes a `Fork - <source> (<target host>)` title (see
   *  `cloneChatTitle`) so a clone keeps its name even when the create
   *  degrades to the settings-only retry, where no fork seed exists for the
   *  host to gap-fill from. */
  readonly title: string;
  /** Per-chat run settings to stamp on the new chat - `null` starts the chat
   *  with host defaults (today's behavior for every caller but the clone
   *  flow, which carries the source chat's own settings forward). */
  readonly settings: ChatRunSettings | null;
  /** Optional fork source - `null` for an ordinary empty chat (every caller
   *  but the clone flow). */
  readonly forkSource: CreateChatMutationInput["forkSource"] | null;
  readonly source: AnalyticsSource;
  /** Who asked - see `CreatedChatOpenIntent.provenance`. */
  readonly provenance: NestedFocusProvenance;
  readonly createChat: CreateChatCommand;
  readonly openWhenProjected: OpenWhenProjected;
  /** The create call failed outright (never reached `onSuccess`).
   *  `useEpicCreateChatForHostClient`'s own `onError` already toasts regardless of what
   *  this callback does, so it exists for a caller that needs to REACT to
   *  the failure, not merely report it - the clone flow is the
   *  one caller that does: a checkpoint-unavailable refusal retries
   *  settings-only instead of giving up. Every other caller passes a no-op. */
  readonly onCreateError: (error: HostRpcError) => void;
}

const noop: CancelFn = () => undefined;

export function openNewChatInActiveTile(
  args: OpenNewChatInActiveTileArgs,
): CancelFn {
  let cancelled = false;
  let projectionCancel: CancelFn | null = null;
  args.createChat(
    buildCreateChatRequest({
      epicId: args.epicId,
      // The host this open intent names, which is also the host the new chat
      // is bound to for life - not whichever host happens to be active when
      // the mutation fires.
      hostId: args.hostId,
      parentId: args.parentId,
      worktreeIntent: args.worktreeIntent,
      title: args.title,
      settings: args.settings,
      forkSource: args.forkSource,
    }),
    {
      onSuccess: (result) => {
        if (cancelled) return;
        projectionCancel = args.openWhenProjected({
          epicId: args.epicId,
          tabId: args.tabId,
          chatId: result.chatId,
          hostId: args.hostId,
          placement: null,
          source: args.source,
          provenance: args.provenance,
        });
      },
      onError: args.onCreateError,
    },
  );
  return () => {
    if (cancelled) return;
    cancelled = true;
    if (projectionCancel !== null) {
      projectionCancel();
      projectionCancel = null;
    }
  };
}

/**
 * Subscribe to the open-epic projection until `intent.chatId` lands,
 * then open it on the canvas. Caller-owned cancellation: the returned
 * function tears down the subscription and the 30s safety timeout.
 * React callers should plumb it into a `useEffect` cleanup so an
 * unmount mid-wait doesn't leave a dangling subscription.
 *
 * ## The wait is now a fallback, and it is no longer silent
 *
 * A chat created through the shared `epic.createChat` hooks is retained in the
 * open-epic store's pending-creation registry as soon as the create is
 * answered, so it is already in the projection when this runs and the open
 * happens on the first attempt - no subscription, no timer. The wait remains
 * for the cases the registry cannot cover (most concretely: the epic session
 * being rebuilt between the request and its answer, which loses the retained
 * row), and when it now runs out it SAYS SO. Burning 30s and doing nothing is
 * what made "clicked Fork, nothing happened for a minute" unreadable.
 */
export function openCreatedChatWhenProjected(
  intent: CreatedChatOpenIntent,
): CancelFn {
  return openCreatedChatWhenProjectedInternal(
    intent,
    commitWithoutNavigation,
    null,
  );
}

export function openCreatedChatWhenProjectedWithNavigation(
  args: OpenCreatedChatWhenProjectedWithNavigationArgs,
): CancelFn {
  return openCreatedChatWhenProjectedInternal(
    args.intent,
    args.navigateNestedFocus,
    args.mobileTarget,
  );
}

function openCreatedChatWhenProjectedInternal(
  intent: CreatedChatOpenIntent,
  navigateNestedFocus: NavigateNestedFocus,
  mobileTarget: MobileTileOpenTarget | null,
): CancelFn {
  // Any attempted open (successful or with a vanished target) is terminal;
  // only "chat not yet projected" keeps the wait alive - matching the
  // pre-analytics behavior of attempting the open exactly once.
  if (
    openProjectedChat(intent, navigateNestedFocus, mobileTarget) !==
    "not_projected"
  ) {
    return noop;
  }
  const registry = getOpenEpicRegistry();
  if (registry.get(intent.epicId) === null) return noop;

  let cancelled = false;
  let timeoutId: number | null = null;
  const cleanup: CancelFn = () => {
    if (cancelled) return;
    cancelled = true;
    unsubscribe();
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId);
      timeoutId = null;
    }
  };
  // The session that replaces this one in place can be the one the chat
  // record reaches.
  const unsubscribe = subscribeToRegisteredEpics(
    registry,
    [intent.epicId],
    () => {
      if (cancelled) return;
      if (
        openProjectedChat(intent, navigateNestedFocus, mobileTarget) ===
        "not_projected"
      ) {
        return;
      }
      cleanup();
    },
  );
  timeoutId = window.setTimeout(() => {
    if (cancelled) return;
    cleanup();
    reportChatProjectionWaitExpired(intent);
  }, CHAT_PROJECTION_WAIT_MS);
  return cleanup;
}

/**
 * The agent exists - `epic.createChat` answered - but this window never saw it
 * arrive, so there is nothing to open. Said out loud rather than swallowed:
 * the user's click produced a real chat on a real host, and the only thing that
 * failed is this client's view of it, which is exactly the distinction a silent
 * expiry destroyed.
 *
 * Logged as well as toasted, and the split is deliberate: the report context
 * below carries no ids, because an issue report is a privacy-safe payload and
 * naming the epic, chat and host in it would leak the user's workspace into
 * something they send to us. The renderer's own log is not that payload - it is
 * this device's console dump - so it is where the correlation belongs. Without
 * it a support engineer receives "an agent never arrived" and has no way to tie
 * it to which agent, on which host.
 */
function reportChatProjectionWaitExpired(intent: CreatedChatOpenIntent): void {
  appLogger.warn("[new-chat] created chat never reached this device", {
    epicId: intent.epicId,
    chatId: intent.chatId,
    hostId: intent.hostId,
  });
  reportableWarningToast(
    "Your new agent hasn't shown up here yet.",
    {
      description:
        "It was created - this device just hasn't received it yet. It should appear shortly; reopening the task re-reads the list.",
      id: "chat-projection-wait-expired",
    },
    createReportIssueContext({
      title: "New agent never reached this device",
      message: null,
      code: null,
      source: "Agent",
    }),
  );
}

function buildCreateChatRequest(args: {
  readonly epicId: string;
  readonly hostId: string;
  readonly parentId: string | null;
  readonly worktreeIntent: WorktreeIntent | null;
  readonly title: string;
  readonly settings: ChatRunSettings | null;
  readonly forkSource: CreateChatMutationInput["forkSource"] | null;
}): CreateChatMutationInput {
  const {
    epicId,
    hostId,
    parentId,
    worktreeIntent,
    title,
    settings,
    forkSource,
  } = args;
  return {
    epicId,
    hostId,
    parentId,
    // Ordinary chats are created with an empty stored title ("no title yet");
    // the "Untitled agent" fallback is applied at render via the display
    // helper, never baked into the stored title. The AI-generated title
    // overwrites the empty store only while it is still empty. The clone flow
    // passes a fork-decorated source title instead, which (when non-empty)
    // also correctly blocks AI titling from renaming the continuation.
    title,
    chatId: uuidv4(),
    workspaceMode: deriveWorkspaceMode(1, worktreeIntent),
    worktreeIntent,
    settings,
    forkSource,
  };
}

type ProjectedChatOpenResult =
  | "not_projected"
  | "opened"
  | "target_unavailable";

function openProjectedChat(
  intent: CreatedChatOpenIntent,
  navigateNestedFocus: NavigateNestedFocus,
  mobileTarget: MobileTileOpenTarget | null,
): ProjectedChatOpenResult {
  const handle = getOpenEpicRegistry().get(intent.epicId);
  if (handle === null) return "not_projected";
  const state = handle.store.getState();
  if (!Object.hasOwn(state.chats.byId, intent.chatId)) {
    return "not_projected";
  }
  const chat = state.chats.byId[intent.chatId];
  const node = {
    id: chat.id,
    instanceId: uuidv4(),
    type: "chat" as const,
    // Snapshot fallback label for the node: the raw title when present, else
    // the chat's kind's untitled name ("New bot", "New thread", "Untitled
    // agent"). Never the "New chat" placeholder.
    name: displayTitle(chat.title, chatTitleKindIn(state, chat.id)),
    hostId: intent.hostId,
  };
  // `openTile` owns placement, focus, the route write AND the `chat_opened`
  // analytics (`trackOpenedCanvasTile`), so this path no longer tracks by hand.
  const opened = openTileWithNavigation(
    {
      node,
      chatOwnerUserId: recordedChatOwner(state, node),
      target: { tabId: intent.tabId },
      gesture: "explicit",
      modifiers: null,
      placement: intent.placement,
      dedupe: true,
      source: intent.source,
    },
    navigateNestedFocus,
    { ...MANUAL_TILE_OPEN, provenance: intent.provenance, mobileTarget },
  );
  // A pane can disappear while host creation is in flight. The open is then
  // abandoned exactly as it was before analytics existed - no fallback pane,
  // no retry - and the only difference is that no `chat_opened` is emitted.
  if (opened === null) return "target_unavailable";
  return "opened";
}
