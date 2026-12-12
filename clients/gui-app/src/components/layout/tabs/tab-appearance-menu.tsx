import { unansweredLoss } from "@/lib/epics/open-task-pin-reading";
import {
  taskLossFor,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import {
  useOrganization,
  type OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import { useQueryClient } from "@tanstack/react-query";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  findCachedTaskContext,
  subscribeToTaskContextsCaches,
} from "@/lib/cloud-epic-tasks-query/cache";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { TaskOrganizationMenu } from "@/components/organization/task-organization-menu";
import { useEpicGetTaskContexts } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { isEditableRole } from "@/lib/epic-permissions";
import { grantedRole } from "@traycer/protocol/common/permission-role";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import type { CSSProperties } from "react";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useSyncExternalStore,
} from "react";
import { Check, Pipette } from "lucide-react";
import { ContextMenuItem } from "@/components/ui/context-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useGroupEditorStore } from "@/stores/tabs/group-editor-store";
import { TAB_COLORS } from "@/stores/tabs/tab-groups";
import type { HeaderTab } from "@/stores/tabs/types";
import { cn } from "@/lib/utils";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";

export function TabColorPicker(props: {
  readonly menu: boolean;
  readonly color: string | null;
  readonly onChange: (color: string) => void;
  readonly onDefault?: () => void;
  /**
   * When set, the native picker reports each color it passes over here and
   * `onChange` once, when it commits. Without it every color goes to
   * `onChange`.
   */
  readonly onCustomPreview?: (color: string) => void;
}) {
  const customColorId = useId();
  const customInputRef = useRef<HTMLInputElement>(null);
  const { onChange, onCustomPreview } = props;
  const commitsOnce = onCustomPreview !== undefined;
  // React's `onChange` is the DOM `input` event, which a color control fires
  // for every color passed over. Its commit is the DOM `change` event, which
  // React does not expose.
  useEffect(() => {
    const input = customInputRef.current;
    if (!commitsOnce || input === null) return;
    const commit = (): void => onChange(input.value);
    input.addEventListener("change", commit);
    return () => input.removeEventListener("change", commit);
  }, [commitsOnce, onChange]);
  const selectedColor = props.color?.toLowerCase() ?? null;
  const customColor =
    selectedColor !== null &&
    !TAB_COLORS.some(({ value }) => value === selectedColor);
  const customInput = (
    <input
      id={customColorId}
      ref={customInputRef}
      type="color"
      aria-label="Custom tab color"
      value={props.color ?? TAB_COLORS[1].value}
      onChange={(event) =>
        (onCustomPreview ?? onChange)(event.currentTarget.value)
      }
      className="absolute inset-0 size-full min-w-0 cursor-pointer appearance-none rounded-full border-0 p-0 opacity-0"
    />
  );
  return (
    <div role="group" aria-label="Color" className="flex flex-wrap gap-1 p-1">
      {props.onDefault ? (
        <button
          type="button"
          aria-label="Default"
          aria-pressed={selectedColor === null}
          onClick={props.onDefault}
          className={cn(
            "flex size-6 items-center justify-center rounded-full border border-input bg-popover text-foreground ring-offset-2 ring-offset-popover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            selectedColor === null && "ring-2 ring-ring",
          )}
        >
          {selectedColor === null ? (
            <Check className="size-3.5" aria-hidden />
          ) : (
            <span
              className="size-3 rounded-full border border-current"
              aria-hidden
            />
          )}
        </button>
      ) : null}
      {TAB_COLORS.map(({ name, value }) => {
        const button = (
          <button
            key={value}
            type="button"
            aria-label={name}
            role={props.menu ? "menuitemradio" : undefined}
            aria-checked={props.menu ? selectedColor === value : undefined}
            aria-pressed={props.menu ? undefined : selectedColor === value}
            onClick={() => props.onChange(value)}
            className={cn(
              "flex size-6 items-center justify-center rounded-full bg-[var(--swatch)] text-black ring-offset-2 ring-offset-popover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
              selectedColor === value && "ring-2",
            )}
            style={{ "--swatch": value } as CSSProperties}
          >
            {selectedColor === value ? (
              <Check className="size-3.5" aria-hidden />
            ) : null}
          </button>
        );
        return props.menu ? (
          <ContextMenuItem
            key={value}
            asChild
            onSelect={(event) => event.preventDefault()}
          >
            {button}
          </ContextMenuItem>
        ) : (
          button
        );
      })}
      <TooltipWrapper
        label="Custom color"
        side="top"
        sideOffset={6}
        align="center"
      >
        <label
          htmlFor={customColorId}
          className={cn(
            "relative flex size-6 shrink-0 items-center justify-center rounded-full focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-popover has-disabled:cursor-not-allowed has-disabled:opacity-50",
            customColor
              ? "bg-[var(--swatch)]"
              : "bg-[conic-gradient(#e5484d,#f5b000,#46a758,#0090ff,#7c6cf0,#e5484d)]",
          )}
          style={
            customColor
              ? ({ "--swatch": selectedColor } as CSSProperties)
              : undefined
          }
        >
          <Pipette className="size-3 text-white drop-shadow-sm" aria-hidden />
          {props.menu ? (
            <ContextMenuItem
              asChild
              className="absolute inset-0 size-full p-0"
              onSelect={(event) => event.preventDefault()}
            >
              {customInput}
            </ContextMenuItem>
          ) : (
            customInput
          )}
        </label>
      </TooltipWrapper>
    </div>
  );
}

export function TabAppearanceMenu(props: { readonly tab: HeaderTab }) {
  if (props.tab.kind !== "epic") return null;
  return <EpicOrganizationMenu tab={props.tab} />;
}
/**
 * Every task tab's organization menu, whatever its task's cloud lookup says.
 *
 * The lookup used to choose between two menus, and a task whose context had
 * not landed - or had landed as local-homed - got a separate menu over a
 * separate, machine-local set of groups. There is one set of groups now, the
 * account's, so the lookup decides nothing but whether the Labels window may
 * be edited; a task created moments ago is offered the same groups as any
 * other, and the host holds the assignment until the task reaches the cloud.
 */
function EpicOrganizationMenu(props: {
  readonly tab: Extract<HeaderTab, { kind: "epic" }>;
}) {
  const epicId = props.tab.epicId;
  const organization = useOrganization();
  const context = useTabTaskContext(epicId, organization);
  const task = context.task;
  if (organization === null) return null;
  // A lookup that FAILED is worth a retry; one that has not answered yet, or
  // answered local-homed, is not an error and must not displace the menu.
  if (task === undefined && context.error !== null && !context.localHomed)
    return (
      <OrganizationContextRetryMenu
        organization={organization}
        taskId={epicId}
        isFetching={context.isFetching}
      />
    );
  return (
    <TaskOrganizationMenu
      taskId={epicId}
      poolLabelFallback
      title={props.tab.name}
      canEdit={
        // A task still on this machine was created by this account here, so
        // it is this account's to label. Anything the cloud knows about is
        // the cloud's call.
        context.localHomed ||
        task?.epic?.light?.createdBy === organization.userId ||
        isEditableRole(grantedRole(task?.epic?.permission?.role ?? null))
      }
      onEditGroup={(anchorId) =>
        useGroupEditorStore.getState().request(anchorId)
      }
    />
  );
}

/**
 * The tab's task context, which decides whether the Labels window is
 * editable.
 *
 * The tab strip already resolved every open tab's context when it mounted.
 * Standing in with that answer until this tab's own lookup first answers puts
 * the organization items in the menu the moment it opens, instead of after a
 * round trip to the cloud. From then on only the own answer is read, even
 * while it refreshes, so a task deleted since the strip's batch stays without
 * its items.
 */
function useTabTaskContext(
  epicId: string,
  organization: OrganizationContextValue | null,
) {
  const userId = organization?.userId ?? null;
  const queryClient = useQueryClient();
  const contexts = useEpicGetTaskContexts([epicId], userId, {
    enabled: organization?.supported ?? false,
  });
  // Only the host this tab's own lookup asks, as the retry item below keys it:
  // another host's batch can disagree about whether the task is local-homed.
  const hostId = useRequesterHostId(organization?.client ?? null);
  const withdrawn = useOwnAnswerWithdrawn(userId, hostId, epicId);
  // The strip's batch is another cache entry that can land at any time while
  // the own lookup is pending, so the stand-in is read through the change
  // channel of the batches it scans, one stable value per store.
  const readStandIn = () =>
    userId === null || hostId === null || !contexts.isPending
      ? null
      : findCachedTaskContext(queryClient, { hostId, userId }, epicId);
  const subscribeToBatches = useCallback(
    (onStoreChange: () => void) => {
      if (userId === null || hostId === null || !contexts.isPending)
        return () => undefined;
      return subscribeToTaskContextsCaches(
        queryClient,
        { hostId, userId },
        epicId,
        onStoreChange,
      );
    },
    [queryClient, hostId, userId, epicId, contexts.isPending],
  );
  const standInTask = useSyncExternalStore(
    subscribeToBatches,
    () => readStandIn()?.task,
  );
  const standInLocalHomed = useSyncExternalStore(
    subscribeToBatches,
    () => readStandIn()?.localHomed === true,
  );
  const answered = contexts.tasksById.get(epicId);
  const ownAnswerAllowed =
    !withdrawn &&
    (answered === undefined || answered.epic?.light?.id === epicId);
  return {
    task: ownAnswerAllowed ? (answered ?? standInTask) : standInTask,
    localHomed:
      (ownAnswerAllowed && contexts.localHomedTaskIds.has(epicId)) ||
      (answered === undefined && standInLocalHomed),
    error: contexts.error,
    isFetching: contexts.isFetching,
  };
}

/** A chip can revoke editing after the menu settles. A regrant can have
 * identical fields, so observe the dispatch evidence on the cached response
 * while a loss is outstanding, independently of the projected task. */
function useOwnAnswerWithdrawn(
  userId: string | null,
  hostId: string | null,
  epicId: string,
): boolean {
  const queryClient = useQueryClient();
  const loss = useTaskLossRegister((state) =>
    taskLossFor(state, userId, hostId, epicId),
  );
  const subscribe = useCallback(
    (notify: () => void) => {
      if (loss === null || loss.loss === "gone" || userId === null)
        return () => undefined;
      return subscribeToTaskContextsCaches(
        queryClient,
        { userId, hostId },
        epicId,
        notify,
      );
    },
    [loss, userId, hostId, epicId, queryClient],
  );
  return useSyncExternalStore(subscribe, () => {
    if (loss === null || userId === null) return false;
    const answer = queryClient.getQueryData(
      hostQueryKeys.epicTaskContexts(hostId, userId, [epicId]),
    );
    return unansweredLoss(answer, loss) !== null;
  });
}

function OrganizationContextRetryMenu(props: {
  readonly organization: OrganizationContextValue;
  readonly taskId: string;
  readonly isFetching: boolean;
}) {
  const queryClient = useQueryClient();
  const { client, userId } = props.organization;
  const hostId = useRequesterHostId(client);
  return (
    <ContextMenuItem
      disabled={props.isFetching}
      onSelect={() => {
        const auth = useAuthStore.getState();
        if (
          userId === null ||
          hostId === null ||
          client.getActiveHostId() !== hostId ||
          client.getRequestContextUserId() !== userId ||
          auth.contextMetadata?.userId !== userId ||
          !authorizesCloudCapability(auth.status)
        )
          return;
        void queryClient.refetchQueries({
          queryKey: hostQueryKeys.epicTaskContexts(hostId, userId, [
            props.taskId,
          ]),
          exact: true,
          type: "active",
        });
      }}
    >
      {props.isFetching ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant="dots"
        />
      ) : null}
      Couldn't load task organization. Retry
    </ContextMenuItem>
  );
}
