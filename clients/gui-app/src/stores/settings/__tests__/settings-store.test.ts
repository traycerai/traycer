import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PERMISSION,
  DEFAULT_SELECTION,
} from "@/components/home/data/landing-options";
import { DEFAULT_EPIC_NODE_ICON_COLORS } from "@/lib/artifacts/node-display";
import { DEFAULT_DIFF_VIEWER_PREFERENCES } from "@/lib/diff/diff-viewer-preferences";
import { DEFAULT_NOTIFICATION_CHIME_SOUNDS } from "@/lib/notifications/notification-chime";
import { DEFAULT_NOTIFICATION_NOTIFY } from "@/lib/notifications/notification-notify";
import {
  DEFAULT_AGENT_OFFICE_VIEW,
  DEFAULT_LINK_OPEN_SETTINGS,
  DEFAULT_TILE_PLACEMENT_SETTINGS,
  DEFAULT_WORKTREE_BRANCH_PREFIX,
  linkOpenModeForKind,
  tilePlacementForCategory,
  useSettingsStore,
  type StartPageWallpaper,
} from "@/stores/settings/settings-store";

/** Seeds localStorage with one persisted payload and rehydrates from it. */
async function rehydrateFrom(state: Record<string, unknown>): Promise<void> {
  window.localStorage.setItem(
    "traycer-gui-app:settings",
    JSON.stringify({ state, version: 1 }),
  );
  await useSettingsStore.persist.rehydrate();
}

function resetSettingsStore(): void {
  window.localStorage.clear();
  useSettingsStore.setState({
    artifactIconColorMode: "byType",
    artifactIconColors: DEFAULT_EPIC_NODE_ICON_COLORS,
    defaultPermission: DEFAULT_PERMISSION,
    defaultPermissionWasRemoved: false,
    defaultSelection: DEFAULT_SELECTION,
    defaultEditor: "vscode",
    agentOfficeDefaultView: DEFAULT_AGENT_OFFICE_VIEW,
    quoteReplyEnabled: true,
    callVoice: null,
    linkOpen: DEFAULT_LINK_OPEN_SETTINGS,
    browserDevOrigins: [],
    tilePlacement: DEFAULT_TILE_PLACEMENT_SETTINGS,
    agentTabSurfacing: "off",
    worktreeBranchPrefix: DEFAULT_WORKTREE_BRANCH_PREFIX,
    diffViewerPreferences: DEFAULT_DIFF_VIEWER_PREFERENCES,
    notificationChimeSounds: DEFAULT_NOTIFICATION_CHIME_SOUNDS,
    notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
    startPageWallpaper: null,
    showGreeting: true,
    showRecentHistory: true,
    pointerCursors: true,
    soundtrackEnabled: false,
    soundtrackPlaybackControls: false,
    soundtrackPaused: false,
    tracyEnabled: false,
  });
}

describe("useSettingsStore", () => {
  beforeEach(resetSettingsStore);
  afterEach(resetSettingsStore);

  it("initializes artifact icon colors from defaults", () => {
    expect(useSettingsStore.getState().artifactIconColorMode).toBe("byType");
    expect(useSettingsStore.getState().artifactIconColors).toEqual(
      DEFAULT_EPIC_NODE_ICON_COLORS,
    );
  });

  it.each(["supervised", "auto_accept_edits"])(
    "rehydrates a saved %s default as Auto and remembers it was removed",
    async (saved) => {
      await rehydrateFrom({ defaultPermission: saved });

      expect(useSettingsStore.getState().defaultPermission).toBe("auto");
      expect(useSettingsStore.getState().defaultPermissionWasRemoved).toBe(
        true,
      );
    },
  );

  it("rehydrates a Full access default unchanged, with nothing removed", async () => {
    await rehydrateFrom({ defaultPermission: "full_access" });

    expect(useSettingsStore.getState().defaultPermission).toBe("full_access");
    expect(useSettingsStore.getState().defaultPermissionWasRemoved).toBe(false);
  });

  it("keeps the voice chosen for calls across a reload", async () => {
    useSettingsStore.getState().setCallVoice("cedar");
    const persisted = window.localStorage.getItem("traycer-gui-app:settings");
    if (persisted === null) throw new Error("expected persisted settings");

    useSettingsStore.setState({ callVoice: null });
    window.localStorage.setItem("traycer-gui-app:settings", persisted);
    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().callVoice).toBe("cedar");
  });

  it.each([["Not A Voice"], [""], [7]])(
    "rehydrates the saved call voice %j, which no voice can be named, as the default",
    async (saved) => {
      await rehydrateFrom({ callVoice: saved });

      expect(useSettingsStore.getState().callVoice).toBeNull();
    },
  );

  it("persists and rehydrates notification chimes by event type", async () => {
    useSettingsStore
      .getState()
      .setNotificationChimeSoundForEvent("failure", "coin");
    const persisted = window.localStorage.getItem("traycer-gui-app:settings");
    expect(persisted ?? "").toContain('"failure":"coin"');

    useSettingsStore.setState({
      notificationChimeSounds: DEFAULT_NOTIFICATION_CHIME_SOUNDS,
    });
    if (persisted === null) throw new Error("expected persisted settings");
    window.localStorage.setItem("traycer-gui-app:settings", persisted);
    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().notificationChimeSounds.failure).toBe(
      "coin",
    );
  });

  it("migrates the legacy single chime to every event type", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({
        state: { notificationChimeSound: "ripple" },
        version: 1,
      }),
    );

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().notificationChimeSounds).toEqual({
      needs_action: "ripple",
      failure: "ripple",
      done: "ripple",
      info: "ripple",
    });
  });

  it("migrates the former collaboration chime lane to info", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({
        state: {
          notificationChimeSounds: {
            needs_action: "orbit",
            failure: "classic",
            done: "prism",
            collaboration: "coin",
          },
        },
        version: 1,
      }),
    );

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().notificationChimeSounds).toEqual({
      needs_action: "orbit",
      failure: "classic",
      done: "prism",
      info: "coin",
    });
  });

  it("repairs invalid persisted notification chimes independently", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({
        state: {
          notificationChimeSounds: {
            needs_action: "coin",
            failure: "classic",
            done: "airhorn",
            info: "ripple",
          },
        },
        version: 1,
      }),
    );

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().notificationChimeSounds).toEqual({
      needs_action: "coin",
      failure: "classic",
      done: DEFAULT_NOTIFICATION_CHIME_SOUNDS.done,
      info: "ripple",
    });
  });

  it("uses semantic defaults when persisted notification chimes are unusable", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({
        state: { notificationChimeSounds: "airhorn" },
        version: 1,
      }),
    );

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().notificationChimeSounds).toEqual(
      DEFAULT_NOTIFICATION_CHIME_SOUNDS,
    );
  });

  it("notifies for every kind but Info by default", () => {
    expect(useSettingsStore.getState().notificationNotify).toEqual({
      needs_action: true,
      failure: true,
      done: true,
      info: false,
    });
  });

  it("persists and rehydrates a changed Notify switch", async () => {
    useSettingsStore.getState().setNotificationNotifyForEvent("info", true);
    useSettingsStore.getState().setNotificationNotifyForEvent("failure", false);
    const persisted = window.localStorage.getItem("traycer-gui-app:settings");
    expect(persisted).not.toBeNull();
    useSettingsStore.setState({
      notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
    });
    window.localStorage.setItem("traycer-gui-app:settings", persisted ?? "");

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().notificationNotify).toEqual({
      needs_action: true,
      failure: false,
      done: true,
      info: true,
    });
  });

  it("takes the defaults when a persisted blob predates the Notify switches", async () => {
    await rehydrateFrom({ notificationChimeSounds: { failure: "classic" } });

    expect(useSettingsStore.getState().notificationNotify).toEqual(
      DEFAULT_NOTIFICATION_NOTIFY,
    );
  });

  it("takes a kind's default when its persisted switch is not a boolean, and keeps the others", async () => {
    await rehydrateFrom({
      notificationNotify: {
        needs_action: false,
        failure: "yes",
        done: 1,
        info: true,
      },
    });

    expect(useSettingsStore.getState().notificationNotify).toEqual({
      needs_action: false,
      failure: DEFAULT_NOTIFICATION_NOTIFY.failure,
      done: DEFAULT_NOTIFICATION_NOTIFY.done,
      info: true,
    });
  });

  it("takes the defaults when the persisted value is not an object", async () => {
    await rehydrateFrom({ notificationNotify: "all" });

    expect(useSettingsStore.getState().notificationNotify).toEqual(
      DEFAULT_NOTIFICATION_NOTIFY,
    );
  });

  it("defaults the agent office default view to floor", () => {
    expect(useSettingsStore.getState().agentOfficeDefaultView).toBe("floor");
  });

  it("persists and rehydrates the agent office default view for a real choice", async () => {
    useSettingsStore.getState().setAgentOfficeDefaultView("building");
    const persisted = window.localStorage.getItem("traycer-gui-app:settings");
    expect(persisted ?? "").toContain('"agentOfficeDefaultView":"building"');

    useSettingsStore.setState({ agentOfficeDefaultView: "floor" });
    if (persisted === null) throw new Error("expected persisted settings");
    window.localStorage.setItem("traycer-gui-app:settings", persisted);
    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().agentOfficeDefaultView).toBe("building");
  });

  it("repairs a non-string persisted agent office default view to floor", async () => {
    useSettingsStore.setState({ agentOfficeDefaultView: "building" });
    await rehydrateFrom({ agentOfficeDefaultView: 42 });

    expect(useSettingsStore.getState().agentOfficeDefaultView).toBe("floor");
  });

  it("repairs a persisted agent office default view naming an unregistered view to floor", async () => {
    useSettingsStore.setState({ agentOfficeDefaultView: "building" });
    // Not in OFFICE_VIEW_IDS at any build - a value a newer one wrote and this
    // one cannot plan.
    await rehydrateFrom({ agentOfficeDefaultView: "atrium" });

    expect(useSettingsStore.getState().agentOfficeDefaultView).toBe("floor");
  });

  it("normalizes a persisted agent office default view of auto to floor - the retired automatic choice reads as its cheapest reading", async () => {
    useSettingsStore.setState({ agentOfficeDefaultView: "building" });
    await rehydrateFrom({ agentOfficeDefaultView: "auto" });

    expect(useSettingsStore.getState().agentOfficeDefaultView).toBe("floor");
  });

  it.each(["towers", "city"] as const)(
    "normalizes a persisted agent office default view of %s to building - the retired view's stacked-density answer",
    async (retired) => {
      useSettingsStore.setState({ agentOfficeDefaultView: "floor" });
      await rehydrateFrom({ agentOfficeDefaultView: retired });

      expect(useSettingsStore.getState().agentOfficeDefaultView).toBe(
        "building",
      );
    },
  );

  it("keeps a valid persisted agent office default generation", async () => {
    useSettingsStore.setState({ agentOfficeDefaultViewGeneration: 0 });
    await rehydrateFrom({ agentOfficeDefaultViewGeneration: 7 });

    expect(useSettingsStore.getState().agentOfficeDefaultViewGeneration).toBe(
      7,
    );
  });

  it.each([
    ["a string", "5"],
    ["a negative number", -1],
    ["a fractional number", 1.5],
    ["NaN", Number.NaN],
  ])(
    "repairs a persisted agent office default generation that is %s to 0",
    async (_label, value) => {
      useSettingsStore.setState({ agentOfficeDefaultViewGeneration: 9 });
      await rehydrateFrom({ agentOfficeDefaultViewGeneration: value });

      expect(useSettingsStore.getState().agentOfficeDefaultViewGeneration).toBe(
        0,
      );
    },
  );

  it("rolls the agent office default view generation to a collision-free random stamp on a real change, not a per-window +1 counter (Finding 37)", () => {
    // Codex: the generation is compared by EQUALITY and rehydrates across
    // windows via storage events, so a per-window `+1` counter let two
    // windows land on the SAME next value for two DIFFERENT changes. The
    // fix rolls to `Math.floor(Math.random() * Number.MAX_SAFE_INTEGER)`
    // instead - stubbed here to a fixed draw so the new generation is an
    // exact, deterministic number to assert on rather than merely "some
    // number that isn't G+1".
    const random = vi.spyOn(Math, "random").mockReturnValue(0.25);
    try {
      useSettingsStore.setState({
        agentOfficeDefaultView: "floor",
        agentOfficeDefaultViewGeneration: 5,
      });

      useSettingsStore.getState().setAgentOfficeDefaultView("building");

      const generation =
        useSettingsStore.getState().agentOfficeDefaultViewGeneration;
      expect(generation).toBe(Math.floor(0.25 * Number.MAX_SAFE_INTEGER));
      // The distinguishing assertion: not the old `+1` counter's answer.
      expect(generation).not.toBe(6);
    } finally {
      random.mockRestore();
    }
  });

  it("does not roll the agent office default view generation when the value does not actually change (Finding 37)", () => {
    // The setter's own no-op guard (`s.agentOfficeDefaultView === value ? s
    // : {...}`) - setting the SAME value is not a "real change" and must not
    // burn a fresh stamp, collision-free or not.
    const random = vi.spyOn(Math, "random").mockReturnValue(0.9);
    try {
      useSettingsStore.setState({
        agentOfficeDefaultView: "building",
        agentOfficeDefaultViewGeneration: 42,
      });

      useSettingsStore.getState().setAgentOfficeDefaultView("building");

      expect(useSettingsStore.getState().agentOfficeDefaultViewGeneration).toBe(
        42,
      );
    } finally {
      random.mockRestore();
    }
  });

  it("updates the global artifact icon color mode", () => {
    useSettingsStore.getState().setArtifactIconColorMode("none");

    expect(useSettingsStore.getState().artifactIconColorMode).toBe("none");
  });

  it("updates one artifact icon color without replacing the rest", () => {
    useSettingsStore.getState().setArtifactIconColor("ticket", "#FF00AA");

    expect(useSettingsStore.getState().artifactIconColors).toEqual({
      ...DEFAULT_EPIC_NODE_ICON_COLORS,
      ticket: "#ff00aa",
    });
  });

  it("ignores invalid artifact icon colors", () => {
    useSettingsStore.getState().setArtifactIconColor("ticket", "violet");

    expect(useSettingsStore.getState().artifactIconColors).toEqual(
      DEFAULT_EPIC_NODE_ICON_COLORS,
    );
  });

  it("rehydrates persisted artifact icon settings via default hydration", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({
        state: {
          artifactIconColorMode: "none",
          artifactIconColors: {
            ...DEFAULT_EPIC_NODE_ICON_COLORS,
            chat: "#abcdef",
          },
        },
        version: 1,
      }),
    );

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().artifactIconColorMode).toBe("none");
    expect(useSettingsStore.getState().artifactIconColors).toEqual({
      ...DEFAULT_EPIC_NODE_ICON_COLORS,
      chat: "#abcdef",
    });
  });

  it("gives a kind the persisted icon colors predate its default colour", async () => {
    // Saved before html, canvas and file artifacts existed.
    await rehydrateFrom({
      artifactIconColors: {
        chat: "#38bdf8",
        "terminal-agent": "#22d3ee",
        spec: "#abcdef",
        ticket: "#a78bfa",
        story: "#34d399",
        review: "#fb7185",
        terminal: "#94a3b8",
      },
    });

    expect(useSettingsStore.getState().artifactIconColors).toEqual({
      ...DEFAULT_EPIC_NODE_ICON_COLORS,
      spec: "#abcdef",
    });
  });

  it("resets artifact icon colors to defaults", () => {
    useSettingsStore.getState().setArtifactIconColor("ticket", "#ff00aa");
    useSettingsStore.getState().resetArtifactIconColors();

    expect(useSettingsStore.getState().artifactIconColors).toEqual(
      DEFAULT_EPIC_NODE_ICON_COLORS,
    );
  });

  it("defaultEditor initializes to vscode", () => {
    expect(useSettingsStore.getState().defaultEditor).toBe("vscode");
  });

  it("setDefaultEditor persists a valid editor id", () => {
    useSettingsStore.getState().setDefaultEditor("cursor");

    expect(useSettingsStore.getState().defaultEditor).toBe("cursor");
  });

  it("setDefaultEditor accepts null to clear the selection", () => {
    useSettingsStore.getState().setDefaultEditor("vscode");
    useSettingsStore.getState().setDefaultEditor(null);

    expect(useSettingsStore.getState().defaultEditor).toBeNull();
  });

  it("rehydrates a persisted defaultEditor via default hydration", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({
        state: { defaultEditor: "cursor" },
        version: 1,
      }),
    );

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().defaultEditor).toBe("cursor");
  });

  it("keeps the initial defaultEditor when none is persisted", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({
        state: { artifactIconColorMode: "none" },
        version: 1,
      }),
    );

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().defaultEditor).toBe("vscode");
  });

  it("defaults quote reply on text selection to on", () => {
    expect(useSettingsStore.getState().quoteReplyEnabled).toBe(true);
  });

  it("toggles quote reply on text selection off", () => {
    useSettingsStore.getState().setQuoteReplyEnabled(false);

    expect(useSettingsStore.getState().quoteReplyEnabled).toBe(false);
  });

  it("persists the quote reply preference", () => {
    useSettingsStore.getState().setQuoteReplyEnabled(false);
    const persisted = window.localStorage.getItem("traycer-gui-app:settings");

    expect(persisted ?? "").toContain('"quoteReplyEnabled":false');
  });

  it("rehydrates the quote reply preference from persisted settings", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({
        state: { quoteReplyEnabled: false },
        version: 1,
      }),
    );

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().quoteReplyEnabled).toBe(false);
  });

  it("rehydrates old settings without quoteReplyEnabled to the default on", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({
        state: { artifactIconColorMode: "none" },
        version: 1,
      }),
    );

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().quoteReplyEnabled).toBe(true);
  });

  it("defaults link opening to in-app for every kind", () => {
    expect(useSettingsStore.getState().linkOpen).toEqual(
      DEFAULT_LINK_OPEN_SETTINGS,
    );
    expect(
      linkOpenModeForKind(useSettingsStore.getState().linkOpen, "github"),
    ).toBe("in-app");
    expect(useSettingsStore.getState().browserDevOrigins).toEqual([]);
  });

  it("defaults tile placement to per-category with a split browser", () => {
    expect(useSettingsStore.getState().tilePlacement).toEqual({
      default: "per-category",
      content: "tab",
      conversation: "tab",
      browser: "split",
      sideChat: "split",
    });
    const placement = useSettingsStore.getState().tilePlacement;
    expect(tilePlacementForCategory(placement, "content")).toBe("tab");
    expect(tilePlacementForCategory(placement, "browser")).toBe("split");
    expect(tilePlacementForCategory(placement, "side-chat")).toBe("split");
  });

  it("lets an explicit default override the per-kind and per-category rows", () => {
    expect(
      linkOpenModeForKind(
        {
          ...DEFAULT_LINK_OPEN_SETTINGS,
          default: "external",
          github: "in-app",
        },
        "github",
      ),
    ).toBe("external");
    expect(
      tilePlacementForCategory(
        {
          default: "split",
          content: "tab",
          conversation: "tab",
          browser: "pip",
          sideChat: "tab",
        },
        "browser",
      ),
    ).toBe("split");
    // A flat default answers for the side-chat row too - it is not exempt
    // from "default" the way `pip` is exempt from `alt`.
    expect(
      tilePlacementForCategory(
        {
          default: "split",
          content: "tab",
          conversation: "tab",
          browser: "pip",
          sideChat: "tab",
        },
        "side-chat",
      ),
    ).toBe("split");
  });

  it("patches link open settings and persists them", () => {
    useSettingsStore.getState().setLinkOpen({ default: "per-kind" });
    useSettingsStore.getState().setLinkOpen({ terminal: "external" });
    useSettingsStore.getState().addBrowserDevOrigin("http://localhost:5173");
    const linkOpen = useSettingsStore.getState().linkOpen;

    expect(linkOpen.default).toBe("per-kind");
    expect(linkOpen.terminal).toBe("external");
    expect(linkOpen.markdown).toBe("in-app");
    const persisted = window.localStorage.getItem("traycer-gui-app:settings");
    expect(persisted ?? "").toContain('"terminal":"external"');
    expect(persisted ?? "").toContain('"browserDevOrigins"');
  });

  it("patches tile placement settings", () => {
    useSettingsStore.getState().setTilePlacement({ browser: "pip" });

    expect(useSettingsStore.getState().tilePlacement).toEqual({
      ...DEFAULT_TILE_PLACEMENT_SETTINGS,
      browser: "pip",
    });
  });

  it("fills a missing sideChat row on a pre-row persisted blob with the default", async () => {
    await rehydrateFrom({
      tilePlacement: {
        default: "per-category",
        content: "tab",
        conversation: "tab",
        browser: "split",
      },
    });

    expect(useSettingsStore.getState().tilePlacement).toEqual({
      default: "per-category",
      content: "tab",
      conversation: "tab",
      browser: "split",
      sideChat: "split",
    });
  });

  it("repairs an invalid persisted sideChat value to the default", async () => {
    await rehydrateFrom({
      tilePlacement: {
        default: "per-category",
        content: "tab",
        conversation: "tab",
        browser: "split",
        sideChat: "pip",
      },
    });

    expect(useSettingsStore.getState().tilePlacement.sideChat).toBe("split");
  });

  it("defaults agent tab surfacing to off", () => {
    expect(useSettingsStore.getState().agentTabSurfacing).toBe("off");
  });

  it("persists the agent tab surfacing setting", () => {
    useSettingsStore.getState().setAgentTabSurfacing("surface");
    const persisted = window.localStorage.getItem("traycer-gui-app:settings");
    expect(persisted ?? "").toContain('"agentTabSurfacing":"surface"');
  });

  it("repairs an invalid persisted agent tab surfacing value to off", async () => {
    useSettingsStore.setState({ agentTabSurfacing: "surface" });
    await rehydrateFrom({ agentTabSurfacing: "explode" });

    expect(useSettingsStore.getState().agentTabSurfacing).toBe("off");
  });

  it("defaults the browser search engine to google", () => {
    expect(useSettingsStore.getState().browserSearchEngine).toBe("google");
  });

  it("falls back an invalid persisted browser search engine to google", async () => {
    useSettingsStore.setState({ browserSearchEngine: "kagi" });
    await rehydrateFrom({ browserSearchEngine: "altavista" });

    expect(useSettingsStore.getState().browserSearchEngine).toBe("google");
  });

  it("falls back a missing persisted browser search engine to google", async () => {
    useSettingsStore.setState({ browserSearchEngine: "bing" });
    await rehydrateFrom({});

    expect(useSettingsStore.getState().browserSearchEngine).toBe("google");
  });

  it("migrates the legacy pip surfacing mode to surface, leaving placement alone", async () => {
    await rehydrateFrom({ agentTabSurfacingMode: "pip" });

    expect(useSettingsStore.getState().agentTabSurfacing).toBe("surface");
    // The old key described AGENT-opened tabs; the browser placement governs
    // every browser open, so carrying `pip` across would float every link.
    expect(useSettingsStore.getState().tilePlacement).toEqual(
      DEFAULT_TILE_PLACEMENT_SETTINGS,
    );
  });

  it("migrates the legacy tile surfacing mode to surface, leaving placement alone", async () => {
    await rehydrateFrom({ agentTabSurfacingMode: "tile" });

    expect(useSettingsStore.getState().agentTabSurfacing).toBe("surface");
    expect(useSettingsStore.getState().tilePlacement).toEqual(
      DEFAULT_TILE_PLACEMENT_SETTINGS,
    );
  });

  it("keeps the legacy off surfacing mode off with default placement", async () => {
    await rehydrateFrom({ agentTabSurfacingMode: "off" });

    expect(useSettingsStore.getState().agentTabSurfacing).toBe("off");
    expect(useSettingsStore.getState().tilePlacement).toEqual(
      DEFAULT_TILE_PLACEMENT_SETTINGS,
    );
  });

  it("carries legacy link modes into the new link shape", async () => {
    await rehydrateFrom({
      browserLinkDefaultMode: "per-kind",
      terminalBrowserLinkOpenMode: "external",
      markdownBrowserLinkOpenMode: "in-app",
    });

    expect(useSettingsStore.getState().linkOpen).toEqual({
      default: "per-kind",
      markdown: "in-app",
      terminal: "external",
      github: "in-app",
      image: "in-app",
    });
  });

  it("falls back to defaults for unknown legacy link values", async () => {
    await rehydrateFrom({
      browserLinkDefaultMode: "sideways",
      terminalBrowserLinkOpenMode: "explode",
    });

    expect(useSettingsStore.getState().linkOpen).toEqual(
      DEFAULT_LINK_OPEN_SETTINGS,
    );
  });

  it("drops the legacy keys from the next persisted write", async () => {
    await rehydrateFrom({
      agentTabSurfacingMode: "pip",
      browserLinkDefaultMode: "per-kind",
      terminalBrowserLinkOpenMode: "external",
      markdownBrowserLinkOpenMode: "in-app",
    });
    useSettingsStore.getState().setAgentTabSurfacing("off");
    const persisted =
      window.localStorage.getItem("traycer-gui-app:settings") ?? "";

    expect(persisted).not.toContain("agentTabSurfacingMode");
    expect(persisted).not.toContain("browserLinkDefaultMode");
    expect(persisted).not.toContain("BrowserLinkOpenMode");
    expect(persisted).toContain('"linkOpen"');
    expect(persisted).toContain('"tilePlacement"');
  });

  it("dedupes, trims, and removes detected browser dev origins", () => {
    for (let index = 0; index < 52; index += 1) {
      useSettingsStore
        .getState()
        .addBrowserDevOrigin(`http://localhost:${5100 + index}`);
    }
    useSettingsStore.getState().addBrowserDevOrigin("http://localhost:5151");

    const origins = useSettingsStore.getState().browserDevOrigins;
    expect(origins).toHaveLength(50);
    expect(origins[0]).toBe("http://localhost:5102");
    expect(origins.at(-1)).toBe("http://localhost:5151");

    useSettingsStore.getState().removeBrowserDevOrigin("http://localhost:5151");

    expect(useSettingsStore.getState().browserDevOrigins).not.toContain(
      "http://localhost:5151",
    );
  });

  it("defaults new chats to full access permissions", () => {
    expect(useSettingsStore.getState().defaultPermission).toBe("full_access");
  });

  it("initializes diff viewer preferences to the shared defaults", () => {
    expect(useSettingsStore.getState().diffViewerPreferences).toEqual({
      mode: "split",
      wordWrap: false,
      ignoreWhitespace: false,
      backgrounds: true,
      lineNumbers: true,
      indicatorStyle: "bars",
    });
  });

  it("replaces diff viewer preferences through the setter", () => {
    useSettingsStore.getState().setDiffViewerPreferences({
      mode: "unified",
      wordWrap: true,
      ignoreWhitespace: true,
      backgrounds: false,
      lineNumbers: false,
      indicatorStyle: "classic",
    });

    expect(useSettingsStore.getState().diffViewerPreferences).toEqual({
      mode: "unified",
      wordWrap: true,
      ignoreWhitespace: true,
      backgrounds: false,
      lineNumbers: false,
      indicatorStyle: "classic",
    });
  });

  it("patches diff viewer preferences against the latest store state", () => {
    useSettingsStore.getState().patchDiffViewerPreferences({ wordWrap: true });
    useSettingsStore
      .getState()
      .patchDiffViewerPreferences({ ignoreWhitespace: true });

    expect(useSettingsStore.getState().diffViewerPreferences).toEqual({
      ...DEFAULT_DIFF_VIEWER_PREFERENCES,
      wordWrap: true,
      ignoreWhitespace: true,
    });
  });

  it("persists diff viewer preferences", () => {
    useSettingsStore.getState().setDiffViewerPreferences({
      ...DEFAULT_DIFF_VIEWER_PREFERENCES,
      mode: "unified",
      ignoreWhitespace: true,
    });
    const persisted = window.localStorage.getItem("traycer-gui-app:settings");

    expect(persisted ?? "").toContain('"mode":"unified"');
    expect(persisted ?? "").toContain('"ignoreWhitespace":true');
  });

  it("rehydrates valid persisted diff viewer preferences", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({
        state: {
          diffViewerPreferences: {
            mode: "unified",
            wordWrap: true,
            ignoreWhitespace: true,
            backgrounds: false,
            lineNumbers: false,
            indicatorStyle: "none",
          },
        },
        version: 1,
      }),
    );

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().diffViewerPreferences).toEqual({
      mode: "unified",
      wordWrap: true,
      ignoreWhitespace: true,
      backgrounds: false,
      lineNumbers: false,
      indicatorStyle: "none",
    });
  });

  it("defaults the worktree branch prefix to traycer/", () => {
    expect(useSettingsStore.getState().worktreeBranchPrefix).toBe(
      DEFAULT_WORKTREE_BRANCH_PREFIX,
    );
    expect(DEFAULT_WORKTREE_BRANCH_PREFIX).toBe("traycer/");
  });

  it("updates the worktree branch prefix via the setter", () => {
    useSettingsStore.getState().setWorktreeBranchPrefix("feat-");

    expect(useSettingsStore.getState().worktreeBranchPrefix).toBe("feat-");
  });

  it("accepts an empty worktree branch prefix (no prefix)", () => {
    useSettingsStore.getState().setWorktreeBranchPrefix("");

    expect(useSettingsStore.getState().worktreeBranchPrefix).toBe("");
  });

  it("persists the worktree branch prefix", () => {
    useSettingsStore.getState().setWorktreeBranchPrefix("anurag/");
    const persisted = window.localStorage.getItem("traycer-gui-app:settings");

    expect(persisted ?? "").toContain('"worktreeBranchPrefix":"anurag/"');
  });

  it("rehydrates a persisted worktree branch prefix", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({
        state: { worktreeBranchPrefix: "feat-" },
        version: 1,
      }),
    );

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().worktreeBranchPrefix).toBe("feat-");
  });

  it("rehydrates an invalid persisted worktree branch prefix to the default", async () => {
    // Leading-dash and control-char values must not rehydrate verbatim.
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({
        state: { worktreeBranchPrefix: "-wip/" },
        version: 1,
      }),
    );

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().worktreeBranchPrefix).toBe(
      DEFAULT_WORKTREE_BRANCH_PREFIX,
    );
  });

  it("rehydrates a control-character worktree branch prefix to the default", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({
        state: { worktreeBranchPrefix: "a\x01b" },
        version: 1,
      }),
    );

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().worktreeBranchPrefix).toBe(
      DEFAULT_WORKTREE_BRANCH_PREFIX,
    );
  });

  it("rehydrates a non-string worktree branch prefix to the default", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({
        state: { worktreeBranchPrefix: 42 },
        version: 1,
      }),
    );

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().worktreeBranchPrefix).toBe(
      DEFAULT_WORKTREE_BRANCH_PREFIX,
    );
  });

  it("rehydrates a null worktree branch prefix to the default", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({
        state: { worktreeBranchPrefix: null },
        version: 1,
      }),
    );

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().worktreeBranchPrefix).toBe(
      DEFAULT_WORKTREE_BRANCH_PREFIX,
    );
  });

  it("still shallow-merges unrelated persisted fields through the custom merge", async () => {
    // Custom merge only special-cases worktreeBranchPrefix; other fields must
    // still rehydrate via the normal shallow spread path.
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({
        state: {
          worktreeBranchPrefix: "feat-",
          quoteReplyEnabled: false,
        },
        version: 1,
      }),
    );

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().worktreeBranchPrefix).toBe("feat-");
    expect(useSettingsStore.getState().quoteReplyEnabled).toBe(false);
  });

  it("rehydrates old settings without worktreeBranchPrefix to the default", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({
        state: { artifactIconColorMode: "none" },
        version: 1,
      }),
    );

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().worktreeBranchPrefix).toBe(
      DEFAULT_WORKTREE_BRANCH_PREFIX,
    );
  });

  it("gives a default selection saved before profiles existed a null profileId", async () => {
    // The exact blob a real install holds: nothing writes `defaultSelection`
    // after first launch, so it never gained the `profileId` key.
    await rehydrateFrom({
      defaultSelection: { harnessId: "codex", modelSlug: "" },
    });

    expect(useSettingsStore.getState().defaultSelection).toEqual({
      harnessId: "codex",
      modelSlug: "",
      profileId: null,
    });
  });

  it("keeps the profile a persisted default selection names", async () => {
    await rehydrateFrom({
      defaultSelection: {
        harnessId: "claude",
        modelSlug: "model-a",
        profileId: "profile-1",
      },
    });

    expect(useSettingsStore.getState().defaultSelection).toEqual({
      harnessId: "claude",
      modelSlug: "model-a",
      profileId: "profile-1",
    });
  });

  it("falls back to the default selection when the persisted one names no known harness", async () => {
    await rehydrateFrom({
      defaultSelection: { harnessId: "not-a-harness", modelSlug: "x" },
    });

    expect(useSettingsStore.getState().defaultSelection).toEqual(
      DEFAULT_SELECTION,
    );
  });

  it("defaults the start-page wallpaper to null and greeting/history to shown", () => {
    expect(useSettingsStore.getState().startPageWallpaper).toBeNull();
    expect(useSettingsStore.getState().showGreeting).toBe(true);
    expect(useSettingsStore.getState().showRecentHistory).toBe(true);
  });

  it("persists and rehydrates a start-page wallpaper set via the setter", async () => {
    const wallpaper = {
      style: "dither",
      intensity: 0.8,
      tintWithAccent: false,
      name: "wallpaper.png",
      curatedId: null,
    } satisfies StartPageWallpaper;
    useSettingsStore.getState().setStartPageWallpaper(wallpaper);
    const persisted = window.localStorage.getItem("traycer-gui-app:settings");
    if (persisted === null) throw new Error("expected persisted settings");
    const parsedPersisted: unknown = JSON.parse(persisted);
    expect(
      (parsedPersisted as { state: { startPageWallpaper: unknown } }).state
        .startPageWallpaper,
    ).toEqual(wallpaper);

    useSettingsStore.setState({ startPageWallpaper: null });
    // `setState` writes through the persist middleware too, so it just
    // clobbered `persisted` in storage with the reset value - restore the
    // captured JSON before rehydrating, or rehydrate only re-reads the
    // clobbered `null`.
    window.localStorage.setItem("traycer-gui-app:settings", persisted);
    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().startPageWallpaper).toEqual(wallpaper);
  });

  it("persists and rehydrates showGreeting/showRecentHistory independently via their setters", async () => {
    useSettingsStore.getState().setShowGreeting(true);
    useSettingsStore.getState().setShowRecentHistory(false);
    const persisted = window.localStorage.getItem("traycer-gui-app:settings");
    if (persisted === null) throw new Error("expected persisted settings");
    const parsedPersisted: unknown = JSON.parse(persisted);
    expect(
      (
        parsedPersisted as {
          state: { showGreeting: unknown; showRecentHistory: unknown };
        }
      ).state,
    ).toEqual(
      expect.objectContaining({
        showGreeting: true,
        showRecentHistory: false,
      }),
    );

    useSettingsStore.setState({ showGreeting: false, showRecentHistory: true });
    // `setState` writes through the persist middleware too, clobbering the
    // just-captured storage with the reset values - restore it before
    // rehydrating.
    window.localStorage.setItem("traycer-gui-app:settings", persisted);
    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().showGreeting).toBe(true);
    expect(useSettingsStore.getState().showRecentHistory).toBe(false);
  });

  it("rehydrates a persisted wallpaper with an unknown style to null", async () => {
    await rehydrateFrom({ startPageWallpaper: { style: "mosaic" } });

    expect(useSettingsStore.getState().startPageWallpaper).toBeNull();
  });

  it("repairs an out-of-range persisted intensity to the default, keeping the style", async () => {
    await rehydrateFrom({
      startPageWallpaper: { style: "grain", intensity: 42 },
    });

    expect(useSettingsStore.getState().startPageWallpaper).toEqual({
      style: "grain",
      intensity: 0.6,
      tintWithAccent: true,
      name: null,
      curatedId: null,
    });
  });

  it("defaults a persisted wallpaper with no tint flag to tinting with the accent", async () => {
    await rehydrateFrom({
      startPageWallpaper: { style: "dither", intensity: 0.5 },
    });

    expect(useSettingsStore.getState().startPageWallpaper).toEqual({
      style: "dither",
      intensity: 0.5,
      tintWithAccent: true,
      name: null,
      curatedId: null,
    });
  });

  it("rehydrates old settings without the appearance fields to their defaults", async () => {
    await rehydrateFrom({ artifactIconColorMode: "none" });

    expect(useSettingsStore.getState().startPageWallpaper).toBeNull();
    expect(useSettingsStore.getState().showGreeting).toBe(true);
    expect(useSettingsStore.getState().showRecentHistory).toBe(true);
  });

  it("rehydrates a persisted wallpaper with no curatedId to null", async () => {
    await rehydrateFrom({
      startPageWallpaper: { style: "photo", name: "custom.png" },
    });

    expect(
      useSettingsStore.getState().startPageWallpaper?.curatedId,
    ).toBeNull();
  });

  it("caps a persisted curatedId over 64 characters", async () => {
    const longId = "a".repeat(100);
    await rehydrateFrom({
      startPageWallpaper: { style: "photo", curatedId: longId },
    });

    expect(useSettingsStore.getState().startPageWallpaper?.curatedId).toBe(
      "a".repeat(64),
    );
  });

  it("rehydrates a non-string persisted curatedId to null", async () => {
    await rehydrateFrom({
      startPageWallpaper: { style: "photo", curatedId: 42 },
    });

    expect(
      useSettingsStore.getState().startPageWallpaper?.curatedId,
    ).toBeNull();
  });

  it("picks up another window's settings write via the cross-window storage listener", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({ state: { pointerCursors: false }, version: 1 }),
    );

    window.dispatchEvent(
      new StorageEvent("storage", { key: "traycer-gui-app:settings" }),
    );
    // The listener's rehydrate is fire-and-forget (`void ... rehydrate()`).
    await Promise.resolve();
    await Promise.resolve();

    expect(useSettingsStore.getState().pointerCursors).toBe(false);
  });

  it("treats a storage event with a null key (localStorage.clear()) as a rehydrate signal too", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({ state: { pointerCursors: false }, version: 1 }),
    );

    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    await Promise.resolve();
    await Promise.resolve();

    expect(useSettingsStore.getState().pointerCursors).toBe(false);
  });

  it("ignores a storage event for an unrelated key", async () => {
    useSettingsStore.getState().setPointerCursors(false);
    window.localStorage.setItem(
      "traycer-gui-app:settings",
      JSON.stringify({ state: { pointerCursors: true }, version: 1 }),
    );

    window.dispatchEvent(
      new StorageEvent("storage", { key: "some-other-app:settings" }),
    );
    await Promise.resolve();
    await Promise.resolve();

    // Still false: the mismatched-key event must not have triggered a rehydrate.
    expect(useSettingsStore.getState().pointerCursors).toBe(false);
  });
});

describe("the Tracy switch", () => {
  beforeEach(resetSettingsStore);
  afterEach(resetSettingsStore);

  it("starts off and keeps the choice through a restart", async () => {
    expect(useSettingsStore.getInitialState().tracyEnabled).toBe(false);
    useSettingsStore.getState().setTracyEnabled(true);
    const stored = window.localStorage.getItem("traycer-gui-app:settings");
    useSettingsStore.setState(useSettingsStore.getInitialState(), true);
    if (stored === null) throw new Error("settings were not persisted");
    window.localStorage.setItem("traycer-gui-app:settings", stored);

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState().tracyEnabled).toBe(true);
  });

  it.each([
    ["a string", "true"],
    ["a number", 1],
  ])("reads a persisted choice of %s as off", async (_label, stored) => {
    useSettingsStore.setState({ tracyEnabled: true });
    await rehydrateFrom({ tracyEnabled: stored });
    expect(useSettingsStore.getState().tracyEnabled).toBe(false);
  });
});

describe("soundtrack settings", () => {
  beforeEach(resetSettingsStore);
  afterEach(resetSettingsStore);

  it("round-trips the wish, the director and the volume through storage", async () => {
    const settings = useSettingsStore.getState();
    settings.setSoundtrackEnabled(true);
    settings.setSoundtrackDirector("rules");
    settings.setSoundtrackVolume(0.7);
    const stored = window.localStorage.getItem("traycer-gui-app:settings");
    useSettingsStore.setState(useSettingsStore.getInitialState(), true);
    expect(useSettingsStore.getState().soundtrackEnabled).toBe(false);
    if (stored !== null) {
      window.localStorage.setItem("traycer-gui-app:settings", stored);
    }

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState()).toMatchObject({
      soundtrackEnabled: true,
      soundtrackDirector: "rules",
      soundtrackVolume: 0.7,
    });
  });

  it("falls back to the default director for one it does not know", async () => {
    await rehydrateFrom({ soundtrackDirector: "jazz" });
    expect(useSettingsStore.getState().soundtrackDirector).toBe("static");
  });

  it.each([
    ["above range", 7, 1],
    ["below range", -3, 0],
  ])("clamps a persisted volume %s", async (_label, stored, expected) => {
    await rehydrateFrom({ soundtrackVolume: stored });
    expect(useSettingsStore.getState().soundtrackVolume).toBe(expected);
  });

  it.each([
    ["a string", "loud"],
    ["NaN", Number.NaN],
  ])(
    "reads a persisted volume of %s as the initial one",
    async (_l, stored) => {
      await rehydrateFrom({ soundtrackVolume: stored });
      expect(useSettingsStore.getState().soundtrackVolume).toBe(0.5);
    },
  );

  it.each([
    ["a string", "true"],
    ["a number", 1],
  ])("reads a persisted wish of %s as off", async (_label, stored) => {
    useSettingsStore.setState({ soundtrackEnabled: true });
    await rehydrateFrom({ soundtrackEnabled: stored });
    expect(useSettingsStore.getState().soundtrackEnabled).toBe(false);
  });

  it("clamps a volume set in the app", () => {
    useSettingsStore.getState().setSoundtrackVolume(4);
    expect(useSettingsStore.getState().soundtrackVolume).toBe(1);
  });

  it("starts with the playback controls off and the music not paused", () => {
    expect(useSettingsStore.getInitialState()).toMatchObject({
      soundtrackPlaybackControls: false,
      soundtrackPaused: false,
    });
  });

  it("round-trips the playback controls and the pause through storage", async () => {
    const settings = useSettingsStore.getState();
    settings.setSoundtrackPlaybackControls(true);
    settings.setSoundtrackPaused(true);
    const stored = window.localStorage.getItem("traycer-gui-app:settings");
    useSettingsStore.setState(useSettingsStore.getInitialState(), true);
    if (stored !== null) {
      window.localStorage.setItem("traycer-gui-app:settings", stored);
    }

    await useSettingsStore.persist.rehydrate();

    expect(useSettingsStore.getState()).toMatchObject({
      soundtrackPlaybackControls: true,
      soundtrackPaused: true,
    });
  });

  it("reads a stored pause as not paused when the playback controls are off", async () => {
    await rehydrateFrom({
      soundtrackPlaybackControls: false,
      soundtrackPaused: true,
    });
    expect(useSettingsStore.getState().soundtrackPaused).toBe(false);

    await rehydrateFrom({ soundtrackPaused: true });
    expect(useSettingsStore.getState().soundtrackPaused).toBe(false);
  });

  it.each(["soundtrackPlaybackControls", "soundtrackPaused"] as const)(
    "reads a persisted %s that is not a boolean as off",
    async (key) => {
      useSettingsStore.setState({ [key]: true });
      await rehydrateFrom({ soundtrackPlaybackControls: true, [key]: "true" });
      expect(useSettingsStore.getState()[key]).toBe(false);
    },
  );

  it("clears a pause when Music is turned on, and keeps it when Music is turned off", () => {
    useSettingsStore.setState({
      soundtrackEnabled: true,
      soundtrackPaused: true,
    });
    useSettingsStore.getState().setSoundtrackEnabled(false);
    expect(useSettingsStore.getState().soundtrackPaused).toBe(true);

    useSettingsStore.getState().setSoundtrackEnabled(true);
    expect(useSettingsStore.getState().soundtrackPaused).toBe(false);
  });

  it("clears a pause when the playback controls are turned off, and keeps it when they are turned on", () => {
    useSettingsStore.setState({
      soundtrackPlaybackControls: false,
      soundtrackPaused: true,
    });
    useSettingsStore.getState().setSoundtrackPlaybackControls(true);
    expect(useSettingsStore.getState().soundtrackPaused).toBe(true);

    useSettingsStore.getState().setSoundtrackPlaybackControls(false);
    expect(useSettingsStore.getState().soundtrackPaused).toBe(false);
  });
});
