import type { FallbackPolicy } from "@traycer/protocol/host/fallback-policy";
import type { SFSymbol } from "expo-symbols";
import { Fragment } from "react";
import {
  MAX_WAIT_MINUTES,
  STEP_LABELS,
  waitLabel,
} from "@/components/settings/model-routing/routing-copy";
import {
  draftFromPolicy,
  moveStep,
  resetRoutingPolicy,
  toggleStep,
  type RoutingDraft,
  type RoutingStepKind,
} from "@/components/settings/model-routing/routing-draft";
import { withStoredNumber } from "@/components/settings/panels/fallback/fallback-behavior-range";
import { ReorderPage } from "../../app/fields";
import { Choice, confirmDestructive, Group, Row, Toggle } from "../../controls";
import { useSettings } from "../../frame";
import { useRouting, useRoutingPages } from "./session";

type Return = FallbackPolicy["returnToPreferred"];
const RETURNS: readonly Return[] = ["prompt", "auto", "stay"];
const RETURN_LABELS: Readonly<Record<Return, string>> = {
  prompt: "Ask me",
  auto: "Switch back",
  stay: "Stay where it is",
};
const PLACES: readonly SFSymbol[] = [
  "1.circle",
  "2.circle",
  "3.circle",
  "4.circle",
];

const stepsOn = (draft: RoutingDraft): readonly RoutingStepKind[] =>
  draft.steps.filter((step) => step.on).map((step) => step.kind);

/** Moves a step to a place among the ones that are on. */
function placeStep(
  draft: RoutingDraft,
  kind: RoutingStepKind,
  to: number,
): RoutingDraft {
  const from = stepsOn(draft).indexOf(kind);
  if (from === -1) return draft;
  const by = to > from ? 1 : -1;
  let next = draft;
  for (let moves = Math.abs(to - from); moves > 0; moves -= 1)
    next = moveStep(next, kind, by);
  return next;
}

export function Steps() {
  const { draft, edit, readOnly } = useRouting();
  const pages = useRoutingPages();
  const { push } = useSettings();
  const on = stepsOn(draft);
  return (
    <>
      <Group
        title="Try these in order"
        footer="Steps that can’t fix the problem are skipped. A switch uses the plan or credits of the account it moves to."
      >
        {draft.steps.map((step, index) => (
          <Fragment key={step.kind}>
            <Toggle
              label={STEP_LABELS[step.kind].long}
              symbol={PLACES[index]}
              value={step.on}
              disabled={readOnly}
              onChange={(next) =>
                edit((current) => toggleStep(current, step.kind, next))
              }
            />
            {step.kind === "wait" && <LongestWait />}
          </Fragment>
        ))}
        <Row
          label="Notify me"
          detail="If nothing above works"
          symbol={PLACES[draft.steps.length]}
        />
        {!readOnly && on.length > 1 && (
          <Row
            label="Reorder"
            symbol="arrow.up.arrow.down"
            onPress={() =>
              push({
                title: "Reorder steps",
                body: (
                  <ReorderPage
                    items={on.map((kind) => ({
                      id: kind,
                      label: STEP_LABELS[kind].long,
                    }))}
                    onMove={(id, to) => {
                      const kind = on.find((candidate) => candidate === id);
                      if (kind !== undefined)
                        pages
                          .now()
                          .edit((current) => placeStep(current, kind, to));
                    }}
                  />
                ),
              })
            }
          />
        )}
      </Group>
      <Group>
        <Choice
          label="When the first model is available again"
          options={RETURNS}
          value={draft.returnToPreferred}
          display={(value) => RETURN_LABELS[value]}
          disabled={readOnly}
          onChange={(returnToPreferred) =>
            edit((current) => ({ ...current, returnToPreferred }))
          }
        />
      </Group>
      {!readOnly && (
        <Group>
          <Row
            label="Reset model routing"
            destructive
            onPress={() =>
              confirmDestructive({
                title: "Reset model routing?",
                message:
                  "This turns model routing off and puts the original tiers and steps back.",
                action: "Reset",
                onConfirm: () =>
                  pages.now().edit((current) =>
                    draftFromPolicy(resetRoutingPolicy(), {
                      ...current,
                      tiers: [],
                    }),
                  ),
              })
            }
          />
        </Group>
      )}
    </>
  );
}

function LongestWait() {
  const { draft, edit, readOnly } = useRouting();
  return (
    <Choice
      label="Longest wait"
      options={withStoredNumber(MAX_WAIT_MINUTES, draft.maxWaitMinutes).map(
        String,
      )}
      value={String(draft.maxWaitMinutes)}
      display={(minutes) => waitLabel(Number(minutes))}
      disabled={readOnly}
      onChange={(minutes) =>
        edit((current) => ({ ...current, maxWaitMinutes: Number(minutes) }))
      }
    />
  );
}
