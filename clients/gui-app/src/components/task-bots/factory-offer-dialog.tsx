import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { Factory } from "lucide-react";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { factoryAppearance } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { useEpicSetTaskKind } from "@/hooks/epic/use-epic-set-task-kind-mutation";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { FactoryBadge } from "./factory-badge";
import {
  useListedTask,
  useNextFactoryBadgeColor,
  type ListedTask,
} from "./listed-task";
import {
  closeFactoryOffer,
  factoryOfferApplies,
  openFactoryOffer,
  useFactoryOfferStore,
  useListedTaskFactoryBadgeColor,
} from "./new-conversation-actions";

/**
 * The factory offer for the task this surface shows. Mounted once per task
 * surface; it draws in the tab the offer was made for.
 */
export function FactoryOfferDialogMount(props: {
  readonly epicId: string;
}): ReactNode {
  const target = useFactoryOfferStore((state) => state.target);
  const viewTabId = useEpicViewTabId();
  if (
    target === null ||
    target.taskId !== props.epicId ||
    target.tabId !== viewTabId
  ) {
    return null;
  }
  return <FactoryOfferDialog taskId={target.taskId} />;
}

/**
 * The task panel's "Make this task a factory", for the task whose session it
 * is in; nothing where the task cannot become one or its computer cannot make
 * it one.
 */
export function FactoryMenuItem(): ReactNode {
  const handle = useOpenEpicHandle();
  if (!useFactoryOfferShown()) return null;
  return (
    <DropdownMenuItem
      onSelect={() => {
        openFactoryOffer(handle.epicId);
      }}
    >
      <Factory />
      Make this task a factory
    </DropdownMenuItem>
  );
}

/**
 * Whether the open task offers "Make this task a factory": it is listed, can
 * become one, and its host can make it one.
 */
export function useFactoryOfferShown(): boolean {
  const handle = useOpenEpicHandle();
  const { row } = useListedTask(handle.epicId);
  const hostCanMake = useHostSupportsMethod(handle.hostId, "epic.setTaskKind");
  return row !== null && hostCanMake && factoryOfferApplies(row);
}

/**
 * What a factory is, offered for one open task. Confirming makes the task a
 * factory in place: it keeps its title and its bots, moves under Factories
 * and stays open. It confirms only once the task's own read names it a task
 * that can become one, says so when that read answered nothing, and closes
 * once the task is refused.
 */
function FactoryOfferDialog(props: { readonly taskId: string }): ReactNode {
  const listed = useListedTask(props.taskId);
  const environmentBadgeColor = useListedTaskFactoryBadgeColor(props.taskId);
  const loadedBadgeColor = useNextFactoryBadgeColor();
  const badgeColor = environmentBadgeColor ?? loadedBadgeColor;
  const session = useTaskSession(props.taskId);
  const taskHostId =
    session === null ? null : getEpicSessionHandleHostId(session);
  const hostCanMake = useHostSupportsMethod(taskHostId, "epic.setTaskKind");
  const setTaskKind = useEpicSetTaskKind();
  const blocker = offerBlocker(listed, session !== null, hostCanMake);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) closeFactoryOffer();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <FactoryBadge color={badgeColor} className="size-8" />
            <div className="flex min-w-0 flex-col gap-1">
              <DialogTitle>Make this task a factory?</DialogTitle>
              <DialogDescription>
                It keeps its title, its bots and who can open it.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <ul className="flex flex-col gap-3 text-ui-sm">
          <li className="flex min-w-0 items-start gap-3">
            <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
              <Factory className="size-4" />
            </span>
            <div className="flex min-w-0 flex-col">
              <span className="text-foreground">It moves under Factories</span>
              <small className="text-ui-xs text-muted-foreground">
                With this colour.
              </small>
            </div>
          </li>
        </ul>
        {blocker === null ? null : (
          <p className="text-ui-xs text-muted-foreground">{blocker}</p>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={closeFactoryOffer}>
            Not now
          </Button>
          <Button
            type="button"
            disabled={blocker !== null || setTaskKind.isPending}
            onClick={() => {
              if (taskHostId === null) return;
              setTaskKind.mutate(
                {
                  hostId: taskHostId,
                  epicId: props.taskId,
                  kind: "factory",
                  appearance: factoryAppearance(badgeColor),
                },
                {
                  onSuccess: closeFactoryOffer,
                  onError: (error) => {
                    if (error.code === "FORBIDDEN") closeFactoryOffer();
                  },
                },
              );
            }}
          >
            Make it a factory
            {setTaskKind.isPending ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Why the task cannot be made a factory from here, or `null`. */
function offerBlocker(
  listed: ListedTask,
  open: boolean,
  hostCanMake: boolean,
): string | null {
  const { row } = listed;
  if (!open || listed.reading) return "Opening this task…";
  if (row === null || row.kind === null) return "This task couldn't be read.";
  if (row.kind === "factory") return "This task is already a factory.";
  if (!factoryOfferApplies(row)) return "This task can't become a factory.";
  if (!hostCanMake) return "This task's computer can't make factories yet.";
  return null;
}

/** The task's open session, or `null` until it is open here. */
function useTaskSession(taskId: string): OpenEpicStoreHandle | null {
  const subscribe = useCallback(
    (listener: () => void) => getOpenEpicRegistry().subscribe(listener),
    [],
  );
  return useSyncExternalStore(subscribe, () =>
    getOpenEpicRegistry().peek(taskId),
  );
}
