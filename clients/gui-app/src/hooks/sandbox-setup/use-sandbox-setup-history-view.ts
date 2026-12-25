import { useState } from "react";
import type { SandboxSetupOs } from "@/components/sandbox-setup/sandbox-setup-account";
import type { PlatformSetupSettings } from "@/components/sandbox-setup/sandbox-setup-platforms";
import { sandboxSetupBuildAnchor } from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

export type SandboxSetupHistoryPart = "changes" | "script" | "builds";

/**
 * The version picked in History. A link to a system's newest build picks
 * whichever version that build ran, since a held list can be older than it.
 */
export type SandboxSetupHistoryPick =
  | { readonly kind: "version"; readonly versionId: string }
  | { readonly kind: "newest-build" };

export interface SandboxSetupHistoryView {
  readonly open: boolean;
  readonly toggle: () => void;
  /** Null until one is picked. */
  readonly pick: SandboxSetupHistoryPick | null;
  readonly setPick: (pick: SandboxSetupHistoryPick | null) => void;
  readonly part: SandboxSetupHistoryPart;
  readonly setPart: (part: SandboxSetupHistoryPart) => void;
}

/** What the Setup tab's History shows, moved by a link to a build. */
export function useSandboxSetupHistoryView(
  platforms: readonly PlatformSetupSettings[],
  selectOs: (os: SandboxSetupOs) => void,
): SandboxSetupHistoryView {
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<SandboxSetupHistoryPick | null>(null);
  const [part, setPart] = useState<SandboxSetupHistoryPart>("changes");
  const [openedLinkAt, setOpenedLinkAt] = useState<number | null>(null);
  const reveal = useSettingsSearchStore((state) => state.pendingReveal);
  // Once per link, during render, so a person who closes History stays out.
  if (reveal !== null && reveal.requestedAt !== openedLinkAt) {
    const linked = platforms.find(
      ({ target }) => sandboxSetupBuildAnchor(target.os) === reveal.anchor,
    );
    if (linked !== undefined && (linked.builds ?? []).length > 0) {
      setOpenedLinkAt(reveal.requestedAt);
      selectOs(linked.target.os);
      setOpen(true);
      setPick({ kind: "newest-build" });
      setPart("builds");
    }
  }
  return {
    open,
    toggle: () => {
      setOpen(!open);
      setPick(null);
      setPart("changes");
    },
    pick,
    setPick,
    part,
    setPart,
  };
}
