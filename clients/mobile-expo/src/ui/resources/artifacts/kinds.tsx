import { useSettingsStore } from "@/stores/settings/settings-store";
import type { SFSymbol } from "expo-symbols";
import { useAppearance } from "../../appearance";
import { Symbol } from "../../parts";
import type { Kind } from "./useArtifact";

export const KIND_SYMBOLS: Readonly<Record<Kind, SFSymbol>> = {
  spec: "doc.text",
  ticket: "checkmark.square",
  story: "book",
  review: "checklist",
  html: "globe",
  canvas: "rectangle.3.group",
  file: "doc",
};

/** An artifact's icon, in the color the person chose for its type if any. */
export function KindSymbol({ kind, size }: { kind: Kind; size: number }) {
  const { colors } = useAppearance();
  const color = useSettingsStore((state) =>
    state.artifactIconColorMode === "byType"
      ? state.artifactIconColors[kind]
      : null,
  );
  return (
    <Symbol
      name={KIND_SYMBOLS[kind]}
      size={size}
      color={color ?? colors.muted}
    />
  );
}
