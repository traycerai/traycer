import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { LayoutFormHostContext } from "@/components/layout-editor/inspector/layout-form-host";
import { SurfaceSection } from "@/components/layout-editor/inspector/surface-section";
import {
  EMPTY_USAGE,
  LayoutUsageContext,
} from "@/components/layout-editor/inspector/use-layout-usage";
import { setMobileApp, setPhoneLayoutOnly } from "@/lib/mobile-app";
import { writeArrangement } from "@/lib/layout/arrangement-gestures";
import {
  DEFAULT_ARRANGEMENT,
  type LayoutArrangement,
} from "@/lib/layout/layout-arrangement";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutSnapshot,
  useLayoutStore,
} from "@/stores/layout/layout-store";

/**
 * The Usage and resources form: each reading's Show switch and Location
 * picker, the Density row and the rows a Compact reading hides, and the
 * Profiles list. Rendered through the real `SurfaceSection`, so what is held is
 * what the page and the inspector both draw.
 */

const HOST_ID = "host-1";

function profile(
  profileId: string,
  kind: ProviderProfile["kind"],
  label: string,
): ProviderProfile {
  return {
    profileId,
    enabled: true,
    kind,
    authType: "oauth",
    label,
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: { email: null, tier: null, accountUuid: null },
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    accentColor: null,
    ambientDriftNotice: null,
  };
}

const CODEX_PROFILES = [
  profile("ambient", "ambient", "Terminal"),
  profile("personal-profile", "managed", "personal"),
  profile("work-profile", "managed", "work"),
];
const CLAUDE_PROFILES = [profile("ambient", "ambient", "Terminal")];

// The Profiles list reads the watched host's profiles and its checked accounts
// through the usage context; the host is not what is under test, so the context
// is fixed and the checked accounts are read off the live store.
vi.mock(
  "@/components/layout-editor/inspector/use-layout-usage",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@/components/layout-editor/inspector/use-layout-usage")
      >();
    const { useLayoutStore: store } =
      await import("@/stores/layout/layout-store");
    return {
      ...original,
      useLayoutUsage: () => ({
        ...original.EMPTY_USAGE,
        providerIds: ["codex", "claude-code"] as const,
        profilesByProvider: {
          codex: CODEX_PROFILES,
          "claude-code": CLAUDE_PROFILES,
        },
        hostId: HOST_ID,
        profileSelection: {
          shownProfiles:
            store.getState().arrangement.shownProfiles[HOST_ID] ?? {},
          lastProfileByHarness: {},
        },
      }),
    };
  },
);

function StatusBarSurface(): ReactNode {
  const snapshot = useLayoutSnapshot();
  return (
    <LayoutFormHostContext value="page">
      <SurfaceSection
        surface="statusBar"
        snapshot={snapshot}
        openRows={[]}
        onToggleRow={() => {}}
        onSelectRow={null}
        selectedRow={null}
      />
    </LayoutFormHostContext>
  );
}

function section(id: "usageLimits" | "resourceMonitor"): HTMLElement {
  const node = document.querySelector(`[data-region-section="${id}"]`);
  if (!(node instanceof HTMLElement)) throw new Error(`no section: ${id}`);
  return node;
}

/** The group the region's disclosure draws the Profiles list in. */
function profilesGroup(): HTMLFieldSetElement {
  const group = document
    .querySelector("[data-usage-profiles]")
    ?.closest("fieldset");
  if (!(group instanceof HTMLFieldSetElement)) {
    throw new Error("the Profiles list is not drawn in a group");
  }
  return group;
}

function profileRow(id: string): HTMLElement {
  const node = document.querySelector(`[data-profile-row="${id}"]`);
  if (!(node instanceof HTMLElement)) throw new Error(`no profile row: ${id}`);
  return node;
}

/**
 * How the section draws one of its rows right now: `absent` when it has no
 * such row, else what the row says about itself (`data-row-availability`).
 * A row its controller leaves doing nothing is `disabled`, never `absent`.
 */
type RowState = "live" | "disabled" | "absent";

function rowState(
  id: "usageLimits" | "resourceMonitor",
  label: string,
): RowState {
  const row = within(section(id))
    .queryByText(label)
    ?.closest("[data-layout-form-row]");
  if (row === undefined || row === null) return "absent";
  const state = row.getAttribute("data-row-availability");
  if (state !== "live" && state !== "disabled") {
    throw new Error(`${label} carries no availability`);
  }
  return state;
}

/** The rows that depend on the reading's Density or Location, as drawn now. */
function drawn(id: "usageLimits" | "resourceMonitor"): {
  readonly density: RowState;
  readonly percentShows: RowState;
  readonly resetTime: RowState;
  readonly metrics: RowState;
  readonly readingStyle: RowState;
} {
  return {
    density: rowState(id, "Density"),
    percentShows: rowState(id, "Percent shows"),
    resetTime: rowState(id, "Reset time"),
    metrics: rowState(id, "Metrics"),
    readingStyle: rowState(id, "Reading style"),
  };
}

/** The reason line a disabled row draws, found by its words inside the section. */
function reasonsIn(
  id: "usageLimits" | "resourceMonitor",
  words: string,
): ReadonlyArray<HTMLElement> {
  return within(section(id)).queryAllByText(words);
}

function current(): LayoutArrangement {
  return useLayoutStore.getState().arrangement;
}

function setArrangement(patch: Partial<LayoutArrangement>): void {
  act(() => {
    useLayoutStore.getState().setArrangement({ ...current(), ...patch });
  });
}

beforeEach(() => {
  window.localStorage.clear();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useLayoutEditorStore.getState().endSession();
});

afterEach(() => {
  cleanup();
  setMobileApp(false);
  setPhoneLayoutOnly(false);
  useLayoutEditorStore.getState().endSession();
});

/**
 * The rows a Compact reading ignores stay in place, disabled, and say what
 * would turn them on (U3): they are never removed, so nothing moves under the
 * pointer when Density or Location changes.
 */
describe("the rows a Compact reading ignores are disabled, never removed", () => {
  const DETAILED_REASON = "Set Density to Detailed to use this.";
  const STATUS_BAR_REASON = "Applies on narrower windows, in the status bar.";
  const DESKTOP_REASON = "Set Location to Tab strip to use this.";

  it("disables usage reading controls in the desktop footer while keeping resource controls live", () => {
    render(<StatusBarSurface />);

    expect(drawn("usageLimits")).toEqual({
      density: "disabled",
      percentShows: "disabled",
      resetTime: "disabled",
      metrics: "absent",
      readingStyle: "disabled",
    });
    expect(drawn("resourceMonitor")).toEqual({
      density: "live",
      percentShows: "absent",
      resetTime: "absent",
      metrics: "live",
      readingStyle: "absent",
    });
  });

  it("keeps desktop footer controls disabled when Compact was saved", () => {
    act(() => {
      useLayoutStore.getState().setRegionValues("usageLimits", {
        density: "compact",
      });
    });
    render(<StatusBarSurface />);

    expect(drawn("usageLimits")).toEqual({
      density: "disabled",
      percentShows: "disabled",
      resetTime: "disabled",
      metrics: "absent",
      readingStyle: "disabled",
    });
    const reasons = reasonsIn("usageLimits", DESKTOP_REASON);
    expect(reasons).toHaveLength(3);
    for (const reason of reasons) {
      expect(reason.getAttribute("data-row-availability")).toBe("disabled");
    }
    // Each row's control is really off, and described by its own reason.
    const percent = within(section("usageLimits"))
      .getByText("Percent shows")
      .closest("[data-layout-form-row]")
      ?.querySelector("fieldset");
    expect(percent instanceof HTMLFieldSetElement && percent.disabled).toBe(
      true,
    );
    expect(
      within(section("usageLimits"))
        .getByRole("switch", { name: "Reset time" })
        .matches(":disabled"),
    ).toBe(true);
  });

  it("disables Metrics once the monitor's Compact resolves and agent rows print nothing, and keeps it live, with a note, while they print", () => {
    act(() => {
      useLayoutStore.getState().setRegionValues("resourceMonitor", {
        density: "compact",
      });
    });
    render(<StatusBarSurface />);

    // Agent rows are off at the shipped default, so they use no metrics.
    expect(drawn("resourceMonitor").metrics).toBe("disabled");
    expect(drawn("resourceMonitor").density).toBe("live");
    expect(
      reasonsIn("resourceMonitor", DETAILED_REASON).map((reason) =>
        reason.getAttribute("data-row-availability"),
      ),
    ).toEqual(["disabled"]);
    expect(
      within(section("resourceMonitor"))
        .getByRole("checkbox", { name: "CPU" })
        .matches(":disabled"),
    ).toBe(true);

    act(() => {
      useLayoutStore.getState().setRegionValues("resourceMonitor", {
        agentRows: true,
      });
    });
    expect(drawn("resourceMonitor").metrics).toBe("live");
    expect(
      within(section("resourceMonitor"))
        .getByText(
          "Compact shows CPU only. Agent rows use the metrics picked here, except RAM share.",
        )
        .getAttribute("data-row-availability"),
    ).toBe("live");
    expect(reasonsIn("resourceMonitor", DETAILED_REASON)).toHaveLength(0);
  });

  it("disables them for Auto in the top tab strip and in a side strip, and brings them back for Detailed", () => {
    act(() => {
      useLayoutStore.getState().setRegionValues("resourceMonitor", {
        agentRows: false,
      });
    });
    setArrangement({
      usageHost: "header",
      resourceHost: "header",
      tabStripPlacement: "top",
    });
    render(<StatusBarSurface />);

    expect(drawn("usageLimits").percentShows).toBe("disabled");
    expect(drawn("resourceMonitor").metrics).toBe("disabled");

    setArrangement({ tabStripPlacement: "left" });
    expect(drawn("usageLimits").resetTime).toBe("disabled");
    expect(drawn("resourceMonitor").metrics).toBe("disabled");

    act(() => {
      useLayoutStore.getState().setRegionValues("usageLimits", {
        density: "detailed",
      });
      useLayoutStore.getState().setRegionValues("resourceMonitor", {
        density: "detailed",
      });
    });
    expect(drawn("usageLimits")).toMatchObject({
      percentShows: "live",
      resetTime: "live",
    });
    expect(drawn("resourceMonitor").metrics).toBe("live");
  });

  it("disables Reading style wherever the status bar is not drawing the reading, even for Detailed", () => {
    act(() => {
      useLayoutStore.getState().setRegionValues("usageLimits", {
        density: "detailed",
      });
    });
    setArrangement({ usageHost: "header", tabStripPlacement: "top" });
    render(<StatusBarSurface />);

    // Detailed in the tab strip is the strip's own form, with no calm profile.
    expect(drawn("usageLimits")).toMatchObject({
      percentShows: "live",
      readingStyle: "disabled",
    });
    expect(reasonsIn("usageLimits", STATUS_BAR_REASON)).toHaveLength(1);

    setArrangement({ tabStripPlacement: "left" });
    expect(drawn("usageLimits").readingStyle).toBe("disabled");

    setArrangement({ usageHost: "status-bar" });
    expect(drawn("usageLimits").readingStyle).toBe("disabled");
    expect(reasonsIn("usageLimits", STATUS_BAR_REASON)).toHaveLength(1);
    expect(reasonsIn("usageLimits", DESKTOP_REASON)).toHaveLength(3);
  });

  it("preserves a saved Reading style when desktop footer controls are disabled", () => {
    useLayoutStore
      .getState()
      .setRegionValues("usageLimits", { readingStyle: "full" });
    render(<StatusBarSurface />);
    const group = within(section("usageLimits")).getByRole("radiogroup", {
      name: "Reading style",
    });
    expect(
      within(group)
        .getByRole("radio", { name: "Everything" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      within(group).getByRole("radio", { name: "Bar" }).matches(":disabled"),
    ).toBe(true);
  });

  it("draws a different sample on each Reading style card", () => {
    // The cards draw the watched host's providers, so name some.
    render(
      <LayoutUsageContext
        value={{ ...EMPTY_USAGE, providerIds: ["codex", "claude-code"] }}
      >
        <StatusBarSurface />
      </LayoutUsageContext>,
    );

    const samples = within(
      within(section("usageLimits")).getByRole("radiogroup", {
        name: "Reading style",
      }),
    )
      .getAllByRole("radio")
      .map((radio) => radio.parentElement?.querySelector("[inert]")?.innerHTML);

    expect(samples).toHaveLength(4);
    expect(new Set(samples).size).toBe(4);
  });

  it("saves Reading style from the detailed phone footer", () => {
    setMobileApp(true);
    setPhoneLayoutOnly(true);
    useLayoutStore
      .getState()
      .setRegionValues("usageLimits", { density: "detailed" });
    render(<StatusBarSurface />);
    const group = within(section("usageLimits")).getByRole("radiogroup", {
      name: "Reading style",
    });
    fireEvent.click(within(group).getByRole("radio", { name: "Everything" }));
    expect(useLayoutStore.getState().overrides.usageLimits?.readingStyle).toBe(
      "full",
    );
  });

  it("names what Auto resolves to at the current spot", () => {
    render(<StatusBarSurface />);
    expect(reasonsIn("usageLimits", DESKTOP_REASON)).toHaveLength(3);

    setArrangement({ usageHost: "header", tabStripPlacement: "top" });
    expect(
      within(section("usageLimits")).getByText(
        "Auto is compact in the top tab strip.",
      ),
    ).toBeTruthy();

    setArrangement({ tabStripPlacement: "right" });
    expect(
      within(section("usageLimits")).getByText(
        "Auto is compact in a side strip. Detailed shows one row per profile.",
      ),
    ).toBeTruthy();
  });

  it("writes the Density pick", () => {
    render(<StatusBarSurface />);

    fireEvent.click(
      within(
        within(section("resourceMonitor")).getByRole("radiogroup", {
          name: "Density",
        }),
      ).getByRole("radio", { name: "Compact" }),
    );

    expect(useLayoutStore.getState().overrides.resourceMonitor?.density).toBe(
      "compact",
    );
  });
});

describe("each reading's Show switch", () => {
  it("writes the reading's own shown value and greys its rows and the Profiles list with it, leaving them in place", () => {
    render(<StatusBarSurface />);
    const usage = within(section("usageLimits"));
    expect(profilesGroup().disabled).toBe(false);

    fireEvent.click(usage.getByRole("switch", { name: "Show Usage limits" }));

    expect(useLayoutStore.getState().overrides.usageLimits?.shown).toBe(
      "hidden",
    );
    // The Profiles list is drawn still, in a disabled group that the one
    // hint above the rows describes - never taken out of the form.
    const hint = usage.getByText("Show Usage limits to change these settings.");
    expect(profilesGroup().disabled).toBe(true);
    expect(profilesGroup().getAttribute("aria-describedby")).toContain(hint.id);
    expect(
      usage.getByRole("switch", { name: "Reset time" }).matches(":disabled"),
    ).toBe(true);
    // The other reading is untouched.
    expect(
      useLayoutStore.getState().overrides.resourceMonitor?.shown,
    ).toBeUndefined();

    fireEvent.click(usage.getByRole("switch", { name: "Show Usage limits" }));
    expect(useLayoutStore.getState().overrides.usageLimits?.shown).not.toBe(
      "hidden",
    );
  });
});

describe("the Location picker", () => {
  it("is drawn as the window the tab strip is in, one radio per spot", () => {
    setArrangement({ tabStripPlacement: "top" });
    render(<StatusBarSurface />);
    const picker = within(section("usageLimits")).getByRole("radiogroup", {
      name: "Usage limits location",
    });
    expect(picker.getAttribute("data-reading-location-window")).toBe("top");
    expect(
      within(picker)
        .getAllByRole("radio")
        .map((radio) => radio.getAttribute("aria-label")),
    ).toEqual(["Tab strip", "Status bar left", "Status bar right"]);

    setArrangement({ tabStripPlacement: "left" });
    expect(
      within(section("usageLimits"))
        .getByRole("radiogroup", { name: "Usage limits location" })
        .getAttribute("data-reading-location-window"),
    ).toBe("left");
  });

  it("checks the spot the reading is in and writes the host and the end together", () => {
    render(<StatusBarSurface />);
    const picker = (): HTMLElement =>
      within(section("usageLimits")).getByRole("radiogroup", {
        name: "Usage limits location",
      });

    expect(
      within(picker())
        .getByRole("radio", { name: "Status bar left" })
        .getAttribute("aria-checked"),
    ).toBe("true");

    fireEvent.click(
      within(picker()).getByRole("radio", { name: "Status bar right" }),
    );
    expect(current().usageHost).toBe("status-bar");
    expect(current().usageSide).toBe("right");

    fireEvent.click(within(picker()).getByRole("radio", { name: "Tab strip" }));
    expect(current().usageHost).toBe("header");
    // The tab strip has no end: the old one waits for the way back.
    expect(current().usageSide).toBe("right");
    expect(
      within(picker())
        .getByRole("radio", { name: "Tab strip" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });
});

describe("the Profiles list", () => {
  it("draws one row per provider, with the profiles of a provider that has several under it", () => {
    render(<StatusBarSurface />);

    expect(screen.getByText("Profiles")).toBeTruthy();
    for (const name of ["Show Codex", "Show Claude Code"]) {
      expect(screen.getByRole("switch", { name }).ariaChecked).toBe("true");
    }
    expect(profileRow("personal-profile")).toBeTruthy();
    expect(profileRow("work-profile")).toBeTruthy();
    // One profile is nothing to choose between.
    expect(
      screen.queryByRole("list", { name: "Claude Code profiles" }),
    ).toBeNull();
  });

  it("hides and shows a provider through its switch, writing hiddenProviders", () => {
    render(<StatusBarSurface />);

    fireEvent.click(screen.getByRole("switch", { name: "Show Codex" }));
    expect(current().hiddenProviders).toEqual(["codex"]);

    fireEvent.click(screen.getByRole("switch", { name: "Show Codex" }));
    expect(current().hiddenProviders).toEqual([]);
  });

  it("checks and unchecks a profile for the watched host, keeping the account already drawn", () => {
    render(<StatusBarSurface />);

    // Nothing checked draws one account (the first), and it cannot be hidden:
    // its switch is disabled, and the reason beside the profile describes it.
    const lastShown = screen.getByRole("switch", { name: "Show Terminal" });
    expect(lastShown.hasAttribute("disabled")).toBe(true);
    const reason = screen.getByText(
      "One profile stays shown. Hide the provider instead.",
    );
    expect(reason.getAttribute("data-row-availability")).toBe("disabled");
    expect(lastShown.getAttribute("aria-describedby")).toBe(reason.id);

    fireEvent.click(screen.getByRole("switch", { name: "Show personal" }));
    expect(current().shownProfiles).toEqual({
      [HOST_ID]: { codex: [null, "personal-profile"] },
    });

    fireEvent.click(screen.getByRole("switch", { name: "Show personal" }));
    expect(current().shownProfiles).toEqual({ [HOST_ID]: { codex: [null] } });
  });

  it("folds a provider's profiles away and opens them again", () => {
    render(<StatusBarSurface />);
    const codexRow = document.querySelector('[data-sortable-id="codex"]');
    if (!(codexRow instanceof HTMLElement)) throw new Error("no codex row");
    const grab = codexRow.querySelector("[data-row-grab]");
    if (!(grab instanceof HTMLElement)) throw new Error("no grab");

    fireEvent.click(grab);
    expect(
      document.querySelector('[data-profile-row="personal-profile"]'),
    ).toBeNull();

    fireEvent.click(grab);
    expect(profileRow("personal-profile")).toBeTruthy();
  });

  it("reverts a hidden provider from the Usage limits row and leaves the Profiles order to the list's own revert (T2)", () => {
    const reversed = [...current().usageProviders].reverse();
    act(() => {
      writeArrangement({
        ...current(),
        usageProviders: reversed,
        hiddenProviders: ["codex"],
      });
    });
    render(<StatusBarSurface />);

    fireEvent.click(
      screen.getByRole("button", { name: "Revert Usage limits" }),
    );

    expect(current().hiddenProviders).toEqual([]);
    expect(current().usageProviders).toEqual(reversed);
    // The row is quiet now; only the list header still offers its order back.
    expect(
      screen.queryByRole("button", { name: "Revert Usage limits" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Revert Profiles order" }),
    ).toBeTruthy();
  });

  it("puts the provider order back from its revert, leaving a hidden provider alone", () => {
    act(() => {
      writeArrangement({
        ...current(),
        usageProviders: [...current().usageProviders].reverse(),
        hiddenProviders: ["codex"],
      });
    });
    render(<StatusBarSurface />);

    fireEvent.click(
      screen.getByRole("button", { name: "Revert Profiles order" }),
    );

    expect(current().hiddenProviders).toEqual(["codex"]);
    expect(current().usageProviders).toEqual(
      DEFAULT_ARRANGEMENT.usageProviders,
    );
    expect(
      screen.queryByRole("button", { name: "Revert Profiles order" }),
    ).toBeNull();
  });
});
