import { useState } from "react";
import type { SandboxSetupOs } from "@/components/sandbox-setup/sandbox-setup-account";
import type { PlatformSetupSettings } from "@/components/sandbox-setup/sandbox-setup-platforms";
import { sandboxSetupBuildAnchor } from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

export type SandboxSetupHistoryPart = "changes" | "script" | "builds";

export interface SandboxSetupHistoryView {
  readonly open: boolean;
  readonly toggle: () => void;
  /** The version a person or a link picked; null until one did. */
  readonly pickedId: string | null;
  readonly pick: (versionId: string | null) => void;
  readonly part: SandboxSetupHistoryPart;
  readonly setPart: (part: SandboxSetupHistoryPart) => void;
  /** The person went on by themselves, so a link still waiting opens nothing. */
  readonly dropLink: () => void;
}

/** A link to a system's newest build, until the builds were read after it. */
interface BuildLink {
  readonly os: SandboxSetupOs;
  readonly requestedAt: number;
  /** History already stands at the newest build of the older list. */
  readonly shown: boolean;
}

/**
 * The last link to a build, taken once, so a person who closes History stays
 * out. It is held here, since the request is given up before a slow list
 * answers.
 */
function useBuildLink() {
  const [link, setLink] = useState<BuildLink | null>(null);
  const [seenAt, setSeenAt] = useState<number | null>(null);
  const reveal = useSettingsSearchStore((state) => state.pendingReveal);
  if (reveal !== null && reveal.requestedAt !== seenAt) {
    const os = (["linux", "windows"] as const).find(
      (system) => sandboxSetupBuildAnchor(system) === reveal.anchor,
    );
    if (os !== undefined) {
      setSeenAt(reveal.requestedAt);
      setLink({ os, requestedAt: reveal.requestedAt, shown: false });
    }
  }
  return [link, setLink] as const;
}

/**
 * What the Setup tab's History shows, moved by a link to a build.
 * `buildsReadAt` is when the builds in `platforms` were read.
 */
export function useSandboxSetupHistoryView(
  platforms: readonly PlatformSetupSettings[],
  buildsReadAt: number,
  selectOs: (os: SandboxSetupOs) => void,
): SandboxSetupHistoryView {
  const [open, setOpen] = useState(false);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [part, setPart] = useState<SandboxSetupHistoryPart>("changes");
  const [link, setLink] = useBuildLink();
  const linkedBuilds =
    platforms.find(({ target }) => target.os === link?.os)?.builds ?? null;
  if (link !== null && linkedBuilds !== null) {
    // A list from before the link can miss the build it names.
    const readSince = buildsReadAt > link.requestedAt;
    const newest = linkedBuilds.at(0);
    if (readSince || (newest !== undefined && !link.shown)) {
      setLink(readSince ? null : { ...link, shown: true });
      if (newest !== undefined) {
        selectOs(link.os);
        setOpen(true);
        setPickedId(newest.versionId);
        setPart("builds");
      }
    }
  }
  const dropLink = () => setLink(null);
  return {
    open,
    toggle: () => {
      dropLink();
      setOpen(!open);
      setPickedId(null);
      setPart("changes");
    },
    pickedId,
    pick: (versionId) => {
      dropLink();
      setPickedId(versionId);
    },
    part,
    setPart: (next) => {
      dropLink();
      setPart(next);
    },
    dropLink,
  };
}
