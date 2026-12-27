import type { ReactNode } from "react";
import type { TaskKind } from "@traycer/protocol/host/epic/task-kind";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import type { ListPlace } from "./skill-list-model";
import { placeValue, type PlaceValue } from "./skill-table-model";
import { SkillValueMark, SkillValueName } from "./skill-value-mark";

/**
 * Who gets the skill: the first place with its mark, and how many more. All of
 * them, with their kind, are in the tooltip and the accessible text, since a
 * cell takes no focus.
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
  const values = places.map((place) => placeValue(environment, place));
  const titles = values.map(({ title }) => title);
  const [first] = values;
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
          <span aria-hidden className="flex min-w-0 items-center gap-1">
            {places.length === 1 ? (
              <PlaceName place={first} />
            ) : (
              <>
                {first.mark === null ? null : (
                  <SkillValueMark mark={first.mark} />
                )}
                <SkillValueName mark={first.mark} name={first.label} />
                <span className="shrink-0">+{places.length - 1}</span>
              </>
            )}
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

export function PlaceName({
  place,
}: {
  readonly place: PlaceValue;
}): ReactNode {
  return (
    <span className="flex min-w-0 items-center gap-1">
      {place.mark === null ? null : <SkillValueMark mark={place.mark} />}
      {/* A row has room for two lines, which the longest of the app's own names takes. */}
      <span className="line-clamp-2 min-w-0 wrap-anywhere">{place.label}</span>
    </span>
  );
}
