import { createContext, useContext } from "react";

/**
 * A SettingsRow control arrives as a ReactNode. Context lets it read the
 * description or status id without a JSX render prop that trips
 * `react/no-unstable-nested-components`. Keep this context separate for Fast
 * Refresh so settings-row.tsx exports only a component.
 */
export const SettingsRowDescriptionContext = createContext<string | undefined>(
  undefined,
);

/**
 * Pass to `aria-describedby`. Outside a row or without a description or status,
 * `undefined` omits the attribute.
 */
export function useSettingsRowDescriptionId(): string | undefined {
  return useContext(SettingsRowDescriptionContext);
}
