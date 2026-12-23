import type { ComponentProps } from "react";
import { ChevronDown } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ASSIGNABLE_COLLABORATOR_ROLES,
  ASSIGNABLE_COLLABORATOR_ROLE_SCHEMA,
  EPIC_COLLABORATOR_ROLE_LABELS,
  type AssignableCollaboratorRole,
  type PermissionRole,
} from "@/lib/epic-collaborator-roles";
import { cn } from "@/lib/utils";

import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
export const ROLE_PILL_CLASS =
  "rounded-md bg-foreground/8 px-2.5 py-1 text-ui-xs text-muted-foreground";

export interface RoleDropdownProps {
  readonly value: PermissionRole;
  readonly onChange: (newRole: AssignableCollaboratorRole) => void;
  readonly disabled: boolean;
  readonly isPending: boolean;
  /**
   * The Button this control IS, chosen rather than painted. Both call sites
   * used to pass a whole button treatment through `className` - a filled quiet
   * pill in the collaborator row, a field-height outlined control in the invite
   * form - which the restyle rule could not see until `className` moved to this
   * component's parameter list.
   */
  readonly variant?: ComponentProps<typeof Button>["variant"];
  readonly size?: ComponentProps<typeof Button>["size"];
  readonly className: string;
  readonly "aria-label": string;
  readonly "data-testid": string;
}

export function RoleDropdown({ className, ...props }: RoleDropdownProps) {
  const {
    value,
    onChange,
    disabled,
    isPending,
    variant = "ghost",
    size = "sm",
    "aria-label": ariaLabel,
    "data-testid": testId,
  } = props;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant={variant}
          size={size}
          disabled={disabled}
          className={cn("justify-between", className)}
          aria-label={ariaLabel}
          data-testid={testId}
        >
          <span className="truncate">
            {EPIC_COLLABORATOR_ROLE_LABELS[value]}
          </span>
          {isPending ? (
            <AgentSpinningDots
              className={undefined}
              testId={`${testId}-spinner`}
              variant={undefined}
              tone="muted"
            />
          ) : (
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            const role = ASSIGNABLE_COLLABORATOR_ROLE_SCHEMA.safeParse(next);
            if (role.success) {
              onChange(role.data);
            }
          }}
        >
          {value === "owner" ? (
            <DropdownMenuRadioItem value="owner">
              {EPIC_COLLABORATOR_ROLE_LABELS.owner}
            </DropdownMenuRadioItem>
          ) : null}
          {ASSIGNABLE_COLLABORATOR_ROLES.map((role) => (
            <DropdownMenuRadioItem key={role} value={role}>
              {EPIC_COLLABORATOR_ROLE_LABELS[role]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function RoleBadge(props: {
  readonly value: PermissionRole;
  readonly testId: string;
  readonly ariaLabel: string | undefined;
  /** Hover label; `tooltip` rather than `title` so the call site cannot be
   *  mistaken for the native attribute. */
  readonly tooltip: string | undefined;
}) {
  return (
    <TooltipWrapper
      label={props.tooltip}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span
        className={ROLE_PILL_CLASS}
        aria-label={props.ariaLabel}
        data-testid={props.testId}
      >
        {EPIC_COLLABORATOR_ROLE_LABELS[props.value]}
      </span>
    </TooltipWrapper>
  );
}
