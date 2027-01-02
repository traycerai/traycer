import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";
import type { SettingsAvailabilityContext } from "@/lib/settings/settings-availability";
import { searchSettings } from "@/lib/settings-search/settings-search";
import { setWebApp } from "@/lib/mobile-app";

const soundtrackOfferedMock = vi.hoisted(() => ({ value: true }));

vi.mock("@/lib/soundtrack/manifest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/soundtrack/manifest")>()),
  soundtrackOffered: () => soundtrackOfferedMock.value,
}));

beforeEach(() => {
  soundtrackOfferedMock.value = true;
});

/** A desktop zoom bridge: only its shape is read by the availability gate. */
const DESKTOP_ZOOM = {
  ladder: [90, 100, 110],
  get: () => Promise.resolve(100),
  set: (percent: number) => Promise.resolve(percent),
  stepIn: () => Promise.resolve(110),
  stepOut: () => Promise.resolve(90),
  reset: () => Promise.resolve(100),
  onChange: () => ({ dispose: () => undefined }),
};

const FAKE_RUNNER_HOST = createFakeRunnerHost({});

/**
 * The Electron desktop app: every desktop bridge carried on the runner host,
 * not the mobile bundle. The feature-settings bridge is left out so the one
 * case about it can add it and show the difference.
 */
const DESKTOP: SettingsAvailabilityContext = {
  runnerHost: Object.assign(
    createFakeRunnerHost({
      browserView: new FakeBrowserViewBridge(undefined),
      zoom: DESKTOP_ZOOM,
      notifications: {
        ...FAKE_RUNNER_HOST.notifications,
        systemSettings: { open: () => Promise.resolve() },
      },
    }),
    { power: { setSleepBlocked: () => Promise.resolve() } },
  ),
  featureSettings: null,
  mobileApp: false,
  webApp: false,
  phoneLayout: false,
  soundtrackOffered: false,
  soundtrackRecordingOffered: false,
  soundtrackOn: false,
  tracyOn: false,
};

/** The installed mobile app: no desktop bridges, push permission present. */
const MOBILE: SettingsAvailabilityContext = {
  runnerHost: createFakeRunnerHost({
    pushPermission: {
      get: () => Promise.resolve("granted"),
      getRegistrationState: () => "registered",
      retryRegistration: () => Promise.resolve(),
      request: () => Promise.resolve("granted"),
      openSettings: () => Promise.resolve(),
      getMutedSeverities: (_userId) => Promise.resolve([]),
      setMutedSeverities: (_userId, _set) => Promise.resolve(),
      onChange: () => ({ dispose: () => undefined }),
    },
  }),
  featureSettings: null,
  mobileApp: true,
  webApp: false,
  phoneLayout: true,
  soundtrackOffered: false,
  soundtrackRecordingOffered: false,
  soundtrackOn: false,
  tracyOn: false,
};

/** A desktop feature-settings bridge: only its presence gates Experimental. */
const FEATURE_SETTINGS = {
  get: () => Promise.resolve({ agentFeedback: true }),
  setAgentFeedbackEnabled: (enabled: boolean) =>
    Promise.resolve({ agentFeedback: enabled }),
};

/** The labels a query returns, in rank order. */
function labelsFor(
  query: string,
  context: SettingsAvailabilityContext,
): ReadonlyArray<string> {
  return searchSettings(query, context).map((result) => result.entry.label);
}

/** The first result's page + anchor — what a click would actually do. */
function landingFor(
  query: string,
  context: SettingsAvailabilityContext,
): string {
  const results = searchSettings(query, context);
  if (results.length === 0) return "<no results>";
  const first = results[0];
  return `${first.entry.section}#${first.entry.anchor ?? "<top>"}`;
}

/** The layout regions a query offers. A region result acts on one of these. */
function regionsFor(
  query: string,
  context: SettingsAvailabilityContext,
): ReadonlyArray<string> {
  return searchSettings(query, context).flatMap((result) => {
    const region = result.entry.region;
    return typeof region === "string" ? [region] : [];
  });
}

describe("settings search", () => {
  it("returns nothing for a query that asks for nothing", () => {
    // Not "everything": the caller renders its ordinary section list in this
    // state, and a blank query is not a search with a hundred equal answers.
    expect(searchSettings("", DESKTOP)).toEqual([]);
    expect(searchSettings("   ", DESKTOP)).toEqual([]);
  });

  it("finds both bot questions by the words of the box that switches them off", () => {
    for (const query of ["don't ask again", "ask before"]) {
      expect(labelsFor(query, DESKTOP), query).toEqual(
        expect.arrayContaining([
          "Ask before archiving a bot",
          "Ask before deleting a bot",
        ]),
      );
    }
  });

  it("describes the Variables and shells page by what Personal shares", () => {
    const shell = searchSettings("Variables and shells", DESKTOP).find(
      (result) =>
        result.entry.section === "shell" && result.entry.anchor === null,
    );
    expect(shell?.entry.description).toBe(
      "Plain values every computer and sandbox running Personal gets, and the shell agents run in.",
    );
  });

  it("finds a row by its exact name", () => {
    expect(labelsFor("panel animations", DESKTOP)[0]).toBe("Panel animations");
  });

  it.each(["default view", "detailed", "focused"])(
    "finds Default chat view with %s",
    (query) => {
      expect(labelsFor(query, DESKTOP)).toContain("Default chat view");
    },
  );

  it("tolerates a typo", () => {
    expect(labelsFor("minmap", DESKTOP)[0]).toBe("Minimap");
    expect(labelsFor("typograpy", DESKTOP)).toContain("Text and size");
  });

  it("finds a setting by a word its label does not contain", () => {
    // "dark mode" is the page's vocabulary, not a row's, so it lands on the page.
    expect(landingFor("dark mode", DESKTOP)).toBe("appearance#<top>");
    expect(landingFor("caffeinate", DESKTOP)).toBe(
      "general#general-prevent-sleep",
    );
    expect(labelsFor("dictation", DESKTOP)).toContain("Voice input");
    // Voice for calls is drawn only while voices are offered, so its words
    // land on its group.
    expect(labelsFor("speaker", DESKTOP)).toContain("Messages & composer");
    expect(labelsFor("proxy", DESKTOP)).toContain("Variables & shells");
  });

  it.each([
    "buttons by the task title",
    "dashboard",
    "clean up worktrees",
    "pin",
  ])("finds the task title's buttons with %s", (query) => {
    expect(labelsFor(query, DESKTOP)).toContain("Buttons by the task title");
    expect(labelsFor(query, MOBILE)).not.toContain("Buttons by the task title");
  });

  it("reaches Start a task and the download card on Getting started", () => {
    expect(landingFor("start a task", DESKTOP)).toBe(
      "getting-started#getting-started-start-task",
    );
    expect(landingFor("another computer", DESKTOP)).toBe(
      "getting-started#getting-started-install",
    );
  });

  it("finds no Notifications page: the host's notification hooks are gone with it", () => {
    for (const query of [
      "inbox",
      "notification hooks",
      "webhook",
      "script",
      "automation",
    ]) {
      for (const context of [DESKTOP, MOBILE]) {
        expect(
          searchSettings(query, context).map((result) => result.entry.section),
          query,
        ).not.toContain("notifications");
      }
    }
  });

  it("reaches a bespoke page through the vocabulary it is really about", () => {
    // Providers and Worktrees have no indexable rows — they are per-provider
    // and per-worktree at runtime — so their reachability IS their keywords.
    expect(labelsFor("mcp", DESKTOP)).toContain("Connectors");
    expect(labelsFor("api key", DESKTOP)).toContain("API key");
    expect(labelsFor("rate limit", DESKTOP)).toContain("Profiles & limits");
  });

  it.each(["archived", "idle"])(
    "reaches the Storage page for %s, which its two groups and their When rows fold into",
    (query) => {
      const storage = searchSettings(query, DESKTOP).filter(
        (result) => result.entry.section === "storage",
      );
      expect(storage.map((result) => result.entry.label)).toEqual(["Storage"]);
      expect(storage[0]?.entry.anchor).toBeNull();
    },
  );

  it("reaches the Appearance diff viewer rows by their own vocabulary", () => {
    expect(landingFor("line numbers", DESKTOP)).toBe(
      "appearance#appearance-diff-line-numbers",
    );
    expect(labelsFor("gutter", DESKTOP)).toContain("Gutter marks");
  });

  it("prefers the specific row over the group that contains it", () => {
    // "Terminal cursor" is a row inside the "Terminal" group. The row is what
    // someone typing the full name means to change.
    const results = searchSettings("terminal cursor", DESKTOP);
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].entry.kind).toBe("setting");
    expect(results[0].entry.anchor).toBe("appearance-terminal-cursor");
  });

  it("lands each Permissions query on the tab or row it is about", () => {
    // "judge" is also in Providers' keywords ("auto mode judge"), so this pins
    // that the Permissions tab still outranks it.
    expect(landingFor("default permission", DESKTOP)).toBe(
      "permissions#permissions-default-permission-mode",
    );
    expect(landingFor("judge", DESKTOP)).toBe(
      "permissions#permissions-tab-judge",
    );
    expect(landingFor("policy", DESKTOP)).toBe(
      "permissions#permissions-tab-rules",
    );
    expect(landingFor("allow rule", DESKTOP)).toBe(
      "permissions#permissions-tab-rules",
    );
    expect(landingFor("activity", DESKTOP)).toBe(
      "permissions#permissions-tab-activity",
    );
  });

  it("lands built-in reviewer vocabulary on Providers and keeps auto mode judge on the Judge tab", () => {
    expect(landingFor("built-in reviewer", DESKTOP)).toBe("providers#<top>");
    expect(landingFor("own classifier", DESKTOP)).toBe("providers#<top>");
    expect(landingFor("claude code", DESKTOP)).toBe("providers#<top>");
    expect(landingFor("auto mode judge", DESKTOP)).toBe(
      "permissions#permissions-tab-judge",
    );
  });

  it("still lets a page win on its own name", () => {
    // The kind nudge is small on purpose — it decides near-ties, it does not
    // outrank an exact match on a page's own name.
    expect(labelsFor("keybindings", DESKTOP)[0]).toBe("Keybindings");
    expect(labelsFor("opening behavior", DESKTOP)[0]).toBe("Opening behavior");
  });

  it("distinguishes the two pages that share a name by their scope", () => {
    // Host Diagnostics retired into the host's Diagnostics tab, so a section
    // result for "diagnostics" is only the Application page. The host tab is
    // a group on Hosts, not a second page.
    const scopes = searchSettings("diagnostics", DESKTOP)
      .filter((result) => result.entry.kind === "section")
      .map((result) => result.scopeLabel);
    expect(scopes).toEqual(["Application"]);
  });

  it("labels each regrouped page with the scope the sidebar files it under", () => {
    // The scope label is read off the section's group, so a page that moves
    // group has to move its label with it. A page result is the section-kind
    // entry whose label is the page's own name.
    const pageScopeFor = (
      query: string,
      section: string,
      label: string,
    ): string | undefined =>
      searchSettings(query, DESKTOP).find(
        (result) =>
          result.entry.kind === "section" &&
          result.entry.section === section &&
          result.entry.label === label,
      )?.scopeLabel;

    for (const [query, section, label] of [
      ["Model routing", "fallback", "Model routing"],
      ["Variables & shells", "shell", "Variables & shells"],
      ["Agents", "agents", "Agents"],
      ["Secrets", "secrets", "Secrets"],
      ["Connectors", "mcp-servers", "Connectors"],
      ["Providers", "providers", "Providers"],
      ["Permissions", "permissions", "Permissions"],
      ["Message review", "message-review", "Message review"],
      ["Sandboxes", "sandboxes", "Sandboxes"],
      ["Members", "members", "Members"],
      ["Worktrees", "worktrees", "Worktrees"],
      ["Usage", "usage", "Usage"],
    ] as const) {
      expect(pageScopeFor(query, section, label), query).toBe("Environment");
    }
    expect(pageScopeFor("Billing", "credits", "Billing")).toBe("Environment");
    expect(landingsFor("Worktrees", DESKTOP)).not.toContain(
      "host#host-overview-tab-worktrees",
    );
  });

  it("leads a search for skills to the Skills page under Environment", () => {
    const page = searchSettings("skills", DESKTOP).find(
      (result) =>
        result.entry.kind === "section" &&
        result.entry.section === "skills" &&
        result.entry.label === "Skills",
    );

    expect(page?.scopeLabel).toBe("Environment");
  });

  it("finds the Members page when searching for the viewer role", () => {
    const members = searchSettings("viewer", DESKTOP).find(
      (result) =>
        result.entry.kind === "section" &&
        result.entry.section === "members" &&
        result.entry.anchor === null,
    );

    expect(members?.entry.label).toBe("Members");
  });

  it("opens Browser agent access on the Permissions Browser tab, and Secrets on its own words", () => {
    expect(landingFor("browser agent access", DESKTOP)).toBe(
      "permissions#permissions-tab-browser",
    );
    expect(landingFor("secrets", DESKTOP)).toBe("secrets#<top>");
  });

  it("opens Connectors on its own words, and Agent definitions on Agents", () => {
    expect(landingFor("connectors", DESKTOP)).toBe("mcp-servers#<top>");
    expect(landingFor("mcp servers", DESKTOP)).toBe("mcp-servers#<top>");
    expect(landingFor("agent definitions", DESKTOP)).toBe("agents#<top>");
  });

  it.each(["usage", "transactions"])("opens Usage for %s", (query) => {
    expect(landingFor(query, DESKTOP)).toBe("usage#<top>");
  });

  it.each(["invite", "referral"])("opens Invite a friend for %s", (query) => {
    expect(landingFor(query, DESKTOP)).toBe("invite-friend#<top>");
  });

  it.each(["close account", "delete account"])(
    "opens Profile and sign-in's Delete account for %s",
    (query) => {
      expect(landingFor(query, DESKTOP)).toBe("profile#profile-delete-account");
    },
  );

  it.each(["funny", "jokes", "bot messages"])(
    "opens Connectors for %s",
    (query) => {
      expect(landingFor(query, DESKTOP)).toBe("mcp-servers#<top>");
    },
  );

  it.each(["github", "unlink"])(
    "finds Connectors for %s, where the person's GitHub user is unlinked",
    (query) => {
      expect(
        searchSettings(query, DESKTOP).map((result) => result.entry.section),
      ).toContain("mcp-servers");
    },
  );

  it("lands Sandboxes' setup, defaults and network words on their own tabs", () => {
    expect(landingFor("setup script", DESKTOP)).toBe(
      "sandboxes#sandboxes-tab-setup",
    );
    expect(landingFor("sandbox defaults", DESKTOP)).toBe(
      "sandboxes#sandboxes-tab-defaults",
    );
    expect(landingFor("network rules", DESKTOP)).toBe(
      "sandboxes#sandboxes-tab-network",
    );
  });

  it("no longer offers Machine setup as a page of its own", () => {
    expect(
      searchSettings("machine setup", DESKTOP).some(
        (result) => result.entry.section === "machine-setup",
      ),
    ).toBe(false);
  });

  it("reaches the Office default view row, group breadcrumb included", () => {
    // The row's group is Office. A typo in its anchor or a group id
    // that does not resolve would still compile and render. This proves the
    // entry the page actually produced.
    expect(landingFor("office default view", DESKTOP)).toBe(
      "appearance#appearance-agent-office-default-view",
    );
    const results = searchSettings("office default view", DESKTOP);
    expect(results[0].entry.kind).toBe("setting");
    expect(results[0].entry.label).toBe("Office default view");
    expect(results[0].entry.group).toBe("Office");

    // The legacy names still find the renamed row.
    expect(landingFor("agent office", DESKTOP)).toBe(
      "appearance#appearance-agent-office-default-view",
    );
    expect(searchSettings("agent office", DESKTOP)[0].entry.label).toBe(
      "Office default view",
    );
    expect(landingFor("worker office default view", DESKTOP)).toBe(
      "appearance#appearance-agent-office-default-view",
    );

    expect(labelsFor("layout", DESKTOP)).toContain("Office default view");
  });

  it("lands wallpaper-effect vocabulary on the Start page group, not the Appearance page", () => {
    // These rows contribute to the Start page group. They used to contribute
    // to the page, so a search opened Appearance on Themes, where none of
    // them is.
    for (const query of [
      "Effect strength",
      "Tint wallpaper with theme accent color",
    ]) {
      expect(landingFor(query, DESKTOP), query).toBe(
        "appearance#appearance-start-page",
      );
      const pageHits = searchSettings(query, DESKTOP).filter(
        (result) =>
          result.entry.section === "appearance" && result.entry.anchor === null,
      );
      expect(pageHits, query).toEqual([]);
    }
    expect(searchSettings("Effect strength", DESKTOP)[0].entry).toMatchObject({
      section: "appearance",
      kind: "group",
      label: "Start page",
      anchor: "appearance-start-page",
    });
  });

  it("matches on a two-word query that spans the page and the row", () => {
    expect(landingFor("terminal font", DESKTOP)).toBe(
      "appearance#appearance-terminal-font",
    );
    expect(landingFor("website sessions", DESKTOP)).toBe("browser#<top>");
  });

  it("returns nothing for a query with no plausible match", () => {
    expect(searchSettings("qqzzxwv", DESKTOP)).toEqual([]);
  });

  it("caps the result list", () => {
    // A loose fuzzy threshold means a short query weak-matches a long tail.
    expect(searchSettings("e", DESKTOP).length).toBeLessThanOrEqual(12);
  });

  describe("Layout", () => {
    it("reaches a region by its own name and by the words the old rows owned", () => {
      // A region result carries the region rather than an element's anchor:
      // the landing finds that region's row.
      expect(regionsFor("minimap", DESKTOP)).toContain("minimap");
      expect(regionsFor("message buttons", DESKTOP)).toContain(
        "messageButtons",
      );
      expect(regionsFor("context usage", DESKTOP)).toContain("contextUsage");
      expect(regionsFor("microphone", DESKTOP)).toContain("mic");
      for (const query of ["call", "phone", "voice", "talk"]) {
        expect(regionsFor(query, DESKTOP), query).toContain("call");
      }
      // The old names reach the same regions through the registry's keywords,
      // which is what keeps a reader who learned the previous page's wording
      // from landing nowhere.
      expect(regionsFor("resource monitor", DESKTOP)).toContain(
        "resourceMonitor",
      );
      expect(regionsFor("attach image", DESKTOP)).toContain("attachImage");
      // Appearance no longer offers the row at all. Asserted on the LABEL
      // rather than on "no appearance hit for this query": the threshold is
      // loose enough that a two-word query weak-matches unrelated rows on the
      // page, which says nothing about where the minimap lives.
      expect(
        searchSettings("minimap position", DESKTOP).filter(
          (result) =>
            result.entry.section === "appearance" &&
            result.entry.label === "Minimap position",
        ),
      ).toEqual([]);
    });

    it("omits regions the installed mobile app cannot configure", () => {
      const cases: ReadonlyArray<readonly [string, string]> = [
        ["usage limits", "usageLimits"],
        ["resource monitor", "resourceMonitor"],
      ];
      for (const [query, region] of cases) {
        expect(regionsFor(query, MOBILE), query).toContain(region);
      }
      expect(regionsFor("call", MOBILE)).toContain("call");
      expect(regionsFor("microphone", MOBILE)).not.toContain("mic");
      expect(regionsFor("minimap", MOBILE)).not.toContain("minimap");
      expect(regionsFor("message buttons", MOBILE)).not.toContain(
        "messageButtons",
      );
      expect(regionsFor("access", MOBILE)).not.toContain("access");
    });

    it("finds the Appearance page by its previous name", () => {
      expect(labelsFor("customization", DESKTOP)).toContain("Appearance");
    });

    it("answers layout with Layout presets, before the rows that share the word", () => {
      expect(labelsFor("layout", DESKTOP).slice(0, 4)).toEqual([
        "Layout presets",
        "Diff layout",
        "Reset layout",
        "Customize layout",
      ]);
    });

    it.each([
      {
        query: "footer",
        wide: "Usage and resources",
        narrow: "Status bar on small screens",
      },
      { query: "header", wide: "Usage limits", narrow: "Usage limits" },
      { query: "position", wide: "Placement", narrow: "Placement" },
      {
        query: "customize",
        wide: "Customize layout",
        narrow: "Customize layout",
      },
      { query: "diff layout", wide: "Diff layout", narrow: "Diff viewer" },
      { query: "side by side", wide: "Diff layout", narrow: "Diff viewer" },
    ])(
      "answers $query with the control it names, not with Layout presets",
      ({ query, wide, narrow }) => {
        expect(labelsFor(query, DESKTOP)[0]).toBe(wide);
        expect(labelsFor(query, { ...DESKTOP, phoneLayout: true })[0]).toBe(
          narrow,
        );
      },
    );

    it.each(["unread", "bold"])(
      "finds Highlight unread messages by %s, in the installed app too",
      (query) => {
        for (const context of [DESKTOP, MOBILE]) {
          expect(labelsFor(query, context)).toContain(
            "Highlight unread messages",
          );
        }
      },
    );

    it("lands a surface's own name on that surface's card", () => {
      // The surface groups are the page's only anchors, so a word about a
      // whole surface has a card to land on rather than one of its regions.
      expect(landingsFor("status bar", DESKTOP)).toContain(
        "appearance#layout-surface-status-bar",
      );
      expect(landingsFor("top bar", DESKTOP)).toContain(
        "appearance#layout-surface-top-bar",
      );
    });

    it("agrees with the form in a narrow browser tab: the rows it keeps live with a note are searchable, the installed app's absent ones are not", () => {
      // The phone layout without the installed app: the same layout the
      // window can widen out of, so the form keeps these rows (live, noting
      // "Applies on wider windows.") and search must not hide them.
      const NARROW_BROWSER: SettingsAvailabilityContext = {
        ...DESKTOP,
        phoneLayout: true,
      };

      expect(regionsFor("message buttons", NARROW_BROWSER)).toContain(
        "messageButtons",
      );
      expect(regionsFor("minimap", NARROW_BROWSER)).toContain("minimap");
      for (const label of [
        "Tab overflow",
        "Readings on agent rows",
        "Reading width",
        "Status bar on small screens",
      ]) {
        expect(labelsFor(label, NARROW_BROWSER), label).toContain(label);
      }
      // The installed app, the same phone layout at every width, has none of
      // the desktop-layout rows, whatever the window.
      expect(regionsFor("minimap", MOBILE)).not.toContain("minimap");
      expect(labelsFor("Reading width", MOBILE)).not.toContain("Reading width");
    });

    it("indexes the small-screen status bar row in the installed app only", () => {
      expect(labelsFor("status bar on small screens", MOBILE)).toContain(
        "Status bar on small screens",
      );
      // The desktop fixture uses a wide layout. A narrow browser can also show
      // this setting.
      expect(labelsFor("status bar on small screens", DESKTOP)).not.toContain(
        "Status bar on small screens",
      );
    });
  });

  describe("availability", () => {
    // Each case is a row the OTHER shell would have offered — so a filter
    // that ignored the context entirely would fail every one of them.

    it("offers desktop-only rows on desktop and withholds them on mobile", () => {
      for (const label of [
        "Zoom",
        "OS notifications",
        "Voice input",
        "Prevent sleep while running",
        "Customize layout",
        "Tab overflow",
        "Readings on agent rows",
        "Reading width",
      ]) {
        expect(labelsFor(label, DESKTOP), label).toContain(label);
        expect(labelsFor(label, MOBILE), label).not.toContain(label);
      }
    });

    it("offers Let agents draft feedback for you to review exactly while the feature-settings bridge exists", () => {
      expect(
        labelsFor("Let agents draft feedback for you to review", DESKTOP),
      ).not.toContain("Let agents draft feedback for you to review");
      expect(
        labelsFor("Let agents draft feedback for you to review", {
          ...DESKTOP,
          featureSettings: FEATURE_SETTINGS,
        }),
      ).toContain("Let agents draft feedback for you to review");
    });

    it("finds delivery and chime words under Alerts, never under Sounds", () => {
      // Sounds holds only the soundtrack now: the chimes, the OS and the push
      // rows are all on Alerts.
      const sectionsFor = (
        query: string,
        context: SettingsAvailabilityContext,
      ): ReadonlyArray<string> =>
        searchSettings(query, context).map((result) => result.entry.section);
      for (const [query, context] of [
        ["push", MOBILE],
        ["push", DESKTOP],
        ["banner", DESKTOP],
        ["badge", DESKTOP],
        ["chime", DESKTOP],
        ["chime", MOBILE],
        ["toast", DESKTOP],
        ["in-app notifications", DESKTOP],
      ] as const) {
        const sections = sectionsFor(query, context);
        expect(sections[0], query).toBe("alerts");
        expect(sections, query).not.toContain("app-notifications");
      }
    });

    it("finds the Needs action kind row by its anchor", () => {
      const hit = searchSettings("Needs action", DESKTOP).find(
        (result) => result.entry.anchor === "alerts-needs-action",
      );
      expect(hit?.entry.section).toBe("alerts");
    });

    it.each(["music", "soundtrack"])(
      "finds the Music row under %s only in a build that offers the soundtrack",
      (query) => {
        const offered = { ...DESKTOP, soundtrackOffered: true };
        const hit = searchSettings(query, offered).find(
          (result) => result.entry.anchor === "sounds-soundtrack-music",
        );
        expect(hit?.entry.section).toBe("app-notifications");

        expect(
          searchSettings(query, DESKTOP).filter(
            (result) => result.entry.anchor === "sounds-soundtrack-music",
          ),
        ).toEqual([]);
      },
    );

    it.each(["playback", "controls"])(
      "finds the Playback controls row under %s only while Music is on",
      (query) => {
        const anchorOf = (context: SettingsAvailabilityContext) =>
          searchSettings(query, context).filter(
            (result) =>
              result.entry.anchor === "sounds-soundtrack-playback-controls",
          );
        const musicOn = {
          ...DESKTOP,
          soundtrackOffered: true,
          soundtrackOn: true,
        };

        expect(anchorOf(musicOn).map((hit) => hit.entry.section)).toEqual([
          "app-notifications",
        ]);
        expect(anchorOf({ ...musicOn, soundtrackOn: false })).toEqual([]);
        expect(anchorOf({ ...musicOn, soundtrackOffered: false })).toEqual([]);
      },
    );

    it.each(["tracy", "beta"])("finds the Tracy row under %s", (query) => {
      const hit = searchSettings(query, DESKTOP).find(
        (result) => result.entry.anchor === "general-tracy",
      );
      expect(hit?.entry.section).toBe("general");
    });

    it("offers the phone's push row on mobile and withholds it on desktop", () => {
      expect(labelsFor("push notifications", MOBILE)).toContain(
        "Push notifications",
      );
      expect(labelsFor("push notifications", DESKTOP)).not.toContain(
        "Push notifications",
      );
    });

    it("never offers the data-gated Browser rows, but still offers the page itself", () => {
      // "Detected dev origins" renders only once a terminal has printed a
      // local URL. No shell can promise that, so no shell offers it.
      expect(labelsFor("dev origins", DESKTOP)).not.toContain(
        "Detected dev origins",
      );
      // The Browser PAGE is unconditional - only its dev-origins/website-
      // sessions rows are data/host-gated - so "browser" now surfaces it.
      expect(labelsFor("browser", DESKTOP)).toContain("Browser");
    });

    it("sends selected-host vocabulary to its Overview tab", () => {
      // Every group on a host-scoped page is dropped or concealed for an
      // unresolved, connecting or vanished host, so none of the in-body
      // groups is a target — but each of the five tabs anchors on its own
      // trigger, which renders in every host state, so these words now land
      // on the TAB that answers them rather than on the bare page.
      for (const context of [DESKTOP, MOBILE]) {
        for (const query of ["uninstall", "danger zone", "installation"]) {
          expect(landingsFor(query, context), query).toContain(
            "host#host-overview-tab-installation",
          );
        }
        for (const query of [
          "version history",
          "artifact history",
          "retention",
        ]) {
          expect(landingsFor(query, context), query).not.toContain(
            "host#host-overview-tab-data",
          );
        }
        for (const query of [
          "snapshots",
          "import your work",
          "data migration",
        ]) {
          expect(landingsFor(query, context), query).toContain(
            "host#host-overview-tab-data",
          );
        }
      }
      // "Installation" is deliberately not in this list: that is now the
      // Installation TAB's own label, so a search for it correctly returns a
      // result labeled "Installation" — the tab trigger, not an in-body row.
      for (const label of [
        "Remove Traycer from this computer",
        "Remove from account",
        "File edit snapshots",
        "Import your work",
        "Data migration",
        "Data & migration",
      ]) {
        expect(labelsFor(label, DESKTOP), label).not.toContain(label);
      }
    });

    it("finds a setting through search, landing on the tab that holds it", () => {
      for (const [query, anchor] of [
        ["uninstall", "host-overview-tab-installation"],
        ["port forward", "host-overview-tab-ports"],
        ["release candidate", "host-overview-tab-updates"],
        ["import", "host-overview-tab-data"],
        ["host id", "host-overview-tab-installation"],
      ] as const) {
        expect(landingsFor(query, DESKTOP), query).toContain(`host#${anchor}`);
      }
    });

    it("sends runtime-gated groups' vocabulary to their pages", () => {
      // Website sessions also waits on a bound host runtime and a first read
      // of the browser bridge; Fallback's groups sit behind its page's scope
      // gate and render only once the host answers the policy read. None is a
      // target — their words reach the page.
      for (const context of [DESKTOP, MOBILE]) {
        for (const query of ["stay signed in", "cookies", "website sessions"]) {
          expect(landingsFor(query, context), query).toContain("browser#<top>");
        }
        for (const query of ["rate limit", "failover", "equivalent models"]) {
          expect(landingsFor(query, context), query).toContain(
            "fallback#<top>",
          );
        }
      }
      for (const label of [
        "Website sessions",
        "Save website sessions on this computer",
        "Bring in existing sessions",
        "Saved website sessions",
        "In-app notifications",
        "Notification hooks",
        "Route automatically",
      ]) {
        expect(labelsFor(label, DESKTOP), label).not.toContain(label);
      }
    });

    it("sends the old-host-gated cards' vocabulary to their pages", () => {
      // Host Diagnostics retired into the host's Diagnostics tab. Log-level
      // words land on that tab. A host too old for the config RPC still
      // replaces both Shell cards with a notice, so those words land on the
      // top of Shell.
      for (const query of ["log level", "verbosity", "host log level"]) {
        expect(landingsFor(query, DESKTOP), query).toContain(
          "host#host-overview-tab-diagnostics",
        );
        expect(landingsFor(query, DESKTOP), query).not.toContain(
          "diagnostics#<top>",
        );
      }
      for (const query of ["shell program", "startup flags", "wsl", "proxy"]) {
        expect(landingsFor(query, DESKTOP), query).toContain("shell#<top>");
      }
      for (const query of [
        "log detail",
        "terminal shell",
        "host environment",
      ]) {
        const cardHits = searchSettings(query, DESKTOP).filter(
          (result) =>
            (result.entry.section === "diagnostics" ||
              result.entry.section === "shell") &&
            result.entry.anchor !== null,
        );
        expect(cardHits, query).toEqual([]);
      }
    });
  });
});

/** Every result's page + anchor, in rank order. */
function landingsFor(
  query: string,
  context: SettingsAvailabilityContext,
): ReadonlyArray<string> {
  return searchSettings(query, context).map(
    (result) => `${result.entry.section}#${result.entry.anchor ?? "<top>"}`,
  );
}

describe("settings search on the website", () => {
  afterEach(() => {
    setWebApp(false);
  });

  /** A tab has no desktop bridges at all. */
  const WEB: SettingsAvailabilityContext = {
    ...DESKTOP,
    runnerHost: FAKE_RUNNER_HOST,
    webApp: true,
  };

  function voiceDescription(context: SettingsAvailabilityContext): string {
    const voice = searchSettings("Voice input", context).find(
      (result) => result.entry.label === "Voice input",
    );
    return voice?.entry.description ?? "<not found>";
  }

  it("finds no Prevent sleep, Diagnostics or link-opening row, all of which desktop has", () => {
    const found = (context: SettingsAvailabilityContext) => ({
      sleep: labelsFor("caffeinate", context).includes(
        "Prevent sleep while running",
      ),
      diagnostics: searchSettings("Diagnostics", context).some(
        (result) => result.entry.section === "app-diagnostics",
      ),
      links: searchSettings("links", context).some(
        (result) => result.entry.anchor?.startsWith("opening-links") === true,
      ),
    });

    expect(found(DESKTOP)).toEqual({
      sleep: true,
      diagnostics: true,
      links: true,
    });
    setWebApp(true);
    expect(found(WEB)).toEqual({
      sleep: false,
      diagnostics: false,
      links: false,
    });
  });

  it("finds Voice input and says where the audio goes", () => {
    expect(voiceDescription(DESKTOP)).toContain(
      "Audio never leaves this device.",
    );
    setWebApp(true);
    expect(voiceDescription(WEB)).toContain(
      "Audio is sent to your computer to be written down.",
    );
    expect(voiceDescription(WEB)).not.toContain("never leaves");
  });
});
