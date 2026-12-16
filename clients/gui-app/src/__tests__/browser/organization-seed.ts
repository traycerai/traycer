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
  const labels = colors.map((color, index): TaskLabel => ({
    ownerId: FIXTURE_ORGANIZATION_OWNER_ID,
    labelId: `${ref.id}-label-${String(index)}`,
    assignmentId: `${ref.id}-assignment-${String(index)}`,
    kind: "custom",
    systemKey: null,
    name: `Label ${String(index).padStart(2, "0")}`,
    color,
    version: "1",
  }));
  useSeededTaskLabels.setState((state) => ({
    byTaskId: { ...state.byTaskId, [ref.id]: labels },
  }));
}
