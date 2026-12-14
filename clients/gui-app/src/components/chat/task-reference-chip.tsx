import { referenceIdAsWritten } from "@/components/chat/reference-id-as-written";
import { ListTodo } from "lucide-react";
import {
  useCallback,
  useContext,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from "react";
import { QueryClientContext, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { LocatedAgentReferenceChip } from "@/components/chat/located-agent-reference-chip";
import {
  classifyTaskReferenceToken,
  findHeldTaskIdForPrefix,
} from "@/components/chat/task-reference-resolution";
import { useTaskReference } from "@/components/chat/use-task-reference";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { subscribeToCachedTaskIds } from "@/lib/cloud-epic-tasks-query/cache";
import { openEpicFromList } from "@/lib/commands/actions/open-epic-from-list";
import { openEpicInBackground } from "@/lib/commands/actions/open-epic-in-background";
import { onMiddleClick } from "@/lib/dom/on-middle-click";
import { useOptionalHostClient, type HostRpcRegistry } from "@/lib/host";
import { useTaskRecordRequester } from "@/hooks/epic/use-task-record-requester";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * An id-shaped token that named no agent of the open task: a chip with the
 * task's title when it is a task the person can open, else the agent it is
 * the public id of in any task the person can read
 * ({@link LocatedAgentReferenceChip}), else the id as written. A complete id
 * names its task; a shorter token names the one task the window holds whose
 * id it begins, and is drawn as written when it begins none or several, with
 * no read of its own (only a complete id is ever looked up). A code span is
 * never a task's chip, so a complete id in one is looked up as an agent's
 * only. Until the title is known the token is drawn as written, and markdown
 * that renders with no host or query client behind it (the layout editor's
 * sample transcript) keeps it.
 */
export function TaskReferenceChip(props: {
  readonly referenceId: string;
  readonly display: "text" | "code";
}): ReactNode {
  const { referenceId, display } = props;
  const tokenKind = classifyTaskReferenceToken(referenceId, display);
  if (tokenKind === "code-prefix") {
    return referenceIdAsWritten(referenceId, "code");
  }
  return (
    <TaskTitleSourcesGate
      referenceId={referenceId}
      display={display}
      tokenKind={tokenKind}
    />
  );
}

function TaskTitleSourcesGate(props: {
  readonly referenceId: string;
  readonly display: "text" | "code";
  readonly tokenKind: "code-complete" | "prose-complete" | "prose-prefix";
}): ReactNode {
  const queryClient = useContext(QueryClientContext);
  const hostClient = useOptionalHostClient();
  // An agent reference is a task record: on Traycer cloud the window's client
  // names no host, and the cloud resolves it.
  const agentClient = useTaskRecordRequester(hostClient);
  const asWritten = referenceIdAsWritten(props.referenceId, props.display);
  if (
    queryClient === undefined ||
    hostClient === null ||
    agentClient === null
  ) {
    return asWritten;
  }
  switch (props.tokenKind) {
    case "code-complete":
      return (
        <LocatedAgentReferenceChip
          publicId={props.referenceId}
          hostClient={agentClient}
          fallback={asWritten}
        />
      );
    case "prose-complete":
      return (
        <ResolvedTaskReferenceChip
          taskId={props.referenceId}
          referenceId={props.referenceId}
          hostClient={hostClient}
          notATask={
            <LocatedAgentReferenceChip
              publicId={props.referenceId}
              hostClient={agentClient}
              fallback={asWritten}
            />
          }
        />
      );
    case "prose-prefix":
      return (
        <PrefixTaskReferenceChip
          referenceId={props.referenceId}
          hostClient={hostClient}
        />
      );
  }
}

function PrefixTaskReferenceChip(props: {
  readonly referenceId: string;
  readonly hostClient: HostClient<HostRpcRegistry>;
}): ReactNode {
  const taskId = useHeldTaskIdForPrefix(props.referenceId);
  const asWritten = referenceIdAsWritten(props.referenceId, "text");
  if (taskId === null) return asWritten;
  return (
    <ResolvedTaskReferenceChip
      taskId={taskId}
      referenceId={props.referenceId}
      hostClient={props.hostClient}
      notATask={asWritten}
    />
  );
}

/**
 * The one task the window holds whose id `prefix` begins: a mounted task, a
 * row of the cached task lists, or a task a cached title lookup found. `null`
 * when it begins none of them, or more than one.
 */
function useHeldTaskIdForPrefix(prefix: string): string | null {
  const queryClient = useQueryClient();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const unsubscribeRegistry =
        getOpenEpicRegistry().subscribe(onStoreChange);
      if (userId === null) return unsubscribeRegistry;
      const unsubscribeCaches = subscribeToCachedTaskIds(
        queryClient,
        userId,
        onStoreChange,
      );
      return () => {
        unsubscribeRegistry();
        unsubscribeCaches();
      };
    },
    [queryClient, userId],
  );
  return useSyncExternalStore(subscribe, () =>
    findHeldTaskIdForPrefix(queryClient, userId, prefix),
  );
}

function ResolvedTaskReferenceChip(props: {
  readonly taskId: string;
  /** The token as written, drawn until (and unless) the title is known. */
  readonly referenceId: string;
  /** The app-wide host: a task is the account's, not one machine's. */
  readonly hostClient: HostClient<HostRpcRegistry>;
  /** Drawn once an answer settles that the id names no task the person can open. */
  readonly notATask: ReactNode;
}): ReactNode {
  const reference = useTaskReference(props.taskId, props.hostClient);
  if (reference.kind === "not-a-task") return props.notATask;
  if (reference.kind === "unsettled" || reference.title === null) {
    return referenceIdAsWritten(props.referenceId, "text");
  }
  const title = reference.title;
  return (
    <TooltipWrapper
      label={`${title}\n${props.taskId}`}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <TaskReferenceButton taskId={props.taskId} title={title} />
    </TooltipWrapper>
  );
}

function TaskReferenceButton(props: {
  readonly taskId: string;
  readonly title: string;
}): ReactNode {
  const { taskId, title } = props;
  const navigate = useNavigate();
  const router = useRouter();
  const openTask = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      // Cmd/Ctrl-click and the middle button open the task in a background
      // tab, as a task row in History or Home does.
      if (event.metaKey || event.ctrlKey || event.button === 1) {
        openEpicInBackground(taskId, title, "message_task_chip");
        return;
      }
      openEpicFromList(navigate, taskId, router.state.location.pathname, {
        title,
        source: "message_task_chip",
      });
    },
    [navigate, router, taskId, title],
  );
  return (
    <button
      type="button"
      onClick={openTask}
      onAuxClick={onMiddleClick(openTask)}
      className={cn(
        "mx-0.25 inline-flex max-w-[min(26rem,80vw)] items-center gap-1 rounded-md border border-primary/25 bg-primary/10 px-1.5 py-0.5 align-baseline",
        "text-ui-sm font-medium text-primary transition-colors hover:bg-primary/15 hover:text-primary focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
      )}
      data-task-reference={taskId}
      // Excluded from quote selection, as the agent chip is: a drag across it
      // must not append its title as quoted text.
      data-quote-exclude=""
    >
      <ListTodo className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{title}</span>
    </button>
  );
}
