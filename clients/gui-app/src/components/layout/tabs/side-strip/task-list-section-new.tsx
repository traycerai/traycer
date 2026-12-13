import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import {
  startNewFactory,
  startNewTask,
} from "@/components/task-bots/new-conversation-actions";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { useTaskListLoneSectionStore } from "./task-list-lone-section";
import type { TaskListSection } from "./task-list-grouping";
import { useTaskListInDrawer } from "./task-list-in-drawer";
import { useComputerOwnedByViewer } from "./use-computer-owned-by-viewer";

/** The section a "+" starts something in. */
export type TaskListNewTarget = Pick<
  TaskListSection,
  "key" | "heading" | "bucket" | "hostId"
>;

/**
 * A section's "+": New task and New factory in its environment. A computer's
 * group starts only a task, as a factory is never kept on one computer, and
 * only while its computer is known to be the person's own. "Shared with me"
 * is no place to start anything.
 */
export function TaskListSectionNew(props: {
  readonly section: TaskListNewTarget;
  readonly buttonClassName: string;
}): ReactNode {
  const { section } = props;
  const inDrawer = useTaskListInDrawer();
  const computerIsOwn = useComputerOwnedByViewer(
    section.bucket === "local" ? section.hostId : null,
  );
  if (section.bucket === "shared") return null;
  // A task kept only on a computer is the person's only on a computer known
  // to be theirs: a team's computer makes its tasks the team's.
  if (section.bucket === "local" && !computerIsOwn) return null;
  // In the phone's drawer the draft it opens is the next thing to see, also
  // when it is the draft already shown, which no change of surface closes
  // the drawer for.
  const leaveDrawer = (): void => {
    if (inDrawer) useMobileNavStore.getState().setOpen(false);
  };
  const startTask = (): void => {
    startNewTask({ replace: false, environmentId: section.key });
    leaveDrawer();
  };
  const button = (label: string, onClick: (() => void) | undefined) => (
    <button
      type="button"
      className={cn(SECTION_HEADER_ICON_BUTTON_CLASS, props.buttonClassName)}
      aria-label={label}
      data-section-new={section.key}
      onClick={onClick}
    >
      <Plus className="size-3.5" aria-hidden />
    </button>
  );
  if (section.bucket === "local") {
    const label = `New task in ${section.heading}`;
    return (
      <TooltipWrapper
        label={label}
        side="bottom"
        sideOffset={undefined}
        align={undefined}
      >
        {button(label, startTask)}
      </TooltipWrapper>
    );
  }
  const label = `New in ${section.heading}`;
  return (
    <DropdownMenu>
      <TooltipWrapper
        label={label}
        side="bottom"
        sideOffset={undefined}
        align={undefined}
      >
        <DropdownMenuTrigger asChild>
          {button(label, undefined)}
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent align="end" className="w-max min-w-40">
        <DropdownMenuItem onSelect={startTask}>New task</DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            startNewFactory(section.key);
            leaveDrawer();
          }}
        >
          New factory
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A section header's "+". */
const SECTION_HEADER_ICON_BUTTON_CLASS =
  "flex shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50";

/**
 * The "+" of the task list's only section, which has no heading to carry it,
 * for the environment switcher's row: directly after the switcher, or at the
 * row's end where the switcher is alone on it (`data-switcher-alone` on the
 * row). Its slot is always there, empty and not drawn while the list draws no
 * section or several, so the row's measured children stay the same.
 */
export function TaskListLoneSectionNew(props: {
  readonly buttonClassName: string;
}): ReactNode {
  const section = useTaskListLoneSectionStore((state) => state.section);
  return (
    <span
      data-testid="task-list-switcher-row-new"
      className="flex shrink-0 empty:hidden in-data-[switcher-alone]:ms-auto"
    >
      {section === null ? null : (
        // Keyed by the section, so a menu opened for one environment closes
        // rather than acting on another that takes the list's only place.
        <TaskListSectionNew
          key={section.key}
          section={section}
          buttonClassName={props.buttonClassName}
        />
      )}
    </span>
  );
}
