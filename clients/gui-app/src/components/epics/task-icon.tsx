import { useCallback, useContext, useSyncExternalStore } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { TracyGlyph } from "@/components/bots/tracy-glyph";
import {
  findCachedTaskKind,
  subscribeToCachedTaskIds,
} from "@/lib/cloud-epic-tasks-query/cache";
import { TASK_KIND_ICON } from "@/lib/epics/listed-task-kind";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * What the sidebar draws for a task's kind, from the answers the window holds.
 * While none names it, a plain task's icon or nothing, as `unknown` says.
 */
export function TaskIcon(props: {
  readonly taskId: string;
  readonly unknown: "task" | null;
  readonly className: string;
}) {
  // A sample transcript has no query client behind it.
  const queryClient = useContext(QueryClientContext);
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      queryClient === undefined || userId === null
        ? () => undefined
        : subscribeToCachedTaskIds(queryClient, userId, onStoreChange),
    [queryClient, userId],
  );
  const known = useSyncExternalStore(subscribe, () =>
    queryClient === undefined || userId === null
      ? null
      : findCachedTaskKind(queryClient, userId, props.taskId),
  );
  const kind = known ?? props.unknown;
  if (kind === null) return null;
  if (kind === "assistant") {
    // The mark's pixels are whole only at its own size.
    return <TracyGlyph size="xs" className={cn(props.className, "size-4")} />;
  }
  const Icon = TASK_KIND_ICON[kind];
  return <Icon className={props.className} aria-hidden />;
}
