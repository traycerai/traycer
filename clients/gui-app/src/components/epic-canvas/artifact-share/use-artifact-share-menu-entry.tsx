import { Share2Icon } from "lucide-react";
import { useState } from "react";
import type { SidebarRowMenuEntry } from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import { useArtifactShareOffer } from "@/hooks/epic/use-epic-artifact-share-query";
import { isShareableArtifactKind } from "@/lib/artifacts/node-display";

/**
 * An artifact row menu's "Share", as the entries to put in the menu: none
 * where the person is already known to have nothing to share as the menu opens.
 * Otherwise it is there until the menu closes, pressable once the host offers
 * it, and says why where the host does not. No answer adds or removes it in an
 * open menu, which would move the entries below it under the pointer. The
 * answer is kept, so the next opening starts from it.
 */
export function useArtifactShareMenuEntry(input: {
  readonly epicId: string;
  readonly artifactId: string;
  /** The row's type; `null` where the row is no artifact. */
  readonly artifactType: string | null;
  readonly menuOpen: boolean;
  readonly testIdPrefix: string;
  readonly onShare: () => void;
}): ReadonlyArray<SidebarRowMenuEntry> {
  const { artifactId, artifactType, menuOpen, testIdPrefix } = input;
  const shareable = isShareableArtifactKind(artifactType);
  const { offered, reason } = useArtifactShareOffer({
    epicId: input.epicId,
    artifactId,
    ask: menuOpen && shareable,
  });
  const [wasOpen, setWasOpen] = useState(false);
  const [present, setPresent] = useState(false);
  if (menuOpen !== wasOpen) {
    setWasOpen(menuOpen);
    // A closing menu keeps what it showed while it animates out.
    if (menuOpen) setPresent(offered !== false);
  }
  if (!shareable || !present) return [];
  return [
    {
      kind: "item",
      id: "share",
      label: "Share",
      icon: <Share2Icon className="size-3.5" />,
      disabled: offered !== true,
      disabledTooltip: reason,
      variant: "default",
      testIds: {
        dropdown: `${testIdPrefix}-share-${artifactId}`,
        context: `${testIdPrefix}-context-share-${artifactId}`,
      },
      onSelect: input.onShare,
    },
  ];
}
