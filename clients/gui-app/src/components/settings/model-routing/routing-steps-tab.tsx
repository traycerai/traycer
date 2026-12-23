import { useId, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { FallbackPolicy } from "@traycer/protocol/host/fallback-policy";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { withStoredNumber } from "@/components/settings/panels/fallback/fallback-behavior-range";
import { cn } from "@/lib/utils";
import {
  moveStep,
  resetRoutingPolicy,
  draftFromPolicy,
  toggleStep,
  type RoutingDraft,
} from "./routing-draft";
import { MAX_WAIT_MINUTES, STEP_LABELS, waitLabel } from "./routing-copy";
import { RoutingSelect } from "./routing-select";

const RETURN_OPTIONS: readonly {
  readonly value: FallbackPolicy["returnToPreferred"];
  readonly label: string;
}[] = [
  { value: "prompt", label: "Ask me" },
  { value: "auto", label: "Switch back" },
  { value: "stay", label: "Keep using the new profile or model" },
];

function returnValue(value: string): FallbackPolicy["returnToPreferred"] {
  return (
    RETURN_OPTIONS.find((option) => option.value === value)?.value ?? "prompt"
  );
}

const ROW =
  "flex min-h-13 flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5";

function focusOnMount(node: HTMLButtonElement | null): void {
  node?.focus();
}

/** The "When to switch" tab: one order of steps for every problem. */
export function RoutingStepsTab(props: {
  readonly draft: RoutingDraft;
  readonly readOnly: boolean;
  readonly onEdit: (change: (draft: RoutingDraft) => RoutingDraft) => void;
}): ReactNode {
  const { draft, readOnly, onEdit } = props;
  const [confirmingReset, setConfirmingReset] = useState(false);
  const resetQuestionId = useId();
  // Only a step that is on has a place of its own to move.
  const on = draft.steps.filter((step) => step.on).map((step) => step.kind);
  return (
    <div className="flex flex-col gap-4.5 p-5">
      <section className="flex flex-col gap-3">
        <div>
          <h3 className="text-ui-base font-semibold">Try these in order</h3>
          <p className="mt-0.5 text-ui-sm text-muted-foreground">
            Steps that can’t fix the problem are skipped. A switch uses the plan
            or credits of the account it moves to.
          </p>
        </div>
        <ol className="divide-y divide-border rounded-lg border border-border">
          {draft.steps.map((step, index) => (
            <li key={step.kind} className={ROW}>
              <span className="w-4 text-muted-foreground tabular-nums">
                {index + 1}
              </span>
              <span
                className={cn(
                  "min-w-0 flex-1",
                  step.kind === "wait" && "sm:flex-none",
                  step.on ? "font-medium" : "text-muted-foreground",
                )}
              >
                {STEP_LABELS[step.kind].long}
              </span>
              {step.kind === "wait" ? (
                <span className="order-last flex flex-1 basis-full items-center gap-2 pl-7 text-muted-foreground sm:order-none sm:basis-auto sm:pl-0">
                  up to
                  <RoutingSelect
                    label="Longest wait"
                    value={String(draft.maxWaitMinutes)}
                    options={withStoredNumber(
                      MAX_WAIT_MINUTES,
                      draft.maxWaitMinutes,
                    ).map((minutes) => ({
                      value: String(minutes),
                      label: waitLabel(minutes),
                    }))}
                    disabled={readOnly}
                    onChange={(value) =>
                      onEdit((current) => ({
                        ...current,
                        maxWaitMinutes: Number(value),
                      }))
                    }
                  />
                </span>
              ) : null}
              {readOnly ? null : (
                <span className="flex">
                  <Button
                    type="button"
                    variant="muted"
                    size="icon-sm"
                    aria-label={`Move ${STEP_LABELS[step.kind].long} up`}
                    disabled={on.indexOf(step.kind) <= 0}
                    onClick={() =>
                      onEdit((current) => moveStep(current, step.kind, -1))
                    }
                  >
                    <ArrowUp aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    variant="muted"
                    size="icon-sm"
                    aria-label={`Move ${STEP_LABELS[step.kind].long} down`}
                    disabled={!step.on || step.kind === on.at(-1)}
                    onClick={() =>
                      onEdit((current) => moveStep(current, step.kind, 1))
                    }
                  >
                    <ArrowDown aria-hidden />
                  </Button>
                </span>
              )}
              <Switch
                aria-label={STEP_LABELS[step.kind].long}
                checked={step.on}
                disabled={readOnly}
                onCheckedChange={(on) =>
                  onEdit((current) => toggleStep(current, step.kind, on))
                }
              />
            </li>
          ))}
          <li className={ROW}>
            <span className="w-4 text-muted-foreground tabular-nums">
              {draft.steps.length + 1}
            </span>
            <span className="flex-1 font-medium">Notify me</span>
            <span className="text-muted-foreground">
              If nothing above works
            </span>
          </li>
        </ol>
      </section>
      <div className={cn(ROW, "rounded-lg border border-border")}>
        <span className="flex-1 font-medium">
          When the first model is available again
        </span>
        <RoutingSelect
          label="When the first model is available again"
          value={draft.returnToPreferred}
          options={RETURN_OPTIONS}
          disabled={readOnly}
          onChange={(value) =>
            onEdit((current) => ({
              ...current,
              returnToPreferred: returnValue(value),
            }))
          }
        />
      </div>
      {readOnly ? null : (
        <div className="flex min-h-9 flex-wrap items-center gap-2">
          {confirmingReset ? (
            <>
              <span id={resetQuestionId} className="flex-[1_1_16rem]">
                Reset model routing? It turns off, and the original tiers and
                steps come back.
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                // The link that was pressed is gone, so the safe answer takes
                // the focus.
                ref={focusOnMount}
                aria-describedby={resetQuestionId}
                onClick={() => setConfirmingReset(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => {
                  setConfirmingReset(false);
                  onEdit((current) =>
                    draftFromPolicy(resetRoutingPolicy(), {
                      ...current,
                      tiers: [],
                    }),
                  );
                }}
              >
                Turn off and reset
              </Button>
            </>
          ) : (
            <Button
              type="button"
              variant="link"
              size="inline"
              onClick={() => setConfirmingReset(true)}
            >
              Reset model routing…
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
