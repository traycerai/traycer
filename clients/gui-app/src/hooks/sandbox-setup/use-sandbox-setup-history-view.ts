import { useState } from "react";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import type { SandboxSetupOs } from "@/components/sandbox-setup/sandbox-setup-account";
import type { PlatformSetupSettings } from "@/components/sandbox-setup/sandbox-setup-platforms";
import { useWriteSlot } from "@/hooks/use-write-slot";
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
  /**
   * Sends one "Use this version" at a time. `send` answers with the id of the
   * version it saved, or null where nothing was sent.
   */
  readonly goBack: (
    build: SandboxSetupBuild,
    send: () => Promise<string | null>,
  ) => void;
  /** The build a press went back to, until the version it saved is listed. */
  readonly goingBackTo: string | null;
}

/** When the answers on screen were read. */
export interface SandboxSetupReadTimes {
  readonly settings: Readonly<Record<SandboxSetupOs, number>>;
  readonly builds: number;
}

/** The version going back to `from` saved, until History lists it. */
interface SavedAgain {
  readonly from: SandboxSetupBuild;
  readonly versionId: string;
  readonly settledAt: number;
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
 * One "Use this version", from its press until the settings list the version it
 * saved, which `onListed` is told of during render. A settings read that
 * answered since without that version ends it too.
 */
function useGoingBack(
  platforms: readonly PlatformSetupSettings[],
  settingsReadAt: SandboxSetupReadTimes["settings"],
  onListed: (from: SandboxSetupBuild, versionId: string) => void,
) {
  const slot = useWriteSlot<string>();
  const [savedAgain, setSavedAgain] = useState<SavedAgain | null>(null);
  if (savedAgain !== null) {
    const { from, versionId, settledAt } = savedAgain;
    const listed = platforms.some(
      ({ target, settings }) =>
        target.os === from.os &&
        settings.history.some((saved) => saved.versionId === versionId),
    );
    if (listed || settingsReadAt[from.os] > settledAt) setSavedAgain(null);
    if (listed) onListed(from, versionId);
  }
  return {
    buildId: slot.holder ?? savedAgain?.from.buildId ?? null,
    /** False while an earlier press is still out. */
    start: (from: SandboxSetupBuild, send: () => Promise<string | null>) => {
      const release = slot.take(from.buildId);
      if (release === null) return false;
      void send()
        .then((versionId) => {
          if (versionId !== null)
            setSavedAgain({ from, versionId, settledAt: Date.now() });
        })
        .catch(() => undefined)
        .finally(release);
      return true;
    },
  };
}

/** What the Setup tab's History shows, moved by a link to a build. */
export function useSandboxSetupHistoryView(
  platforms: readonly PlatformSetupSettings[],
  readAt: SandboxSetupReadTimes,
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
    const readSince = readAt.builds > link.requestedAt;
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
  const goingBack = useGoingBack(
    platforms,
    readAt.settings,
    (from, versionId) => {
      // A person who has turned to another version stays there.
      if (pickedId === from.versionId) setPickedId(versionId);
    },
  );
  const dropLink = () => setLink(null);
  const pick = (versionId: string | null) => {
    dropLink();
    setPickedId(versionId);
  };
  return {
    open,
    toggle: () => {
      dropLink();
      setOpen(!open);
      setPickedId(null);
      setPart("changes");
    },
    pickedId,
    pick,
    part,
    setPart: (next) => {
      dropLink();
      setPart(next);
    },
    dropLink,
    goBack: (build, send) => {
      if (goingBack.start(build, send)) pick(build.versionId);
    },
    goingBackTo: goingBack.buildId,
  };
}
