import { useState, type ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ConnectorPlaceRow,
  PlaceLevel,
} from "@traycer/protocol/environment/connector-places";
import { levelChoices } from "@/components/task-bots/bot-channels/listening/listening-levels";
import {
  fullRowName,
  namedThread,
} from "@/components/task-bots/bot-channels/listening/listening-names";
import { levelLabel } from "@/components/task-bots/bot-channels/listening/listening-words";
import { ignoreTypedLetter } from "@/components/task-bots/ignore-typed-letter";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { BotConnectorSettingsError } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useBotPlaceLevelSave,
  type PlacesProvider,
} from "@/hooks/bot-connectors/use-bot-places";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useWriteSlot } from "@/hooks/use-write-slot";

function failureText(error: Error): string {
  return error instanceof BotConnectorSettingsError &&
    error.failure.kind === "place_refused"
    ? error.failure.message
    : "Couldn’t save. Try again.";
}

/** One place's level, saved when picked, and what went wrong under its row. */
export function ListeningLevelSelect(props: {
  readonly bot: ConnectorBotKey;
  readonly provider: PlacesProvider;
  readonly installKey: string | null;
  /** Discord keeps messages that mention no bot from Traycer. */
  readonly mentionsOnly: boolean;
  readonly row: ConnectorPlaceRow;
  readonly offered: readonly PlaceLevel[];
  readonly locked: boolean;
}): ReactNode {
  const { mentionsOnly, row } = props;
  const phone = useBotEditorSheet();
  const save = useBotPlaceLevelSave(
    props.bot,
    props.provider,
    props.installKey,
    row,
  );
  // Holds the level being saved, which is drawn until its save has settled.
  const slot = useWriteSlot<PlaceLevel>();
  const [open, setOpen] = useState(false);
  const [prepared, setPrepared] = useState(false);
  const saving = slot.holder !== null;
  // Shut for good, so that it does not open by itself once the lock lifts.
  if (props.locked && open) setOpen(false);
  const level = slot.holder ?? row.level;
  const canTurnOff =
    row.thread === null &&
    row.kind !== "direct" &&
    props.offered.includes("off");
  // Discord still names Everything, with the reason it is unavailable.
  const offered: readonly PlaceLevel[] = mentionsOnly
    ? ["everything", "mentions", ...(canTurnOff ? ["off" as const] : [])]
    : props.offered.filter((choice) => choice !== "off" || canTurnOff);
  const choices = levelChoices(offered, row.level);
  function restricted(choice: PlaceLevel): boolean {
    return mentionsOnly && choice !== "mentions" && choice !== "off";
  }
  // Closed menus mount a detached option tree per channel. Only a restricted
  // level needs its rich explanation portalled from the selected option.
  const prepare = () => setPrepared(true);
  function pick(value: string): void {
    const picked = choices.find((choice) => choice === value);
    if (picked === undefined) return;
    const release = slot.take(picked);
    if (release === null) return;
    void save
      .mutateAsync(picked)
      .catch(() => undefined)
      .finally(release);
  }
  return (
    <>
      <Select
        value={level}
        open={open}
        disabled={props.locked}
        onOpenChange={(next) => {
          if (next) prepare();
          setOpen(next && !saving);
        }}
        onValueChange={pick}
      >
        <SelectTrigger
          size={phone ? "sm" : "xs"}
          aria-label={`What it hears in ${namedThread(row, props.provider) ?? fullRowName(row, props.provider)}`}
          // Not `disabled`, which would drop the focus of whoever just picked.
          aria-disabled={saving}
          className="shrink-0 pointer-coarse:min-h-11"
          onFocus={prepare}
          onPointerEnter={prepare}
          onPointerDown={prepare}
          onKeyDown={ignoreTypedLetter}
        >
          <SelectValue>
            {!restricted(level)
              ? levelLabel(props.provider, row, level)
              : undefined}
          </SelectValue>
        </SelectTrigger>
        {prepared || restricted(level) ? (
          <SelectContent align="end">
            {choices.map((choice) =>
              restricted(choice) ? (
                <SelectItem key={choice} value={choice} align="start" disabled>
                  <span className="flex flex-col">
                    {levelLabel(props.provider, row, choice)}
                    <span className="text-ui-xs">Not allowed by Discord</span>
                  </span>
                </SelectItem>
              ) : (
                <SelectItem key={choice} value={choice}>
                  {levelLabel(props.provider, row, choice)}
                </SelectItem>
              ),
            )}
          </SelectContent>
        ) : null}
      </Select>
      {save.isError && !saving && save.variables !== row.level ? (
        <p role="alert" className="basis-full text-ui-xs text-destructive">
          {failureText(save.error)}
        </p>
      ) : null}
    </>
  );
}
