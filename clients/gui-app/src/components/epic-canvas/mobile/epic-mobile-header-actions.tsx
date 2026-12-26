import { useCallback, useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import { SquareStack } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InlineTitleField } from "@/components/epic-canvas/mobile/inline-title-field";
import { useMobileTileListForm } from "@/components/epic-canvas/mobile/use-mobile-tile-level2-form";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  epicTabRightActionsKey,
  useMobileHeaderStore,
} from "@/stores/layout/mobile-header-store";
import { useIsMobileSwitcherMounted } from "@/stores/epics/mobile-switcher-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import {
  useRegisteredEpicLocalHome,
  useRegisteredEpicPermissionRole,
} from "@/lib/epic-selectors";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { isEditableRole } from "@/lib/epic-permissions";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useEpicUpdateTitle } from "@/hooks/epic/use-epic-title-mutation";
import { resolveTaskTabTitleRequester } from "@/lib/epic-title-requester";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { useHeaderTabForRef } from "@/stores/tabs/use-header-tabs";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";
import {
  readRegisteredTaskTitleBusy,
  runDirectTaskTitleWrite,
  useRegisteredTaskTitleBusy,
} from "@/hooks/epic/use-write-field-busy";
import {
  getEpicSessionHandleHostClient,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { reconcileAuthoritativeEpicTitleInCloudTaskCaches } from "@/lib/cloud-epic-tasks-query/cache";
import {
  settleDetachedEpicTitleCommit,
  settleEpicTitleWrite,
} from "@/lib/epic-title-write-settlement";

/**
 * Fills the mobile-header right-actions slot on the epic route with the tab
 * switcher trigger. Tapping it opens the task's drawer, which the epic tile
 * view mounts - the two halves talk through stores because this trigger
 * renders from the app provider stack, OUTSIDE the epic session tree.
 *
 * Disabled until a drawer is actually mounted for this tab. The header slot is
 * bound for the whole epic PANE, but the drawer only mounts from the canvas
 * branches that have a session and a loaded snapshot - so while the epic is
 * still loading (header titled, body a skeleton), and on the fetch-error and
 * repoint-failure branches, this control is on screen with nothing listening.
 * It used to accept the tap anyway and write the open flag into the store,
 * which read as a dead button and then popped the list open unasked once the
 * canvas mounted and picked the stale flag up. Natively `disabled`, not
 * `aria-disabled`: the tap must not reach `setOpen` at all, and the base button
 * variant already carries the muted `disabled:opacity-50` treatment.
 *
 * Ungated by permission: switching tabs reads, it does not mutate, so a viewer
 * gets the same trigger. The create actions inside the drawer carry their own
 * editor gate.
 *
 * Drawn only in the `bar` form: in the `pane` form each tile's own header
 * opens the drawer. Beside a status column it joins the tile's own controls on
 * the rail, after them.
 */
export function EpicMobileSwitcherTrigger(props: { readonly tabId: string }) {
  const { tabId } = props;
  const setOpen = useMobileTaskPanelStore((state) => state.setOpen);
  const mounted = useIsMobileSwitcherMounted(tabId);
  const form = useMobileTileListForm(tabId);
  const rail = useMobileHeaderStore((state) =>
    state.railSlot?.dataset.tabId === tabId ? state.railSlot : null,
  );
  if (form !== "bar") return null;
  const trigger = (
    <Button
      type="button"
      variant="muted"
      size="icon-touch"
      aria-label="Switch tab"
      data-testid="mobile-epic-switcher-trigger"
      disabled={!mounted}
      onClick={() => setOpen(tabId, true)}
      className="order-last shrink-0"
    >
      <SquareStack className="size-4" />
    </Button>
  );
  return rail === null ? trigger : createPortal(trigger, rail);
}

/**
 * The epic's name in the mobile header, renamed in place: tapping it turns the
 * title into its own field, and the committed value goes through the canonical
 * epic-rename mutation. The committed name reaches this control back through
 * the same live session the header resolved it from, so no separate tab-name
 * write is needed - and it must be that session, because the tab record's copy
 * is only refreshed by the epic route's active-session effects, which the
 * restore this control has to work under never mounts.
 *
 * Renaming is editor-only (the same role predicate the sidebar uses, read
 * through the header-safe registry accessor because this renders outside the
 * epic session tree); a viewer sees plain text.
 */
export function MobileEpicHeaderTitle(props: {
  readonly epicId: string;
  readonly title: string;
}): ReactNode {
  const { epicId, title } = props;
  // Renaming a cloud-homed epic is a CLOUD write (`epic.updateTitle` carries
  // the CloudData `epic.update` contract) sent over the local-host connection,
  // which does not carry the renderer's verdict. So the role alone is not
  // admission: a session demoted to `unverified` keeps this Epic open but must
  // not spend the retained credential on a rename. A local-homed epic renames
  // on this machine's own disk and stays editable - the same rule and the
  // same exemption as the History rows and the desktop tab strip.
  const localHome = useRegisteredEpicLocalHome(epicId);
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const titlePermission = useRegisteredEpicPermissionRole(epicId);
  const titleBusy = useRegisteredTaskTitleBusy(epicId);
  const moving = useTaskMoveFreeze(epicId) !== null;
  const assistantTask = useIsAssistantTask(epicId);
  const canEdit =
    !assistantTask &&
    !moving &&
    isEditableRole(titlePermission) &&
    (localHome || cloudAuthorized);
  const focusedTab = useHeaderTabForRef(useTabsStore(selectHostFocusedRef));
  const tabHostId =
    focusedTab?.kind === "epic" && focusedTab.epicId === epicId
      ? focusedTab.hostId
      : null;
  const updateTitle = useEpicUpdateTitle();
  const queryClient = useQueryClient();
  const handleCommit = useCallback(
    async (next: string) => {
      // An edit opened before a move started still commits on blur or Enter.
      if (useTaskMoveDialogStore.getState().frozenTasks.has(epicId)) return;
      // Re-checked at COMMIT, not only at admission: an edit opened before a
      // demotion would otherwise land on the retained credential after the
      // verdict was withdrawn. Same exemption as the gate above.
      if (
        !localHome &&
        !authorizesCloudCapability(useAuthStore.getState().status)
      ) {
        return;
      }
      // Optimistic overlay, so this control behaves identically to the wide
      // viewport's tab strip. Both were RPC-only here until 1.1, which meant
      // the SAME user on the SAME device got different feedback either side of
      // a 768px window drag - `useIsMobileViewport()` is a media query, not a
      // platform. Reached through the registry rather than `useOpenEpicHandle`
      // because this renders outside the epic session tree, exactly as the
      // permission-role read above does.
      const handle = getOpenEpicRegistry().peek(epicId);
      if (handle !== null) {
        const sessionClient = getEpicSessionHandleHostClient(handle);
        const hostId = sessionClient?.getActiveHostId() ?? null;
        const userId = sessionClient?.getRequestContextUserId() ?? null;
        const state = handle.store.getState();
        const submission = state.submitWriteCommand({
          kind: "update-epic-title",
          title: next,
          updatedAt: Date.now(),
        });
        if (submission === "busy") return;
        const commandId = await submission;
        if (commandId === null) return;
        settleEpicTitleWrite(state.waitForWriteCommand(commandId), {
          onCommitted: () => {
            // This arm bypasses `useEpicUpdateTitle`, so it owns the analytics
            // and cache update that hook normally performs.
            Analytics.getInstance().track(AnalyticsEvent.TaskRenamed, {
              source: "direct_ui",
            });
            toast.success("Task renamed");
            if (userId === null) return;
            reconcileAuthoritativeEpicTitleInCloudTaskCaches(
              queryClient,
              { hostId, userId },
              epicId,
              next,
            );
          },
          source: "Task mobile header",
          handle,
        });
        return;
      }
      const requester = resolveTaskTabTitleRequester({
        binding: getHostBindingSnapshot(),
        queryClient,
        epicId,
        tabHostId,
        localHome,
      });
      return runDirectTaskTitleWrite(epicId, () =>
        updateTitle.mutateAsync({
          requester,
          epicDelta: { id: epicId, title: next, updatedAt: Date.now() },
        }),
      ).catch(() => undefined);
    },
    [epicId, localHome, queryClient, tabHostId, updateTitle],
  );
  return (
    <InlineTitleField
      value={title}
      editable={canEdit}
      disabled={titleBusy}
      isBlocked={() => readRegisteredTaskTitleBusy(epicId)}
      // Wrapped: the prop is declared void-returning and the commit is a
      // round trip now. `void` states the fire-and-forget the caller already
      // assumed, instead of leaking a promise into a void slot.
      onCommit={(next: string) => {
        settleDetachedEpicTitleCommit(handleCommit(next), "Task mobile header");
      }}
      inputLabel="Task title"
      testId="mobile-epic-header-title"
      className="min-w-0 flex-1 truncate font-medium text-foreground"
    />
  );
}

/**
 * What the assistant's tab has in place of the switcher: the place its view
 * draws its menu in.
 */
function AssistantMenuSlot(): ReactNode {
  const setSlot = useMobileHeaderStore((state) => state.setTaskActionsSlot);
  return <span ref={setSlot} className="contents" />;
}

/**
 * Registers this epic tab's header actions (the tab switcher trigger) while
 * the pane is mounted - focused or merely retained - self-gated on
 * `useIsMobileViewport()`. Whether they appear is the header's resolution from
 * the presented surface, not this binder's concern; registering while retained
 * is what lets a focus switch onto this tab resolve its trigger in the same
 * commit. The registry stores a `ReactNode` element: this is safe
 * because the element is a self-contained component keyed only on the stable
 * tab id - it re-reads volatile state from its own hooks each header render,
 * so nothing goes stale. A render-fn entry would be isomorphic (a fn returning
 * the same element) but a larger store change; a baked-in control that closed
 * over epic-session handlers WOULD go stale, which is exactly what this shape
 * avoids.
 */
export function MobileEpicHeaderActionsBinder(props: {
  readonly epicId: string;
  readonly tabId: string;
}) {
  const { epicId, tabId } = props;
  const assistantTask = useIsAssistantTask(epicId);
  const isMobile = useIsMobileViewport();
  const registerRightActions = useMobileHeaderStore(
    (s) => s.registerRightActions,
  );
  const unregisterRightActions = useMobileHeaderStore(
    (s) => s.unregisterRightActions,
  );

  useEffect(() => {
    if (!isMobile) return;
    const key = epicTabRightActionsKey(tabId);
    registerRightActions(
      key,
      assistantTask ? (
        <AssistantMenuSlot />
      ) : (
        <EpicMobileSwitcherTrigger tabId={tabId} />
      ),
    );
    return () => unregisterRightActions(key);
  }, [
    assistantTask,
    isMobile,
    registerRightActions,
    tabId,
    unregisterRightActions,
  ]);

  return null;
}
