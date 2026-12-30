import { useState, type ReactNode } from "react";
import type {
  ChatAppearance,
  ChatAppearanceSprite,
} from "@traycer/protocol/host/epic/chat-appearance";
import { spriteSheetGridOf } from "@traycer/protocol/host/environment/sprite-sheets";
import {
  PickerPopover,
  PickerPopoverContent,
  PickerPopoverTrigger,
} from "@/components/home/pickers/picker-popover";
import { Button } from "@/components/ui/button";
import { useSpriteSheetsListQuery } from "@/hooks/environment/use-sprite-sheet-queries";
import { spritesEqual } from "@/lib/task-bots/sprite-sheet";
import { AvatarSheetIcon } from "./avatar-sheet-icon";
import {
  useTaskSpriteSheetSource,
  useTaskSpriteSheet,
} from "./use-task-sprite-sheet-source";

export function BotAvatarSheetPicker(props: {
  readonly taskId: string;
  readonly mascot: ChatAppearance;
  readonly disabled: boolean;
  readonly onChange: (mascot: ChatAppearance) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const label = "Choose from avatar sheet";
  const shown = open && !props.disabled;
  return (
    <PickerPopover open={shown} onOpenChange={setOpen}>
      <PickerPopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={props.disabled}
        >
          {label}
        </Button>
      </PickerPopoverTrigger>
      <PickerPopoverContent sheetTitle={label} aria-label={label} align="end">
        <SheetChoices
          taskId={props.taskId}
          selected={props.mascot.sprite ?? null}
          choose={(sprite) => {
            props.onChange({ ...props.mascot, sprite });
            setOpen(false);
          }}
        />
      </PickerPopoverContent>
    </PickerPopover>
  );
}

interface Choices {
  readonly taskId: string;
  readonly selected: ChatAppearanceSprite | null;
  readonly choose: (sprite: ChatAppearanceSprite | null) => void;
}

function SheetChoices(props: Choices): ReactNode {
  const source = useTaskSpriteSheetSource(props.taskId);
  const list = useSpriteSheetsListQuery(
    source.client,
    source.environmentId,
    source.supported,
    false,
  );
  const sheets = list.data?.outcome === "listed" ? list.data.sheets : null;
  return (
    <div className="flex max-h-[50dvh] flex-col gap-3 overflow-y-auto text-ui-sm">
      {props.selected !== null && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => props.choose(null)}
        >
          Use regular mascot
        </Button>
      )}
      {sheets === null && (
        <p>
          {list.isFetching
            ? "Loading avatar sheets…"
            : "Avatar sheets are unavailable on this computer."}
        </p>
      )}
      {sheets?.length === 0 && (
        <p>
          Create an avatar sheet in Settings → Agents, then add it from its task
          preview.
        </p>
      )}
      {sheets?.map((sheet) => (
        <SheetIcons {...props} key={sheet.fileName} fileName={sheet.fileName} />
      ))}
    </div>
  );
}

function SheetIcons(props: Choices & { readonly fileName: string }): ReactNode {
  const image = useTaskSpriteSheet(props.taskId, props.fileName);
  const title = spriteSheetGridOf(props.fileName)?.title ?? props.fileName;
  return (
    <div className="space-y-1">
      <p className="truncate font-medium">{title}</p>
      {image === null ? (
        <p className="text-muted-foreground">Preview unavailable</p>
      ) : (
        <div className="flex flex-wrap gap-1">
          {Array.from({ length: image.rows * image.columns }, (_, cell) => {
            const sprite = { sheet: props.fileName, cell };
            return (
              <Button
                key={cell}
                type="button"
                variant="swatch"
                size="icon-lg"
                aria-label={`${title} ${String(cell + 1)}`}
                aria-pressed={spritesEqual(props.selected, sprite)}
                onClick={() => props.choose(sprite)}
              >
                <AvatarSheetIcon image={image} cell={cell} />
              </Button>
            );
          })}
        </div>
      )}
    </div>
  );
}
