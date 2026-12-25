import { DiagnosticsPage } from "../../../native/diagnostics/DiagnosticsPage";
import type { SettingsPanels } from "../frame";
import { Alerts } from "./alerts";
import { Customization } from "./customization";
import { General } from "./general";
import { OpeningBehavior } from "./opening";

export const appPanels: SettingsPanels = {
  general: General,
  appearance: Customization,
  "opening-behavior": OpeningBehavior,
  alerts: Alerts,
  "app-diagnostics": DiagnosticsPage,
};
