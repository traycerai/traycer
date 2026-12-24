import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PermissionsPicker } from "@/components/home/pickers/permissions-picker";
import type { AutoJudgeBilling } from "@/lib/auto-mode/auto-judge-billing";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useFeatureAnnouncementsStore } from "@/stores/settings/feature-announcements-store";
import {
  AUTO_JUDGE_UNAVAILABLE_DESCRIPTION,
  type PermissionMode,
} from "@/components/home/data/landing-options";
import { ComposerFocusSurfaceContext } from "@/components/home/composer/composer-focus-surface-context";
import { registerComposerFocus } from "@/lib/composer/composer-focus-registry";
import { resetPrimaryFocusCoordinatorForTests } from "@/lib/focus/primary-focus-coordinator";

afterEach(() => {
  cleanup();
  resetPrimaryFocusCoordinatorForTests();
});

function openMenu() {
  // Radix's DropdownMenuTrigger opens on pointerdown, not the click event.
  fireEvent.pointerDown(screen.getByRole("button"), { button: 0 });
}

interface RenderPickerOptions {
  readonly value: PermissionMode;
  readonly supportedPermissionModes: ReadonlyArray<PermissionMode> | null;
  readonly harnessLabel: string | null;
  readonly catalogSupportedModes: ReadonlyArray<PermissionMode> | null;
  readonly hostKnowsAutoMode: boolean;
  readonly turnActive: boolean;
  readonly judgeBilling: AutoJudgeBilling | null;
  readonly closeFocus: "trigger" | "composer";
  readonly onOpenPermissionSettings: (() => void) | null;
  readonly onChange: (next: PermissionMode) => void;
}

const DEFAULT_RENDER_PICKER_OPTIONS: RenderPickerOptions = {
  value: "full_access",
  supportedPermissionModes: null,
  harnessLabel: "Claude Code",
  catalogSupportedModes: null,
  hostKnowsAutoMode: true,
  turnActive: false,
  judgeBilling: null,
  closeFocus: "trigger",
  onOpenPermissionSettings: null,
  onChange: vi.fn(),
};

// Plain object-spread merge rather than `??` defaults: several cases here
// deliberately pass `null` (e.g. `harnessLabel: null`), and `??` treats a
// present `null` as "missing" and silently replaces it with the default -
// exactly the value these tests need to observe.
function renderPicker(overrides: Partial<RenderPickerOptions>) {
  const options: RenderPickerOptions = {
    ...DEFAULT_RENDER_PICKER_OPTIONS,
    ...overrides,
  };
  render(
    <PermissionsPicker
      value={options.value}
      disabled={false}
      onChange={options.onChange}
      supportedPermissionModes={options.supportedPermissionModes}
      harnessLabel={options.harnessLabel}
      catalogSupportedModes={options.catalogSupportedModes}
      hostKnowsAutoMode={options.hostKnowsAutoMode}
      turnActive={options.turnActive}
      judgeBilling={options.judgeBilling}
      closeFocus={options.closeFocus}
      interactive
      onOpenPermissionSettings={options.onOpenPermissionSettings}
    />,
  );
}

describe("<PermissionsPicker /> - catalogSupportedModes copy", () => {
  it("blames a newer Traycer when the catalog lists modes but none includes auto", () => {
    renderPicker({
      supportedPermissionModes: [
        "supervised",
        "auto_accept_edits",
        "full_access",
      ],
      harnessLabel: "Claude Code",
      catalogSupportedModes: ["supervised", "auto_accept_edits", "full_access"],
      hostKnowsAutoMode: false,
    });
    openMenu();

    expect(
      screen.getByText("Needs a newer Traycer on this host."),
    ).toBeTruthy();
  });

  it("blames the provider when the catalog carries auto elsewhere but not on this row", () => {
    renderPicker({
      supportedPermissionModes: [
        "supervised",
        "auto_accept_edits",
        "full_access",
      ],
      harnessLabel: "Claude Code",
      catalogSupportedModes: [
        "supervised",
        "auto_accept_edits",
        "auto",
        "full_access",
      ],
    });
    openMenu();

    expect(screen.getByText("Not supported by Claude Code.")).toBeTruthy();
  });

  it("blames the provider (today's fallback) when catalogSupportedModes is null", () => {
    renderPicker({
      supportedPermissionModes: [
        "supervised",
        "auto_accept_edits",
        "full_access",
      ],
      harnessLabel: "Claude Code",
      catalogSupportedModes: null,
    });
    openMenu();

    expect(screen.getByText("Not supported by Claude Code.")).toBeTruthy();
  });

  it("falls back to the generic 'this provider' when harnessLabel is null", () => {
    renderPicker({
      supportedPermissionModes: [
        "supervised",
        "auto_accept_edits",
        "full_access",
      ],
      harnessLabel: null,
      catalogSupportedModes: null,
    });
    openMenu();

    expect(screen.getByText("Not supported by this provider.")).toBeTruthy();
  });
});

describe("<PermissionsPicker /> - Auto option gated on hostKnowsAutoMode", () => {
  function autoMenuItem(): HTMLElement {
    const item = screen
      .getAllByRole("menuitemradio")
      .find(
        (option) =>
          option.querySelector(".font-medium")?.textContent === "Auto",
      );
    if (item === undefined) throw new Error("Auto menu item not found");
    return item;
  }

  it("disables Auto on an unconstrained row when the host cannot spell auto", () => {
    renderPicker({
      supportedPermissionModes: null,
      hostKnowsAutoMode: false,
    });
    openMenu();

    expect(autoMenuItem().hasAttribute("data-disabled")).toBe(true);
  });

  it("enables Auto on the same unconstrained row once the host proves it can spell auto", () => {
    renderPicker({
      supportedPermissionModes: null,
      hostKnowsAutoMode: true,
    });
    openMenu();

    expect(autoMenuItem().hasAttribute("data-disabled")).toBe(false);
  });
});

describe("<PermissionsPicker /> - empty supportedPermissionModes means unconstrained", () => {
  it("leaves every option enabled, with no 'Not supported by' copy, when supportedPermissionModes is []", () => {
    renderPicker({
      supportedPermissionModes: [],
      harnessLabel: "Claude Code",
      catalogSupportedModes: null,
    });
    openMenu();

    for (const option of screen.getAllByRole("menuitemradio")) {
      expect(option.getAttribute("aria-disabled")).not.toBe("true");
    }
    expect(screen.queryByText(/Not supported by/)).toBeNull();
    expect(screen.queryByText("Needs a newer Traycer on this host.")).toBe(
      null,
    );
  });
});

describe("<PermissionsPicker /> - the two modes a person can pick", () => {
  it("offers Auto and Full access only, the safer one first", () => {
    renderPicker({});
    openMenu();

    const items = screen.getAllByRole("menuitemradio");
    expect(
      items.map((item) => item.querySelector(".font-medium")?.textContent),
    ).toEqual(["Auto", "Full access"]);
    expect(
      screen.getByText("Runs routine commands. Asks you about risky ones."),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Runs everything without asking, including deletes and pushes.",
      ),
    ).toBeTruthy();
  });

  it("shows a removed mode as the Auto it runs as on a current host", () => {
    renderPicker({
      value: "supervised",
      supportedPermissionModes: ["auto", "full_access"],
    });

    expect(screen.getByRole("button").getAttribute("aria-label")).toBe(
      "Auto — Experimental",
    );
  });

  it("still names a removed mode a host from before Auto runs", () => {
    renderPicker({
      value: "supervised",
      supportedPermissionModes: [
        "supervised",
        "auto_accept_edits",
        "full_access",
      ],
      hostKnowsAutoMode: false,
    });

    expect(screen.getByRole("button").getAttribute("aria-label")).toBe(
      "Supervised",
    );
  });
});

describe("<PermissionsPicker /> - Auto's Experimental badge and label", () => {
  function menuItemFor(label: string): HTMLElement {
    const item = screen
      .getAllByRole("menuitemradio")
      .find(
        (option) => option.querySelector(".font-medium")?.textContent === label,
      );
    if (item === undefined) throw new Error(`${label} menu item not found`);
    return item;
  }

  it("shows the Experimental badge on the Auto row only", () => {
    renderPicker({});
    openMenu();

    expect(within(menuItemFor("Auto")).getByText("Experimental")).toBeTruthy();
    expect(
      within(menuItemFor("Full access")).queryByText("Experimental"),
    ).toBeNull();
  });

  it("renders no reviewer/model/billing metadata on the Auto row, whatever judgeBilling names", () => {
    renderPicker({
      judgeBilling: {
        kind: "traycer",
        modelLabel: "Sonnet 5",
        effortLabel: null,
      },
    });
    openMenu();

    const autoItem = menuItemFor("Auto");
    // Not just the old "Reviewed by ..." phrasing: the fixture's own model
    // and billing words must be absent too, so a differently-worded successor
    // disclosure (e.g. a later `AutoJudgeLine`-style component) still fails
    // this test rather than slipping past a pattern pinned to retired copy.
    expect(within(autoItem).queryByText(/Reviewed by/)).toBeNull();
    expect(within(autoItem).queryByText(/Sonnet 5/)).toBeNull();
    expect(within(autoItem).queryByText(/uses credits/)).toBeNull();
    // The old component's own hook: this testid no longer exists anywhere in
    // the tree, not just off the Auto row.
    expect(screen.queryByTestId("permission-option-meta")).toBeNull();
  });

  it("names the trigger 'Auto — Experimental' for assistive tech and the tooltip when Auto is selected", () => {
    renderPicker({ value: "auto" });

    const trigger = screen.getByRole("button");
    expect(trigger.getAttribute("aria-label")).toBe("Auto — Experimental");
    expect(within(trigger).getByText("Experimental")).toBeTruthy();
  });

  it("leaves the trigger's accessible name unchanged for a non-Auto mode", () => {
    renderPicker({ value: "full_access" });

    const trigger = screen.getByRole("button");
    expect(trigger.getAttribute("aria-label")).toBe("Full access");
    expect(within(trigger).queryByText("Experimental")).toBeNull();
  });
});

describe("<PermissionsPicker /> - mid-turn notice", () => {
  it("shows the notice when a turn is active and the current value is not auto", () => {
    renderPicker({
      turnActive: true,
      value: "full_access",
      judgeBilling: {
        kind: "traycer",
        modelLabel: "Sonnet 5",
        effortLabel: null,
      },
    });
    openMenu();

    expect(
      screen.getByTestId("permission-option-mid-turn-notice").textContent,
    ).toBe("Switches now. Anything already waiting still asks you.");
  });

  it("is absent when no turn is active", () => {
    renderPicker({ turnActive: false, value: "full_access" });
    openMenu();

    expect(
      screen.queryByTestId("permission-option-mid-turn-notice"),
    ).toBeNull();
  });

  it("is absent when a turn is active but the current value is already auto", () => {
    renderPicker({ turnActive: true, value: "auto" });
    openMenu();

    expect(
      screen.queryByTestId("permission-option-mid-turn-notice"),
    ).toBeNull();
  });
});

describe("<PermissionsPicker /> - Auto mid-turn", () => {
  function autoMenuItem(): HTMLElement {
    const item = screen
      .getAllByRole("menuitemradio")
      .find(
        (option) =>
          option.querySelector(".font-medium")?.textContent === "Auto",
      );
    if (item === undefined) throw new Error("Auto menu item not found");
    return item;
  }

  // The host binds Traycer's judge for the rest of the turn whichever judge
  // the person picked, so Auto is the way to tighten a running turn.
  it.each<[string, AutoJudgeBilling | null]>([
    [
      "provider-native",
      { kind: "provider-native", harnessId: "claude", harnessLabel: "Claude" },
    ],
    ["unsettled", null],
  ])(
    "offers Auto with the mid-turn notice for %s billing",
    (_name, judgeBilling) => {
      const onChange = vi.fn();
      renderPicker({
        judgeBilling,
        turnActive: true,
        value: "full_access",
        onChange,
      });
      openMenu();

      expect(autoMenuItem().hasAttribute("data-disabled")).toBe(false);
      expect(
        screen.getByTestId("permission-option-mid-turn-notice").textContent,
      ).toBe("Switches now. Anything already waiting still asks you.");
      fireEvent.click(autoMenuItem());
      expect(onChange).toHaveBeenCalledWith("auto");
    },
  );

  it("shows the no-judge description in place of the ordinary one when billing is blocked", () => {
    renderPicker({
      judgeBilling: { kind: "blocked" },
      turnActive: false,
      value: "full_access",
    });
    openMenu();

    const item = autoMenuItem();
    expect(item.hasAttribute("data-disabled")).toBe(false);
    expect(item.textContent).toContain(AUTO_JUDGE_UNAVAILABLE_DESCRIPTION);
  });

  it("keeps the no-judge description alongside the mid-turn notice for blocked billing during a turn", () => {
    renderPicker({
      judgeBilling: { kind: "blocked" },
      turnActive: true,
      value: "full_access",
    });
    openMenu();

    const item = autoMenuItem();
    expect(item.hasAttribute("data-disabled")).toBe(false);
    expect(item.textContent).toContain(AUTO_JUDGE_UNAVAILABLE_DESCRIPTION);
    expect(
      screen.getByTestId("permission-option-mid-turn-notice").textContent,
    ).toBe("Switches now. Anything already waiting still asks you.");
  });

  it("lets an unsupported reason win over the blocked no-judge description", () => {
    renderPicker({
      judgeBilling: { kind: "blocked" },
      supportedPermissionModes: null,
      catalogSupportedModes: ["supervised", "auto_accept_edits", "full_access"],
      hostKnowsAutoMode: false,
    });
    openMenu();

    const item = autoMenuItem();
    expect(item.hasAttribute("data-disabled")).toBe(true);
    expect(item.textContent).not.toContain(AUTO_JUDGE_UNAVAILABLE_DESCRIPTION);
    expect(item.textContent).toContain("Needs a newer Traycer on this host.");
  });
});

describe("<PermissionsPicker /> - trailing 'Permission settings…' item", () => {
  it("renders the item after a separator when a callback is given, and calls it on select", () => {
    const onOpenPermissionSettings = vi.fn();
    renderPicker({ onOpenPermissionSettings });
    openMenu();

    const item = screen.getByRole("menuitem", { name: "Permission settings…" });
    expect(item).toBeTruthy();

    fireEvent.click(item);

    expect(onOpenPermissionSettings).toHaveBeenCalledTimes(1);
  });

  it("renders no trailing item when onOpenPermissionSettings is null (the Settings default-mode row)", () => {
    renderPicker({ onOpenPermissionSettings: null });
    openMenu();

    expect(
      screen.queryByRole("menuitem", { name: "Permission settings…" }),
    ).toBeNull();
  });
});

describe("<PermissionsPicker /> - Max Mode judge suffix", () => {
  function menuItemFor(label: string): HTMLElement {
    const item = screen
      .getAllByRole("menuitemradio")
      .find(
        (option) => option.querySelector(".font-medium")?.textContent === label,
      );
    if (item === undefined) throw new Error(`no "${label}" menu item`);
    return item;
  }
  const autoMenuItem = () => menuItemFor("Auto");

  const providerBilling = (maxModeListed: boolean): AutoJudgeBilling => ({
    kind: "provider",
    harnessId: "cursor",
    harnessLabel: "Cursor",
    modelLabel: "Example",
    effortLabel: "High",
    maxModeListed,
  });

  it("appends '· Max Mode' to the Auto row when the judge selection is listed", () => {
    renderPicker({ judgeBilling: providerBilling(true) });
    openMenu();

    expect(within(autoMenuItem()).getByText(/·\s*Max Mode/)).toBeTruthy();
    expect(
      within(menuItemFor("Full access")).queryByText(/Max Mode/),
    ).toBeNull();
  });

  it("shows no Max Mode text when the provider judge is not listed", () => {
    renderPicker({ judgeBilling: providerBilling(false) });
    openMenu();

    expect(within(autoMenuItem()).queryByText(/Max Mode/)).toBeNull();
  });

  it.each<[string, AutoJudgeBilling | null]>([
    ["traycer", { kind: "traycer", modelLabel: "Sonnet 5", effortLabel: null }],
    ["blocked", { kind: "blocked" }],
    ["unknown (null)", null],
  ])("shows no Max Mode text for %s billing", (_name, judgeBilling) => {
    renderPicker({ judgeBilling });
    openMenu();

    expect(within(autoMenuItem()).queryByText(/Max Mode/)).toBeNull();
  });
});

describe("<PermissionsPicker /> - opened by keyboard", () => {
  const BEFORE_AUTO = {
    supportedPermissionModes: [
      "supervised",
      "auto_accept_edits",
      "full_access",
    ],
    hostKnowsAutoMode: false,
  } as const;

  afterEach(() => {
    useFeatureAnnouncementsStore.setState({ consumed: {} });
  });

  async function openByKeyboard(
    overrides: Partial<RenderPickerOptions>,
  ): Promise<UserEvent> {
    renderPicker(overrides);
    const user = userEvent.setup();
    screen.getByRole("button").focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
    return user;
  }

  it.each([
    { state: "Full access", value: "full_access", focused: "Full access" },
    { state: "Auto", value: "auto", focused: "Auto" },
    {
      state: "a removed mode that runs as Auto",
      value: "supervised",
      focused: "Auto",
    },
  ] as const)(
    "opens on the mode in force and Enter keeps it, with $state saved",
    async ({ value, focused }) => {
      useFeatureAnnouncementsStore
        .getState()
        .consume("permission-modes-removed");
      const onChange = vi.fn();
      const user = await openByKeyboard({ value, onChange });
      await waitFor(() => {
        expect(
          document.activeElement?.querySelector(".font-medium")?.textContent,
        ).toBe(focused);
      });

      await user.keyboard("{Enter}");

      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
      expect(onChange).not.toHaveBeenCalled();
    },
  );

  // Full access is saved, and this provider only runs Auto: the menu shows
  // Auto, and picking it must save it.
  const ONLY_AUTO = {
    value: "full_access",
    supportedPermissionModes: ["auto"],
  } as const;

  it("takes a click on the mode it shows in place of the saved one", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    renderPicker({ ...ONLY_AUTO, onChange });
    await user.click(screen.getByRole("button"));
    await user.click(
      await screen.findByRole("menuitemradio", { name: /Auto/ }),
    );
    expect(onChange).toHaveBeenCalledExactlyOnceWith("auto");
  });

  it("takes that mode by keyboard once the person has moved, and not on the Enter after opening", async () => {
    const onChange = vi.fn();
    const user = await openByKeyboard({ ...ONLY_AUTO, onChange });
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(onChange).not.toHaveBeenCalled();

    screen.getByRole("button").focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
    await user.keyboard("{ArrowDown}{Home}{Enter}");
    expect(onChange).toHaveBeenCalledExactlyOnceWith("auto");
  });

  it("opens on no mode where the host runs a removed one, and the arrows still reach the rest", async () => {
    const onChange = vi.fn();
    const user = await openByKeyboard({
      ...BEFORE_AUTO,
      value: "supervised",
      onChange,
    });
    const menu = screen.getByRole("menu");
    await waitFor(() => {
      expect(document.activeElement).toBe(menu);
    });

    await user.keyboard("{Enter}");
    expect(onChange).not.toHaveBeenCalled();

    await user.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledExactlyOnceWith("full_access");
  });
});

describe("<PermissionsPicker /> - removed modes notice", () => {
  afterEach(() => {
    useSettingsStore.setState({ defaultPermissionWasRemoved: false });
    useFeatureAnnouncementsStore.setState({ consumed: {} });
  });

  it("tells a person whose saved default was removed, until they say they got it", () => {
    useSettingsStore.setState({ defaultPermissionWasRemoved: true });
    renderPicker({ value: "auto" });
    openMenu();

    expect(
      screen.getByTestId("removed-permission-modes-notice").textContent,
    ).toBe(
      "Supervised and Auto-accept edits are gone. Auto replaces them: it runs routine commands and asks you about risky ones.",
    );
    // Read with the menu's name, since focus starts past it, on Got it.
    expect(screen.getByRole("menu").getAttribute("aria-describedby")).toBe(
      screen.getByTestId("removed-permission-modes-notice").id,
    );
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    cleanup();

    renderPicker({ value: "auto" });
    openMenu();
    expect(
      screen.getByTestId("removed-permission-modes-notice"),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Got it" }));
    cleanup();

    renderPicker({ value: "auto" });
    openMenu();
    expect(screen.queryByTestId("removed-permission-modes-notice")).toBeNull();
  });

  it.each(["auto", "full_access"] as const)(
    "opens by keyboard on Got it over %s, so Enter without moving changes no mode",
    async (value) => {
      useSettingsStore.setState({ defaultPermissionWasRemoved: true });
      const onChange = vi.fn();
      renderPicker({ value, onChange });
      const user = userEvent.setup();

      screen.getByRole("button").focus();
      await user.keyboard("{Enter}");
      const gotIt = await screen.findByRole("menuitem", { name: "Got it" });
      await waitFor(() => {
        expect(document.activeElement).toBe(gotIt);
      });
      await user.keyboard("{Enter}");
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
      expect(onChange).not.toHaveBeenCalled();
    },
  );

  it("says nothing to a person who never used a removed mode", () => {
    renderPicker({ value: "full_access" });
    openMenu();

    expect(screen.queryByTestId("removed-permission-modes-notice")).toBeNull();
  });
});

describe("<PermissionsPicker /> - closeFocus='composer'", () => {
  it("does not fall back to an inactive split partner in the focused surface when closing with no active composer", async () => {
    const partner = document.createElement("textarea");
    document.body.append(partner);
    const partnerFocus = vi.fn();
    const unregisterPartner = registerComposerFocus(
      "inactive-split-partner",
      {
        focus: (isCurrent) => {
          partnerFocus();
          if (isCurrent()) partner.focus();
        },
        containsActiveElement: (activeElement) => activeElement === partner,
        isEligible: () => partner.isConnected,
      },
      false,
      () => true,
    );

    try {
      renderPicker({ closeFocus: "composer" });
      openMenu();

      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });

      expect(partnerFocus).not.toHaveBeenCalled();
      expect(document.activeElement).not.toBe(partner);
    } finally {
      unregisterPartner();
      partner.remove();
    }
  });

  it("returns focus to its owning composer surface even when another active composer is registered ahead of it", async () => {
    const inlineEdit = document.createElement("textarea");
    const owningComposer = document.createElement("textarea");
    document.body.append(inlineEdit, owningComposer);
    const inlineEditFocus = vi.fn();
    const owningFocus = vi.fn();
    const unregisterInlineEdit = registerComposerFocus(
      "inline-edit-surface",
      {
        focus: (isCurrent) => {
          inlineEditFocus();
          if (isCurrent()) inlineEdit.focus();
        },
        containsActiveElement: (activeElement) => activeElement === inlineEdit,
        isEligible: () => inlineEdit.isConnected,
      },
      true,
      () => true,
    );
    const unregisterOwning = registerComposerFocus(
      "owning-composer-surface",
      {
        focus: (isCurrent) => {
          owningFocus();
          if (isCurrent()) owningComposer.focus();
        },
        containsActiveElement: (activeElement) =>
          activeElement === owningComposer,
        isEligible: () => owningComposer.isConnected,
      },
      true,
      () => true,
    );

    try {
      render(
        <ComposerFocusSurfaceContext value="owning-composer-surface">
          <PermissionsPicker
            value={DEFAULT_RENDER_PICKER_OPTIONS.value}
            disabled={false}
            onChange={DEFAULT_RENDER_PICKER_OPTIONS.onChange}
            supportedPermissionModes={
              DEFAULT_RENDER_PICKER_OPTIONS.supportedPermissionModes
            }
            harnessLabel={DEFAULT_RENDER_PICKER_OPTIONS.harnessLabel}
            catalogSupportedModes={
              DEFAULT_RENDER_PICKER_OPTIONS.catalogSupportedModes
            }
            hostKnowsAutoMode={DEFAULT_RENDER_PICKER_OPTIONS.hostKnowsAutoMode}
            turnActive={DEFAULT_RENDER_PICKER_OPTIONS.turnActive}
            judgeBilling={DEFAULT_RENDER_PICKER_OPTIONS.judgeBilling}
            closeFocus="composer"
            interactive
            onOpenPermissionSettings={
              DEFAULT_RENDER_PICKER_OPTIONS.onOpenPermissionSettings
            }
          />
        </ComposerFocusSurfaceContext>,
      );
      openMenu();

      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });

      expect(owningFocus).toHaveBeenCalledTimes(1);
      expect(inlineEditFocus).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(owningComposer);
    } finally {
      unregisterInlineEdit();
      unregisterOwning();
      inlineEdit.remove();
      owningComposer.remove();
    }
  });
});
