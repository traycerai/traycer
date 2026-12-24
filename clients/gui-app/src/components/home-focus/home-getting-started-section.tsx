import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import {
  GettingStartedCards,
  GettingStartedStepButton,
} from "@/components/onboarding/getting-started-cards";
import { useGettingStartedChecklist } from "@/components/onboarding/getting-started-checklist";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";

/**
 * The Getting started checklist on the Home tab: the first steps. Hidden once
 * every visible step is done; E4 hides the Settings Guide group from the same
 * fact.
 *
 * `folded` is how it stands while there is work on the page, until the person
 * opens or closes it: their answer holds for as long as Home is open.
 */
export function HomeGettingStartedSection(props: {
  readonly folded: boolean;
}): ReactNode {
  const { entries, complete, guideCount, allDone } =
    useGettingStartedChecklist();
  const [chosen, setChosen] = useState<boolean | null>(null);
  if (allDone) return null;
  const open = chosen ?? !props.folded;
  const next = entries.find((entry) => !entry.presentation.done);
  return (
    <section
      data-testid="home-getting-started"
      aria-labelledby="home-getting-started-heading"
      className="@container"
    >
      <Collapsible
        open={open}
        onOpenChange={setChosen}
        variant={undefined}
        className="flex flex-col"
      >
        <div className="flex items-center gap-2 px-2 pt-4 pb-2">
          <h2 id="home-getting-started-heading" className="min-w-0">
            <CollapsibleTrigger
              variant="quiet"
              className="group/getting-started flex w-full items-center text-start text-ui-xs"
            >
              <ChevronRight
                aria-hidden
                className="size-3 shrink-0 transition-transform group-data-[state=open]/getting-started:rotate-90 motion-reduce:transition-none"
              />
              <span className="shrink-0 font-medium">Getting started</span>{" "}
              <span className="shrink-0 tabular-nums">
                {complete} of {guideCount} complete
              </span>{" "}
              {open || next === undefined ? null : (
                <span className="min-w-0 truncate">
                  Next: {next.card.row.label}
                </span>
              )}
            </CollapsibleTrigger>
          </h2>
          {open || next === undefined ? null : (
            <GettingStartedStepButton entry={next} />
          )}
        </div>
        <CollapsibleContent>
          <GettingStartedCards entries={entries} surface="home" />
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}
