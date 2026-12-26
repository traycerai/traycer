import { House } from "lucide-react";
import { TracyIcon } from "@/components/bots/tracy-icon";
import {
  SHOW_HIDE_VERBS,
  type LayoutRegion,
} from "@/components/layout-editor/regions/region-grammar";
import { shownStateWord } from "@/components/layout-editor/regions/region-state-words";
import { alwaysLive } from "@/components/layout-editor/regions/row-availability";
import {
  alwaysAvailable,
  isTracyTabRowAvailable,
} from "@/lib/settings/settings-availability";

/**
 * The Home tab's row on a phone, where there is no tab strip: what Shown still
 * decides is the menu's Home row and where the app opens with no task open
 * (`MobileNavDrawer`, `MobileAppHeader`), so the row says that instead.
 */
export const HOME_TAB_PHONE_HINT =
  "Adds Home to the menu and opens it when no task is open. Hidden, the app opens on a new task.";

export const HOME_TAB_REGION: LayoutRegion<"homeTab"> = {
  id: "homeTab",
  name: "Home tab",
  surface: "topBar",
  icon: House,
  where: "When no task is open",
  whereByHost: null,
  hint: null,
  keywords: ["home", "start", "page", "tab"],
  rows: [],
  shellGate: alwaysAvailable,
  availability: alwaysLive,
  quickVerbs: SHOW_HIDE_VERBS,
  stateWord: shownStateWord,
};

export const TRACY_TAB_REGION: LayoutRegion<"tracyTab"> = {
  id: "tracyTab",
  name: "Tracy",
  surface: "topBar",
  icon: TracyIcon,
  where: "Tabs - before your tasks",
  whereByHost: null,
  hint: null,
  keywords: ["tracy", "assistant", "bot", "tab"],
  rows: [],
  shellGate: isTracyTabRowAvailable,
  availability: alwaysLive,
  quickVerbs: SHOW_HIDE_VERBS,
  stateWord: shownStateWord,
};
