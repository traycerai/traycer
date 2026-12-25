import { OPENING_BEHAVIOR } from "@/components/settings/panels/opening-behavior.definitions";
import {
  useSettingsStore,
  type TilePlacement,
  type TilePlacementSettings,
} from "@/stores/settings/settings-store";
import { Choice, Group, Page } from "../controls";
import { rowOf } from "./definition";

const rows = OPENING_BEHAVIOR.definitions;
const places: readonly TilePlacement[] = ["tab", "split"];
const defaults: readonly TilePlacementSettings["default"][] = [
  "tab",
  "split",
  "per-category",
];
const labels: Readonly<Record<TilePlacementSettings["default"], string>> = {
  tab: "In this pane",
  split: "In a new split",
  "per-category": "Per tile type",
};

/** The phone app opens every link in the browser, so it offers no Links group. */
export function OpeningBehavior() {
  const placement = useSettingsStore((state) => state.tilePlacement);
  const save = useSettingsStore((state) => state.setTilePlacement);
  return (
    <Page>
      <Group
        title={rows.tilePlacement.label}
        anchor={rows.tilePlacement.anchor}
      >
        <Choice
          {...rowOf(rows.openNewTiles)}
          detail="Narrow windows show one tile at a time, so everything opens in this pane."
          options={defaults}
          value={placement.default}
          display={(value) => labels[value]}
          onChange={(value) => save({ default: value })}
        />
        {placement.default === "per-category" && (
          <>
            <Choice
              {...rowOf(rows.tileContent)}
              options={places}
              value={placement.content}
              display={(value) => labels[value]}
              onChange={(content) => save({ content })}
            />
            <Choice
              {...rowOf(rows.tileConversation)}
              options={places}
              value={placement.conversation}
              display={(value) => labels[value]}
              onChange={(conversation) => save({ conversation })}
            />
            <Choice
              {...rowOf(rows.tileSideChat)}
              options={places}
              value={placement.sideChat}
              display={(value) => labels[value]}
              onChange={(sideChat) => save({ sideChat })}
            />
          </>
        )}
      </Group>
    </Page>
  );
}
