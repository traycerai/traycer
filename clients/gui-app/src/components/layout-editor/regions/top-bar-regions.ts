import { TracyIcon } from "@/components/bots/tracy-icon";
import {
  SHOW_HIDE_VERBS,
  type LayoutRegion,
} from "@/components/layout-editor/regions/region-grammar";
import { shownStateWord } from "@/components/layout-editor/regions/region-state-words";
import { alwaysLive } from "@/components/layout-editor/regions/row-availability";
import { isTracyTabRowAvailable } from "@/lib/settings/settings-availability";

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
