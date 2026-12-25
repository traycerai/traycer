import { useId, useState, type ReactNode } from "react";
import { Dices } from "lucide-react";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import {
  PickerPopover,
  PickerPopoverContent,
  PickerPopoverTrigger,
} from "@/components/home/pickers/picker-popover";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { Button } from "@/components/ui/button";
import {
  MASCOT_ACCESSORIES,
  MASCOT_COLOR_LINE_UP,
  MASCOT_EYEWEAR,
  MASCOT_SHAPES,
  chatMascot,
  chatMascotColor,
  rolledChatAppearance,
} from "@/lib/task-bots/mascot-mark";

/** One choice of a part: the mascot it draws, and whether it is the one drawn. */
interface PartTile {
  readonly name: string;
  readonly pressed: boolean;
  readonly mascot: ChatAppearance;
}

function partName(part: string): string {
  return part.charAt(0).toUpperCase() + part.slice(1);
}

function partTiles<Part extends string>(
  parts: readonly Part[],
  drawn: Part,
  wear: (part: Part) => ChatAppearance,
): ReadonlyArray<PartTile> {
  return parts.map((part) => ({
    name: partName(part),
    pressed: part === drawn,
    mascot: wear(part),
  }));
}

/**
 * "Customize" and the editor it opens: the mascot large, a roll, and each
 * part as tiles drawn in the rest of the current look. It edits the
 * settings' draft and writes nothing: the dialog's Save does.
 */
export function MascotEditor(props: {
  readonly taskId: string;
  readonly chatId: string;
  readonly mascot: ChatAppearance;
  readonly disabled: boolean;
  readonly onChange: (mascot: ChatAppearance) => void;
}): ReactNode {
  const { chatId, mascot, onChange } = props;
  const [open, setOpen] = useState(false);
  const look = chatMascot(chatId, mascot);
  const color = chatMascotColor(chatId, mascot);
  // A field locked while open (Save running) closes its editor with it.
  const shown: boolean = open && !props.disabled;
  return (
    <PickerPopover open={shown} onOpenChange={setOpen}>
      <PickerPopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={props.disabled}
        >
          Customize
        </Button>
      </PickerPopoverTrigger>
      <PickerPopoverContent
        sheetTitle="Customize mascot"
        align="end"
        aria-label="Customize mascot"
      >
        <div className="flex items-center gap-3">
          <BotMascot
            chatId={chatId}
            appearance={mascot}
            taskId={props.taskId}
            size="xl"
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              onChange({
                ...rolledChatAppearance(chatId, mascot, Math.random),
                sprite: null,
              })
            }
          >
            <Dices data-icon="inline-start" />
            Random
          </Button>
        </div>
        <PartTiles
          label="Face"
          taskId={props.taskId}
          chatId={chatId}
          tiles={partTiles(MASCOT_SHAPES, look.shape, (shape) => ({
            ...mascot,
            mark: { kind: "mascot", shape },
            sprite: null,
          }))}
          onPick={onChange}
        />
        <PartTiles
          label="Colour"
          taskId={props.taskId}
          chatId={chatId}
          tiles={MASCOT_COLOR_LINE_UP.map(({ name, hex }) => ({
            name,
            pressed: color === hex,
            mascot: { ...mascot, color: hex },
          }))}
          onPick={onChange}
        />
        <PartTiles
          label="Eyes"
          taskId={props.taskId}
          chatId={chatId}
          tiles={partTiles(MASCOT_EYEWEAR, look.eyewear, (eyewear) => ({
            ...mascot,
            eyewear,
            sprite: null,
          }))}
          onPick={onChange}
        />
        <PartTiles
          label="On top"
          taskId={props.taskId}
          chatId={chatId}
          tiles={partTiles(MASCOT_ACCESSORIES, look.accessory, (accessory) => ({
            ...mascot,
            accessory,
            sprite: null,
          }))}
          onPick={onChange}
        />
        <div className="flex items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              onChange({
                mark: null,
                color: null,
                eyewear: null,
                accessory: null,
                createdColor: mascot.createdColor ?? null,
                sprite: null,
              })
            }
          >
            Reset
          </Button>
          <Button type="button" size="sm" onClick={() => setOpen(false)}>
            Done
          </Button>
        </div>
      </PickerPopoverContent>
    </PickerPopover>
  );
}

/** One part's choices as tiles, the drawn one pressed. */
function PartTiles(props: {
  readonly taskId: string;
  readonly label: string;
  readonly chatId: string;
  readonly tiles: ReadonlyArray<PartTile>;
  readonly onPick: (mascot: ChatAppearance) => void;
}): ReactNode {
  const labelId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <span
        id={labelId}
        className="text-ui-xs font-medium text-muted-foreground"
      >
        {props.label}
      </span>
      <div
        role="group"
        aria-labelledby={labelId}
        className="grid grid-cols-6 gap-1.5"
      >
        {props.tiles.map((tile) => (
          <Button
            key={tile.name}
            type="button"
            variant="swatch"
            size="icon-lg"
            aria-label={`${props.label}: ${tile.name}`}
            aria-pressed={tile.pressed}
            onClick={() => props.onPick(tile.mascot)}
          >
            <BotMascot
              chatId={props.chatId}
              appearance={tile.mascot}
              taskId={props.taskId}
              size="sm"
            />
          </Button>
        ))}
      </div>
    </div>
  );
}
