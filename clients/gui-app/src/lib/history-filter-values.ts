import type { HistoryWorkspaceRef } from "@/components/home/data/home-page.data";
import { workspaceKey } from "@/components/home/data/home-page.data";
import { labelNameKey } from "@traycer/protocol/host/organization/label-name";

/** A filter's values with one turned on or off. */
export function withToggledValue<T extends string>(
  values: ReadonlyArray<T>,
  value: T,
): ReadonlyArray<T> {
  return values.includes(value)
    ? values.filter((current) => current !== value)
    : [...values, value];
}

export function withToggledWorkspace(
  values: ReadonlyArray<HistoryWorkspaceRef>,
  value: HistoryWorkspaceRef,
): ReadonlyArray<HistoryWorkspaceRef> {
  const valueKey = workspaceKey(value);
  return values.some((current) => workspaceKey(current) === valueKey)
    ? values.filter((current) => workspaceKey(current) !== valueKey)
    : [...values, value];
}

/** Two spellings the cloud reads as one label name turn each other off. */
export function withToggledLabelName(
  values: ReadonlyArray<string>,
  name: string,
): ReadonlyArray<string> {
  const key = labelNameKey(name);
  return values.some((selected) => labelNameKey(selected) === key)
    ? values.filter((selected) => labelNameKey(selected) !== key)
    : [...values, name];
}
