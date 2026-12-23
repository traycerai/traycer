import type { ReactNode } from "react";
import { EnumSelect } from "@/components/settings/settings-enum-select";
import { trackSettingChanged } from "@/lib/analytics";
import {
  BROWSER_TILE_PLACEMENT_LABELS,
  effectiveBrowserPlacement,
} from "@/lib/settings/browser-tile-placement";
import {
  isBrowserTilePlacement,
  useSettingsStore,
} from "@/stores/settings/settings-store";

/** Where browser tabs open: one value, offered on Browser and Opening behavior. */
export function BrowserTilePlacementSelect(props: {
  readonly page: "browser" | "opening-behavior";
  readonly ariaLabel: string;
}): ReactNode {
  const tilePlacement = useSettingsStore((s) => s.tilePlacement);
  const setTilePlacement = useSettingsStore((s) => s.setTilePlacement);
  return (
    <EnumSelect
      labels={BROWSER_TILE_PLACEMENT_LABELS}
      isValue={isBrowserTilePlacement}
      value={effectiveBrowserPlacement(tilePlacement)}
      onValueChange={(browser) => {
        trackSettingChanged(props.page, "tilePlacement");
        // The other types keep where they open now, as their own.
        setTilePlacement(
          tilePlacement.default === "per-category"
            ? { browser }
            : {
                default: "per-category",
                browser,
                content: tilePlacement.default,
                conversation: tilePlacement.default,
                sideChat: tilePlacement.default,
              },
        );
      }}
      ariaLabel={props.ariaLabel}
    />
  );
}
