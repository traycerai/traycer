import type { ReactNode } from "react";
import type { TaskKind } from "@traycer/protocol/host/epic/task-kind";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import type { ListPlace } from "./skill-list-model";
import { placeValue, type PlaceValue } from "./skill-table-model";
import { SkillValueMark } from "./skill-value-mark";

/** The cell has room for two names, cut where they are long; the rest are on hover. */
const PLACES_NAMED = 2;

/**
 * Who gets the skill: each place with its mark. All of them, with their kind,
 * are in the tooltip and the accessible text, since a cell takes no focus. The
 * names stand in a grid, which cuts the longer one first where a flex row would
 * cut both.
 */
export function PlacesCell(props: {
  readonly environment: SkillsPickEnvironment;
  readonly places: readonly ListPlace[];
  /** The heading over the row says it already. */
  readonly said: boolean;
  /** Its column of the table. */
  readonly className: string;
}): ReactNode {
  const { environment, places } = props;
  const titles = places.map((place) => placeValue(environment, place).title);
  return (
    <span
      role="cell"
      className={cn(
        "flex min-w-0 text-ui-xs text-muted-foreground @xl/skills:row-start-1",
        props.className,
      )}
    >
      {props.said ? (
        <span aria-hidden>{wholeTask(places)}</span>
      ) : (
        <TooltipWrapper
          label={
            <span className="whitespace-pre-line">{titles.join("\n")}</span>
          }
          side="top"
          sideOffset={undefined}
          align="start"
        >
          <span
            aria-hidden
            className="grid min-w-0 grid-flow-col items-center justify-start gap-2"
          >
            {places.slice(0, PLACES_NAMED).map((place) => (
              <PlaceName
                key={placeId(place)}
                place={placeValue(environment, place)}
              />
            ))}
            {places.length > PLACES_NAMED ? <span>…</span> : null}
          </span>
        </TooltipWrapper>
      )}
      <span className="sr-only">{titles.join(", ")}</span>
    </span>
  );
}

const WHOLE_TASK_LABEL: Readonly<Record<TaskKind, string>> = {
  task: "Whole task",
  factory: "Whole factory",
  assistant: "All of Tracy",
};

/** Under a task's heading an empty cell would look as if nobody gets the skill. */
function wholeTask(places: readonly ListPlace[]): string | null {
  const [place] = places;
  if (place.kind !== "factory") return null;
  return WHOLE_TASK_LABEL[place.taskKind];
}

/** Told apart even where this person cannot open the places, which look the same. */
function placeId(place: ListPlace): string {
  if (place.kind === "factory") return place.taskId;
  return place.kind === "bot"
    ? `${place.taskId ?? ""}:${place.chatId}`
    : place.kind;
}

export function PlaceName({
  place,
}: {
  readonly place: PlaceValue;
}): ReactNode {
  return (
    <span className="flex min-w-0 items-center gap-1">
      {place.mark === null ? null : <SkillValueMark mark={place.mark} />}
      {/* A row has room for two lines, which the longest of the app's own names takes. */}
      <span className="line-clamp-2 min-w-0">{place.label}</span>
    </span>
  );
}
