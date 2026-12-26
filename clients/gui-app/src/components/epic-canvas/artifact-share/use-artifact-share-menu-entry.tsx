import { Share2Icon } from "lucide-react";
import type { SidebarRowMenuEntry } from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import { useRemovedWhileOpen } from "@/components/epic-canvas/sidebar/use-removed-while-open";
import { useArtifactShareOffer } from "@/hooks/epic/use-epic-artifact-share-query";

/**
 * An artifact row menu's "Share", as the entries to put in the menu: none
 * where the person has nothing to share. While that is asked it is present and
 * not pressable, and it is taken out if the answer is no, so it never appears
 * in a menu already open. The answer is kept, so the next opening starts from
 * it.
 */
export function useArtifactShareMenuEntry(input: {
  readonly epicId: string;
  readonly artifactId: string;
  /** Whether the row is of a kind that can be shared, `null` while unknown. */
  readonly shareable: boolean | null;
  readonly menuOpen: boolean;
  readonly testIdPrefix: string;
  readonly onShare: () => void;
}): ReadonlyArray<SidebarRowMenuEntry> {
  const { artifactId, shareable, menuOpen, testIdPrefix } = input;
  const offered = useArtifactShareOffer({
    epicId: input.epicId,
    artifactId,
    ask: menuOpen && shareable === true,
  });
  const shown = useRemovedWhileOpen(
    shareable === true || offered === false ? offered : shareable,
    menuOpen,
  );
  if (shown === false) return [];
  return [
    {
      kind: "item",
      id: "share",
      label: "Share",
      icon: <Share2Icon className="size-3.5" />,
      disabled: shown === null,
      disabledTooltip: null,
      variant: "default",
      testIds: {
        dropdown: `${testIdPrefix}-share-${artifactId}`,
        context: `${testIdPrefix}-context-share-${artifactId}`,
      },
      onSelect: input.onShare,
    },
  ];
}
