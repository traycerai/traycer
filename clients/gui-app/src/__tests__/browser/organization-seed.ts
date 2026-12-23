import { create } from "zustand";
import type { TaskLabel } from "@traycer/protocol/host/organization/schemas";
import type { TabRef } from "@/stores/tabs/types";

/**
 * Task labels as the ACCOUNT holds them, for the fixtures the real-Chrome
 * specs drive. A tab's colours are its task's labels, so they are seeded as
 * labels in the view `FixtureOrganizationContext` derives.
 */

/** The account the browser fixtures are signed in as. */
export const FIXTURE_ORGANIZATION_OWNER_ID = "fixture-user";

const useSeededTaskLabels = create<{
  readonly byTaskId: Readonly<Record<string, ReadonlyArray<TaskLabel>>>;
}>(() => ({ byTaskId: {} }));

/**
 * What `FixtureOrganizationContext` puts in the view's `taskLabels`: the
 * labels `seedTaskLabelColors` put on each task, keyed by task id.
 */
export function useSeededTaskLabelsByTaskId(): Readonly<
  Record<string, ReadonlyArray<TaskLabel>>
> {
  return useSeededTaskLabels((state) => state.byTaskId);
}

/**
 * Puts one custom label of each of `colors` on the task `ref` opens, owned by
 * the account the fixtures sign in as. Their names are numbered in `colors`
 * order, which is the order `compareLabels` lists the person's own labels in,
 * so the strip draws the colours in the order they are given.
 */
export function seedTaskLabelColors(
  ref: TabRef,
  colors: ReadonlyArray<string>,
): void {
  putTaskLabels(
    ref,
    colors.map((color, index) => ({
      name: `Label ${String(index).padStart(2, "0")}`,
      color,
    })),
  );
}

/** The colours `seedTaskLabelNames` gives its labels, in turn. */
const NAMED_LABEL_COLORS = ["#8ab4f8", "#f28b82", "#81c995", "#fdd663"];

/**
 * Puts one custom label of each of `names` on the task `ref` opens, owned by
 * the account the fixtures sign in as and coloured in turn: labels a person
 * reads by name, as a row's card lists them.
 */
export function seedTaskLabelNames(
  ref: TabRef,
  names: ReadonlyArray<string>,
): void {
  putTaskLabels(
    ref,
    names.map((name, index) => ({
      name,
      color: NAMED_LABEL_COLORS[index % NAMED_LABEL_COLORS.length] ?? null,
    })),
  );
}

function putTaskLabels(
  ref: TabRef,
  labels: ReadonlyArray<{
    readonly name: string;
    readonly color: string | null;
  }>,
): void {
  const taskLabels = labels.map((label, index): TaskLabel => ({
    ownerId: FIXTURE_ORGANIZATION_OWNER_ID,
    labelId: `${ref.id}-label-${String(index)}`,
    assignmentId: `${ref.id}-assignment-${String(index)}`,
    kind: "custom",
    systemKey: null,
    name: label.name,
    color: label.color,
    version: "1",
  }));
  useSeededTaskLabels.setState((state) => ({
    byTaskId: { ...state.byTaskId, [ref.id]: taskLabels },
  }));
}
