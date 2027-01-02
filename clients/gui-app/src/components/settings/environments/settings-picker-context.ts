import { createContext } from "react";
import type { SettingsPickerProps } from "./environment-picker";

export const SettingsPickerContext = createContext<SettingsPickerProps | null>(
  null,
);
