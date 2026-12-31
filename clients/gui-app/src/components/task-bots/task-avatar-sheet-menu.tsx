import type { ReactNode } from "react";
import { LayoutGrid } from "lucide-react";
import {
  spriteSheetGridOf,
  type EnvironmentSpriteSheet,
} from "@traycer/protocol/host/environment/sprite-sheets";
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
import { useSpriteSheetsListQuery } from "@/hooks/environment/use-sprite-sheet-queries";
import {
  SPRITE_SHEETS_SET_DEFAULT_METHOD,
  useSpriteSheetSetDefault,
} from "@/hooks/environment/use-sprite-sheet-set-default-mutation";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useTaskSpriteSheetSource } from "./use-task-sprite-sheet-source";

const MENU_LABEL = "Avatar sheet for new bots";
/** The radio value of "Same as other tasks", which no sheet's file name can be. */
const ENVIRONMENT_DEFAULT = "";

function sheetTitle(fileName: string): string {
  return spriteSheetGridOf(fileName)?.title ?? fileName;
}

/**
 * A task's "Avatar sheet for new bots" entry: the sheet its new bots take
 * their avatars from, or the environment's own. Absent while the task's
 * computer offers no sheets or cannot save the choice. A submenu on desktop
 * and a flat radio section on mobile viewports, as `TaskTypeMenu` is.
 */
export function TaskAvatarSheetMenu(props: {
  readonly taskId: string;
  readonly canEdit: boolean;
  readonly dropdown: boolean;
}): ReactNode {
  const { taskId } = props;
  const source = useTaskSpriteSheetSource(taskId);
  const canSave = useHostSupportsMethod(source.hostId, {
    method: SPRITE_SHEETS_SET_DEFAULT_METHOD,
    environmentId: source.environmentId,
  });
  const list = useSpriteSheetsListQuery(
    source.client,
    source.environmentId,
    canSave && source.supported,
    false,
  );
  const setDefault = useSpriteSheetSetDefault(source.client);
  const moving = useTaskMoveFreeze(taskId) !== null;
  const { environmentId } = source;
  if (
    !canSave ||
    environmentId === null ||
    list.data?.outcome !== "listed" ||
    list.data.sheets.length === 0
  ) {
    return null;
  }
  const { sheets, defaults } = list.data;
  const listed = (fileName: string | null): string | null =>
    sheets.some((sheet) => sheet.fileName === fileName) ? fileName : null;
  const environmentDefault = listed(defaults.environment);
  const busy = setDefault.isPending;
  const stored = defaults.tasks[taskId] ?? null;
  return (
    <AvatarSheetEntry taskId={taskId} dropdown={props.dropdown} busy={busy}>
      <AvatarSheetChoices
        sheets={sheets}
        chosen={listed(stored) ?? ENVIRONMENT_DEFAULT}
        stored={stored}
        environmentDefault={environmentDefault}
        disabled={!props.canEdit || moving || busy}
        dropdown={props.dropdown}
        onChoose={(fileName) => {
          setDefault.mutate({
            environmentId,
            taskId,
            fileName: fileName === ENVIRONMENT_DEFAULT ? null : fileName,
          });
        }}
      />
    </AvatarSheetEntry>
  );
}

/** The entry around its choices: a submenu, or a labelled section on mobile. */
function AvatarSheetEntry(props: {
  readonly taskId: string;
  readonly dropdown: boolean;
  readonly busy: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const isMobile = useIsMobileViewport();
  const spinner = props.busy ? (
    <AgentSpinningDots
      className={isMobile ? undefined : "ms-auto"}
      testId={`task-avatar-sheet-spinner-${props.taskId}`}
      variant={undefined}
    />
  ) : null;
  if (isMobile) {
    const Label = props.dropdown ? DropdownMenuLabel : ContextMenuLabel;
    return (
      <>
        <Label>
          <span className="inline-flex items-center gap-1.5">
            <span>{MENU_LABEL}</span>
            {spinner}
          </span>
        </Label>
        {props.children}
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
  return (
    <Sub>
      <SubTrigger data-testid={`task-avatar-sheet-trigger-${props.taskId}`}>
        <LayoutGrid className="size-4 shrink-0" aria-hidden />
        <span>{MENU_LABEL}</span>
        {spinner}
      </SubTrigger>
      <SubContent>{props.children}</SubContent>
    </Sub>
  );
}

/** "Same as other tasks" and each sheet by its title, the task's own one chosen. */
function AvatarSheetChoices(props: {
  readonly sheets: readonly EnvironmentSpriteSheet[];
  readonly chosen: string;
  /**
   * The sheet saved for the task, listed or not; `null` when none is. One
   * that is gone draws as "Same as other tasks", which then clears it.
   */
  readonly stored: string | null;
  /** The environment's own sheet, named beside "Same as other tasks". */
  readonly environmentDefault: string | null;
  readonly disabled: boolean;
  readonly dropdown: boolean;
  readonly onChoose: (fileName: string) => void;
}): ReactNode {
  const { chosen, disabled, environmentDefault, onChoose } = props;
  const saved = props.stored ?? ENVIRONMENT_DEFAULT;
  const RadioGroup = props.dropdown
    ? DropdownMenuRadioGroup
    : ContextMenuRadioGroup;
  const RadioItem = props.dropdown
    ? DropdownMenuRadioItem
    : ContextMenuRadioItem;
  return (
    <RadioGroup
      value={chosen}
      onValueChange={(fileName) => {
        if (!disabled && fileName !== saved) onChoose(fileName);
      }}
    >
      <RadioItem value={ENVIRONMENT_DEFAULT} disabled={disabled}>
        <span>Same as other tasks</span>
        {environmentDefault === null ? null : (
          <span className="ms-auto shrink-0 ps-3 text-ui-xs whitespace-nowrap text-muted-foreground">
            {sheetTitle(environmentDefault)}
          </span>
        )}
      </RadioItem>
      {props.sheets.map((sheet) => (
        <RadioItem
          key={sheet.fileName}
          value={sheet.fileName}
          disabled={disabled}
        >
          {sheetTitle(sheet.fileName)}
        </RadioItem>
      ))}
    </RadioGroup>
  );
}
