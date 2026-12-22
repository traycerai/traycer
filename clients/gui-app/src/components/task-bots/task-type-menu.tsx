import type { ReactNode } from "react";
import { Layers } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { FactoryBadge } from "./factory-badge";
import { useTaskKindControl } from "./use-task-kind-control";

/**
 * Dedicated `Type` menu entry (`Task` / `Factory`). Renders as a submenu on
 * desktop and as a flat radio section on mobile viewports so touch users do
 * not need hover submenus.
 */
export function TaskTypeMenu(props: {
  readonly taskId: string;
  readonly canEdit: boolean;
  readonly dropdown: boolean;
}): ReactNode {
  const control = useTaskKindControl(props.taskId, props.canEdit);
  const isMobile = useIsMobileViewport();
  const RadioGroup = props.dropdown
    ? DropdownMenuRadioGroup
    : ContextMenuRadioGroup;
  const RadioItem = props.dropdown
    ? DropdownMenuRadioItem
    : ContextMenuRadioItem;

  const radioItems = (
    <RadioGroup
      value={control.kind ?? ""}
      onValueChange={(value) => {
        if (value === "task" || value === "factory") {
          control.selectKind(value);
        }
      }}
    >
      <RadioItem
        value="task"
        disabled={control.disabled}
        data-testid={`task-type-option-task-${props.taskId}`}
      >
        <Layers
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-hidden
        />
        <span>Task</span>
      </RadioItem>
      <RadioItem
        value="factory"
        disabled={control.disabled}
        data-testid={`task-type-option-factory-${props.taskId}`}
      >
        <FactoryBadge color={control.badgeColor} className={undefined} />
        <span>Factory</span>
        <span className="ms-auto shrink-0 ps-3 text-ui-xs whitespace-nowrap text-muted-foreground">
          System
        </span>
      </RadioItem>
      {control.blocker === null ? null : (
        <p
          role="status"
          data-testid={`task-type-blocker-${props.taskId}`}
          className="px-2 py-1 text-ui-xs text-muted-foreground"
        >
          {control.blocker}
        </p>
      )}
    </RadioGroup>
  );

  if (isMobile) {
    const Label = props.dropdown ? DropdownMenuLabel : ContextMenuLabel;
    return (
      <>
        <Label>
          <span className="inline-flex items-center gap-1.5">
            <span>Type</span>
            {control.busy ? (
              <AgentSpinningDots
                className={undefined}
                testId={`task-type-spinner-${props.taskId}`}
                variant={undefined}
              />
            ) : null}
          </span>
        </Label>
        {radioItems}
      </>
    );
  }

  const Sub = props.dropdown ? DropdownMenuSub : ContextMenuSub;
  const SubTrigger = props.dropdown
    ? DropdownMenuSubTrigger
    : ContextMenuSubTrigger;
  const SubContent = props.dropdown
    ? DropdownMenuSubContent
    : ContextMenuSubContent;
  let currentLabel: string | null = null;
  if (control.kind === "factory") currentLabel = "Factory";
  else if (control.kind === "task") currentLabel = "Task";
  let trailingContent: ReactNode = null;
  if (control.busy) {
    trailingContent = (
      <AgentSpinningDots
        className="ms-auto"
        testId={`task-type-spinner-${props.taskId}`}
        variant={undefined}
      />
    );
  } else if (currentLabel !== null) {
    trailingContent = (
      <span className="ms-auto ps-3 text-ui-xs text-muted-foreground">
        {currentLabel}
      </span>
    );
  }

  return (
    <Sub>
      <SubTrigger data-testid={`task-type-trigger-${props.taskId}`}>
        {control.kind === "factory" ? (
          <FactoryBadge color={control.badgeColor} className={undefined} />
        ) : (
          <Layers className="size-4 shrink-0" aria-hidden />
        )}
        <span>Type</span>
        {trailingContent}
      </SubTrigger>
      <SubContent className="min-w-44">{radioItems}</SubContent>
    </Sub>
  );
}
