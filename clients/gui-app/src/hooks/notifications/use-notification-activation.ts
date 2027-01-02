import { openJoinNotification } from "@/lib/notifications/join-notification";
import {
  allowTask,
  type TaskCheck,
  useScopedTaskLoss,
} from "@/stores/epics/scoped-task-loss";
import { collectOpenEpicIds } from "@/stores/epics/canvas/store";
import {
  currentTaskLossSequence,
  taskLossFor,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import { use, useCallback, useMemo } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { v4 as uuidv4 } from "uuid";
import { useNavigate } from "@tanstack/react-router";
import { recheckTaskContextAnswers } from "@/lib/cloud-epic-tasks-query/cache";
import { isMobileApp } from "@/lib/mobile-app";
import {
  showDeniedTaskLink,
  useDeniedTaskLink,
} from "@/stores/notifications/denied-task-link";
import { readTaskLinkAccess } from "@/lib/notifications/is-task-link-refused";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  refreshPhoneEnvironment,
  phoneEnvironmentReady,
} from "@/stores/home/phone-environment-return";
import { rememberNotificationDraft } from "@/stores/home/phone-notification-draft";
import { useHostBinding } from "@/lib/host";
import { resolveAppWideHostClient } from "@/lib/host/binding-host-client";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { cloudChatViewerIdSnapshot } from "@/lib/chats/cloud-chat-list-cache";
import {
  CHAT_GONE_WAIT_MS,
  isChatGone,
} from "@/lib/notifications/is-chat-gone";
import { readEffectiveHostIdSnapshot } from "@/stores/host/selection-authority-store";
import { useNotificationOpeningStore } from "@/stores/notifications/notification-opening-store";
import {
  routeNotificationForHost,
  type NotificationNavigate,
  type NotificationPayload,
} from "@/lib/notifications";

export type NotificationActivationOutcome = "success" | "failure";

export interface NotificationActivationInput {
  readonly payload: NotificationPayload;
  readonly receivedAt: number;
  /** Feed correlation for this activation's acknowledgment. `null` when
   * there is no feed identity to acknowledge (a legacy native payload). */
  readonly feedId: string | null;
  /** Cloud rows retain their owning host. Approval/interview navigation must
   * target that host rather than the relay host that delivered the feed. */
  readonly originHostId?: string | null;
  /** Called after routing or a failed access check. A superseded press
   * never acknowledges the occurrence. */
  readonly onResult: ((outcome: NotificationActivationOutcome) => void) | null;
}

// Closed tabs no longer participate in the coordinator's directory rechecks.
// Only the denial held at the start of this press can be retired by its grant.
function acceptTaskGrant(
  taskId: string,
  prior: TaskCheck | undefined,
  sequence: number,
) {
  const blocked = useScopedTaskLoss.getState().entries.get(taskId);
  if (!blocked) return true;
  const loss = taskLossFor(
    useTaskLossRegister.getState(),
    blocked.userId,
    null,
    taskId,
  );
  if (loss && (loss.sequence > sequence || loss.loss === "gone")) return false;
  // Route to an open tab so the coordinator can verify its placement and
  // refresh its session. Never clear the tab's denial on the link read alone.
  if (collectOpenEpicIds().includes(taskId))
    return (
      !!prior?.confirmed &&
      blocked.confirmed &&
      (blocked === prior || blocked.status === "checking")
    );
  return blocked === prior && blocked.status === "denied" && allowTask(blocked);
}

export interface NotificationActivationController {
  readonly activate: (input: NotificationActivationInput) => void;
}

/** A durable host feed id is prefixed `host:` by `merged-notifications.ts`'s
 * `hostFeedId`; only those carry a host to guard against a switch. */
function isHostFeedId(feedId: string | null): boolean {
  return feedId !== null && feedId.startsWith("host:");
}

export function notificationPayloadRequiresOriginHost(
  payload: NotificationPayload,
): boolean {
  // A parked browser session lives on ONE host for life, so a row routed
  // anywhere else opened nothing - same rule as a prompt.
  return (
    payload.kind === "approval" ||
    payload.kind === "interview" ||
    payload.kind === "feedbackDraft" ||
    payload.kind === "browserSession"
  );
}

function hostFeedStayedOnOrigin(input: {
  readonly feedId: string | null;
  readonly beforeRouteHostId: string | null;
  readonly afterRouteHostId: string | null;
}): boolean {
  return (
    !isHostFeedId(input.feedId) ||
    input.afterRouteHostId === input.beforeRouteHostId
  );
}

/**
 * Opens feed-backed notifications through the default host scope.
 *
 * Join requests and answers first confirm the account and access. A phone
 * can resume with cached task names, so refresh the account before checking
 * the task grant. Desktop also checks the grant for named environments.
 *
 * A chat row with somewhere else to go once its chat is
 * gone (`ChatNotificationPayload.ifGone`) first asks whether it is, for at most
 * `CHAT_GONE_WAIT_MS`, and opens the chat unless told so. Meanwhile
 * `useNotificationOpeningStore` names it and a second press on it is ignored.
 * It opens nothing if another notice was pressed since, or another account
 * signed in.
 *
 * `onResult` fires synchronously right after routing, so a caller closing on
 * success (the notification center) closes on dispatch; any resulting
 * `markRead` is a real background host write - success marks the row read,
 * failure leaves it unread via server truth (no optimistic read-state here
 * for a failed write to reconcile).
 *
 * The routed surface uses the serving computer or its own tab binding.
 * The notification center and focus bridge check whether the origin can
 * be reached before routing.
 *
 * What activation still owns is whether it may CLAIM the prompt was opened.
 * An origin-required payload (approval / interview) that did not reach a
 * target bound to its origin completes as `"failure"`, so the row stays
 * unread instead of being credited to a host that never showed it.
 *
 * The origin-host guard still applies to the acknowledgment: a host-scoped
 * feed id (`isHostFeedId`) only completes as `"success"` while the client's
 * CURRENT bound host still matches the host captured just before routing -
 * routing can still re-point the window through the authority (an epic that
 * lives on a different host), so this settles the row as unread/
 * no-acknowledgment rather than crediting the wrong host's notification.
 */
export function useNotificationActivation(): NotificationActivationController {
  return useNotificationActivationWithNavigate(useNavigate());
}

/**
 * Binds notification activation to an explicitly owned router.
 *
 * The host notification stream intentionally mounts above `RouterProvider`,
 * so its toast callback cannot use TanStack's ambient router context. The app
 * passes the per-window router's navigate function through this seam; routed
 * notification surfaces mounted below `RouterProvider` use the ambient hook
 * above.
 */
export function useNotificationActivationWithNavigate(
  navigate: NotificationNavigate,
): NotificationActivationController {
  const binding = useHostBinding();
  const queryClient = use(QueryClientContext);
  const effectiveHostId = useEffectiveHostId();
  // APP-WIDE BY INTENT, and it must stay that way if this ever mounts under a
  // host-scoped subtree. `beforeRouteHostId`/`afterRouteHostId` below record
  // which host the WINDOW was addressing across an activation (it must not
  // move) - that is a property of the window, not of whatever surface happens
  // to be on screen, and a scoped panel's host would report a move that never
  // happened.
  const client = useMemo(
    () => resolveAppWideHostClient(binding, effectiveHostId),
    [binding, effectiveHostId],
  );

  const open = useCallback(
    (input: NotificationActivationInput) => {
      // BOTH sides of the comparison are the POINTER, not a resolved row.
      // Mixing the two terms would fire this guard whenever the effective
      // host's directory row had not landed yet (`getActiveHostId()` answers
      // `null` there while the pointer names a host) - a routing failure
      // reported for a window that never moved. `null` when there is no host
      // runtime at all, which keeps the no-runtime case reporting success.
      //
      // READ LIVE, same as the "after" read below: `effectiveHostId` is the
      // render-scoped value, and a host move that lands between the render
      // that produced this callback and the click that invokes it would
      // otherwise be attributed to the activation itself (the "before" snapshot
      // would already be stale before routing even starts).
      const beforeRouteHostId =
        client === null ? null : readEffectiveHostIdSnapshot();
      const originHostId = input.originHostId ?? null;
      // ORIGIN-REQUIRED routes may not fall back to the hostless intent.
      //
      // A prompt names its origin host, and the route opens its chat bound to
      // that host. A route that could not (it returns `false`: no chat to
      // bind, or no host to bind it to) resolves through whichever host is
      // effective, which is not where the prompt can be answered. This never
      // SELECTS the origin host - a notification click is not the app-wide
      // selection's writer - and it refuses the ACKNOWLEDGMENT rather than the
      // navigation: opening the epic is useful either way, while marking a
      // prompt read that was never opened on its host is wrong.
      //
      // Narrow on purpose. It fires only on POSITIVE evidence that the route
      // landed somewhere else - an origin host that is known, an effective host
      // that is known, and the two differing - because the alternative reads a
      // missing effective pointer as "wrong host" and strands ordinary
      // same-host prompts whose authority has simply not attached yet.
      const requiresOriginHost = notificationPayloadRequiresOriginHost(
        input.payload,
      );
      const routedToOriginBoundTarget = routeNotificationForHost(
        navigate,
        input.payload,
        input.receivedAt,
        {
          originHostId,
          effectiveHostId: beforeRouteHostId,
        },
      );
      if (
        requiresOriginHost &&
        !routedToOriginBoundTarget &&
        originHostId !== null &&
        beforeRouteHostId !== null &&
        originHostId !== beforeRouteHostId
      ) {
        input.onResult?.("failure");
        return;
      }
      if (
        !hostFeedStayedOnOrigin({
          feedId: input.feedId,
          beforeRouteHostId,
          // A pinned requester cannot see a host switch. Sample the store
          // at click and after routing so changes since render are visible.
          // Tests seed the store so they exercise both live reads.
          afterRouteHostId:
            client === null ? null : readEffectiveHostIdSnapshot(),
        })
      ) {
        input.onResult?.("failure");
        return;
      }
      input.onResult?.("success");
    },
    [client, navigate],
  );

  const checkJoin = useCallback(
    (input: NotificationActivationInput) => {
      const { payload, feedId } = input;
      if (
        payload.kind !== "environment_join_requested" &&
        payload.kind !== "environment_join_answered"
      )
        return false;
      if (!binding || !queryClient) {
        input.onResult?.("failure");
        return true;
      }
      useNotificationOpeningStore.setState({ feedId });
      const press = useNotificationOpeningStore.getState();
      const current = () => useNotificationOpeningStore.getState() === press;
      void openJoinNotification(binding.auth, queryClient, payload, current)
        .catch(() => false)
        .then((ok) => {
          if (!current()) return;
          useNotificationOpeningStore.setState({ feedId: null });
          input.onResult?.(ok ? "success" : "failure");
        });
      return true;
    },
    [binding, queryClient],
  );
  const openChecked = useCallback(
    (input: NotificationActivationInput) => {
      if (checkJoin(input)) return;
      const taskId =
        "epicId" in input.payload ? input.payload.epicId : undefined;
      if (!taskId) {
        open(input);
        return;
      }
      const phone = isMobileApp();
      const prior = useScopedTaskLoss.getState().entries.get(taskId);
      if (
        !prior &&
        !phone &&
        !useAuthStore.getState().contextMetadata?.directory
      ) {
        open(input);
        return;
      }
      const userId = signedInUserId(useAuthStore.getState());
      if (!binding || !userId || !client || !queryClient) {
        input.onResult?.("failure");
        return;
      }
      const viewer = currentViewerGeneration();
      useNotificationOpeningStore.setState({
        feedId: input.feedId ?? uuidv4(),
      });
      // A → B → A is three distinct presses, even when the feed id repeats.
      const press = useNotificationOpeningStore.getState();
      const current = () => {
        if (press !== useNotificationOpeningStore.getState()) return false;
        if (
          viewer === currentViewerGeneration() &&
          userId === signedInUserId(useAuthStore.getState())
        )
          return true;
        useNotificationOpeningStore.setState({ feedId: null });
        return false;
      };
      const sequence = currentTaskLossSequence();
      const verification =
        phone || prior
          ? refreshPhoneEnvironment(binding.auth, queryClient)
          : Promise.resolve(true);
      void verification.then(async (verified) => {
        if (!current()) return;
        const access = verified
          ? await readTaskLinkAccess(queryClient, client, taskId, 5_000)
          : "unknown";
        if (!current()) return;
        useNotificationOpeningStore.setState({ feedId: null });
        if (
          access !== "allowed" ||
          !phoneEnvironmentReady() ||
          !acceptTaskGrant(taskId, prior, sequence)
        ) {
          if (
            access === "denied" ||
            useScopedTaskLoss.getState().entries.get(taskId)?.status ===
              "denied"
          )
            showDeniedTaskLink(taskId);
          input.onResult?.("failure");
          return;
        }
        recheckTaskContextAnswers(queryClient, { hostId: null, userId }, [
          taskId,
        ]);
        if (phone) rememberNotificationDraft(taskId);
        open(input);
      });
    },
    [binding, client, open, queryClient, checkJoin],
  );

  const activate = useCallback(
    (input: NotificationActivationInput) => {
      const { payload, feedId } = input;
      useDeniedTaskLink.setState({ link: null });
      if (
        feedId !== null &&
        useNotificationOpeningStore.getState().feedId === feedId
      )
        return;
      if (
        payload.kind !== "chat" ||
        payload.ifGone === undefined ||
        payload.chatId === undefined ||
        feedId === null ||
        client === null ||
        queryClient === undefined
      ) {
        useNotificationOpeningStore.setState({ feedId: null });
        openChecked(input);
        return;
      }
      const { epicId, chatId, ifGone } = payload;
      const viewerUserId = cloudChatViewerIdSnapshot();
      useNotificationOpeningStore.setState({ feedId });
      const press = useNotificationOpeningStore.getState();
      void isChatGone({
        queryClient,
        client,
        epicId,
        chatId,
        waitMs: CHAT_GONE_WAIT_MS,
      }).then((gone) => {
        if (useNotificationOpeningStore.getState() !== press) return;
        useNotificationOpeningStore.setState({ feedId: null });
        if (cloudChatViewerIdSnapshot() !== viewerUserId) return;
        openChecked(gone ? { ...input, payload: ifGone } : input);
      });
    },
    [client, openChecked, queryClient],
  );

  return { activate };
}
