import { createContext } from "react";
import type { SettingsPickerProps } from "./environment-picker";

export const SettingsPickerContext = createContext<SettingsPickerProps | null>(
  null,
);

// Manage can list and preview authorized homes before the serving computer
// supplies a default. A settings editor still needs a resolved selection.
export type SettingsDirectory = Omit<SettingsPickerProps, "selected"> & {
  selected: SettingsPickerProps["selected"] | null;
};
export const SettingsDirectoryContext = createContext<SettingsDirectory | null>(
  null,
);
