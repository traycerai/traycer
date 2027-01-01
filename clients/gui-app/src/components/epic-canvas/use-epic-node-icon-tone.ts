import type { CSSProperties } from "react";
import type { EpicNodeKind } from "@/lib/artifacts/node-display";
import { useSettingsStore } from "@/stores/settings/settings-store";

/**
 * The tint Settings' Icon colors gives a node kind's static glyph: the
 * per-type colour under `byType`, the muted class under `none`.
 * Use the same dynamic `--swatch` as other icon surfaces to keep the setting
 * consistent. Where `no-inline-styles` checks inline custom properties, it
 * rejects hardcoded colours. `null` (unknown kind) is muted in all modes.
 */
export function useEpicNodeIconTone(type: EpicNodeKind | null): {
  readonly className: string;
  readonly style: CSSProperties | undefined;
} {
  const colorMode = useSettingsStore((s) => s.artifactIconColorMode);
  const color = useSettingsStore((s) =>
    type === null ? null : s.artifactIconColors[type],
  );
  if (color === null || colorMode === "none") {
    return { className: "text-muted-foreground", style: undefined };
  }
  return {
    className: "text-[var(--swatch)]",
    style: { "--swatch": color } as CSSProperties,
  };
}
