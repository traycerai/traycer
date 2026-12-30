import {
  installProvidersPanelHooks,
  render,
  selectTab,
  type SetEnabledVariables,
  type ProvidersListEnvelope,
  providerMocks,
  settingsFileMocks,
  defaultCatalogHarnesses,
  guiHarnessesCatalogMock,
  hostScopeMocks,
  openCodeCandidates,
  providerState,
  providerStateWithAuth,
  sampleMcp,
  fullTabs,
  cursorTabs,
  envOnlyTabs,
  profile,
  openProfilesTab,
  desktopProviderNav,
  railProviderRow,
  openProviderLink,
} from "./providers-settings-panel-fixture";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderCliState,
} from "@traycer/protocol/host/provider-schemas";
import type { ProviderNativeCapabilities } from "@traycer/protocol/host/provider-native-schemas";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { agentGuiListHarnessesV91 } from "@traycer/protocol/host/agent/gui/contracts";
import { providersMutationKeys } from "@/lib/query-keys";
import { providersListQueryKey } from "@/lib/query-keys/providers-query-keys";
import {
  PROVIDER_SETTINGS_UNREADABLE_COPY,
  PROVIDER_SETTINGS_UNREADABLE_MESSAGE_PREFIX,
} from "@/lib/providers/provider-settings-unreadable-error";
import { PersonalPageContext } from "@/components/settings/personal/personal-page-context";
import {
  act,
  cleanup,
  fireEvent,
  queries,
  render as rtlRender,
  screen,
  waitFor,
  within,
  type BoundFunctions,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { ProvidersLayout } from "@/components/settings/panels/providers-layout";
import {
  PROVIDER_SETTINGS_RESET_CONSENT,
  PROVIDER_SETTINGS_RESET_LABEL,
  PROVIDER_SETTINGS_RESET_TITLE,
  PROVIDER_SETTINGS_UNUSABLE_COPY,
} from "@/components/settings/panels/provider-settings-reset-action";
import {
  providerRowResetLabel,
  providerRowUnreadableCopy,
} from "@/components/settings/panels/provider-row-reset-copy";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

function firstSetEnabledCall(): SetEnabledVariables {
  const call = providerMocks.setEnabledMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected setEnabled call.");
  return call[0];
}

// A runner host binding some tests still render with; openLink no longer
// branches on it, but other rendered surfaces may still read it.
function createRunnerHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://auth.example/sign-in",
    authnBaseUrl: "https://auth.example",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

/**
 * The provider header and tab rail are PINNED rows; only the active tab's body
 * scrolls.
 *
 * Asserted structurally (what contains what) plus the one class that carries
 * the mechanism, because jsdom has no layout engine - it reports every element
 * as 0×0 and never computes an overflow, so "does this scroll?" has no
 * observable answer here beyond the declaration. The containment checks are the
 * load-bearing half: the regression this guards against is the rail or the
 * header drifting back INSIDE the scroll box, which is exactly a parent/child
 * relationship and is checked as one.
 */
function expectPinnedRailLayout(): void {
  const panel = screen.getByRole("tabpanel");
  expect(panel.className).toContain("overflow-y-auto");

  // The rail must be a SIBLING of the scrolling body, not a descendant of it -
  // a sticky-positioned rail inside the scroll box would satisfy neither this
  // nor the background constraint that motivated the flex layout.
  const list = screen.getByRole("tablist");
  expect(panel.contains(list)).toBe(false);

  // Same for the provider header. `openProfilesTab` has run, so the enable
  // switch is the header's stable anchor regardless of which tab is active.
  expect(panel.contains(screen.getByRole("switch"))).toBe(false);

  // ...and nothing else scrolls above it, which is what made the pin possible:
  // the column that used to own `overflow-y-auto` must have handed it over.
  const scrollers: string[] = [];
  for (
    let node: HTMLElement | null = panel.parentElement;
    node !== null;
    node = node.parentElement
  ) {
    if (node.className.includes("overflow-y-auto")) {
      scrollers.push(node.className);
    }
  }
  // The provider rail `<nav>` is a sibling, never an ancestor, so it is not in
  // this chain.
  expect(scrollers).toEqual([]);
}

/**
 * The phone's provider list, read after narrowing the window to a phone: the
 * list is built only at a phone width. Narrowing keeps the open provider's
 * detail in view, so Back opens the list.
 */
function phoneProviderLabelsAfterNarrowing(): readonly string[] {
  const previousWidth = window.innerWidth;
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: 390,
  });
  try {
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    fireEvent.click(screen.getByTestId("providers-phone-back"));
    return Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        "[data-settings-provider-id]",
      ),
    )
      .filter((button) => button.closest('[class*="md:hidden"]') !== null)
      .map((button) => {
        const title = button.querySelector(":scope > span > span");
        return title instanceof HTMLElement ? visibleButtonText(title) : "";
      })
      .filter((label) => label.length > 0);
  } finally {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: previousWidth,
    });
  }
}

function isRailChrome(button: HTMLElement): boolean {
  const label = button.getAttribute("aria-label") ?? "";
  if (label.startsWith("Filter providers")) return true;
  if (label === "Clear provider search") return true;
  return false;
}

/**
 * Name and subtitle are sibling elements, so `textContent` glues them
 * together. Skip `aria-hidden` icons and join the remaining text the way the
 * button's accessible name does.
 */
function visibleButtonText(button: HTMLElement): string {
  const parts: string[] = [];
  const walk = (node: Node): void => {
    if (
      node instanceof Element &&
      node.getAttribute("aria-hidden") === "true"
    ) {
      return;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
      if (text.length > 0) parts.push(text);
      return;
    }
    for (const child of node.childNodes) walk(child);
  };
  walk(button);
  return parts.join(" ");
}

/**
 * Provider rows currently in the desktop rail, in rendered order. The nav
 * also holds search, filter and clear; those are not rows.
 * Returns `[]` when the filtered rail has no provider buttons.
 */
function railProviderNames(): readonly string[] {
  const buttons = within(desktopProviderNav(false)).queryAllByRole("button");
  return buttons
    .filter((button) => !isRailChrome(button))
    .map((button) => visibleButtonText(button));
}
describe("<ProvidersSettingsPanel />", () => {
  installProvidersPanelHooks();

  describe("Reset provider settings", () => {
    const READ_FAULT_MESSAGE = `${PROVIDER_SETTINGS_UNREADABLE_MESSAGE_PREFIX}: EIO reading config/provider-overrides.json`;

    function renderPanel(): void {
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
    }

    function failListWithReadFault(): void {
      providerMocks.listResult.isError = true;
      providerMocks.listResult.error = {
        message: READ_FAULT_MESSAGE,
        code: "RPC_ERROR",
      };
    }

    function openResetDialog(): HTMLElement {
      fireEvent.click(
        screen.getByRole("button", { name: PROVIDER_SETTINGS_RESET_LABEL }),
      );
      return screen.getByRole("dialog", {
        name: PROVIDER_SETTINGS_RESET_TITLE,
      });
    }

    it("offers the reset above the providers when the host reports the whole settings file unreadable", () => {
      settingsFileMocks.statusData = {
        unreadable: true,
        unreadableProviderIds: [],
      };

      renderPanel();

      const alert = screen.getByRole("alert");
      expect(
        within(alert).getByText(PROVIDER_SETTINGS_UNUSABLE_COPY),
      ).toBeDefined();
      expect(
        within(alert).getByRole("button", {
          name: PROVIDER_SETTINGS_RESET_LABEL,
        }),
      ).toBeDefined();
      const providers = desktopProviderNav(false);
      expect(
        alert.compareDocumentPosition(providers) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("offers no reset when the status answer is not unreadable (one malformed row, or a healthy file)", () => {
      settingsFileMocks.statusData = {
        unreadable: false,
        unreadableProviderIds: [],
      };

      renderPanel();

      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByText(PROVIDER_SETTINGS_UNUSABLE_COPY)).toBeNull();
      expect(
        screen.queryByRole("button", { name: PROVIDER_SETTINGS_RESET_LABEL }),
      ).toBeNull();
    });

    it("offers the reset beside Retry on the read-fault card", () => {
      failListWithReadFault();

      renderPanel();

      expect(screen.getByText(PROVIDER_SETTINGS_UNREADABLE_COPY)).toBeDefined();
      expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
      expect(
        screen.getByRole("button", { name: PROVIDER_SETTINGS_RESET_LABEL }),
      ).toBeDefined();
    });

    it.each([
      [["providers.settingsFile.status"]],
      [
        [
          "providers.settingsFile.reset",
          "providers.settingsFile.resetProvider",
        ],
      ],
    ])(
      "offers no reset and never asks for the status when the host does not advertise %j",
      (missing) => {
        for (const method of missing) {
          settingsFileMocks.unsupportedMethods.add(method);
        }
        settingsFileMocks.statusData = {
          unreadable: true,
          unreadableProviderIds: [],
        };

        renderPanel();

        expect(screen.queryByRole("alert")).toBeNull();
        expect(
          screen.queryByRole("button", { name: PROVIDER_SETTINGS_RESET_LABEL }),
        ).toBeNull();
        expect(settingsFileMocks.statusEnabledArgs).not.toContain(true);
      },
    );

    it("offers no reset on the read-fault card when the host does not advertise the methods", () => {
      settingsFileMocks.unsupportedMethods.add("providers.settingsFile.status");
      settingsFileMocks.unsupportedMethods.add("providers.settingsFile.reset");
      settingsFileMocks.unsupportedMethods.add(
        "providers.settingsFile.resetProvider",
      );
      failListWithReadFault();

      renderPanel();

      expect(screen.getByText(PROVIDER_SETTINGS_UNREADABLE_COPY)).toBeDefined();
      expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
      expect(
        screen.queryByRole("button", { name: PROVIDER_SETTINGS_RESET_LABEL }),
      ).toBeNull();
      expect(settingsFileMocks.statusEnabledArgs).not.toContain(true);
    });

    it("asks for consent in a dialog and sends nothing until it is confirmed", () => {
      settingsFileMocks.statusData = {
        unreadable: true,
        unreadableProviderIds: [],
      };
      renderPanel();

      const dialog = openResetDialog();

      expect(
        within(dialog).getByText(PROVIDER_SETTINGS_RESET_CONSENT),
      ).toBeDefined();
      expect(settingsFileMocks.resetMutate).not.toHaveBeenCalled();
    });

    it("sends nothing when the dialog is cancelled", () => {
      settingsFileMocks.statusData = {
        unreadable: true,
        unreadableProviderIds: [],
      };
      renderPanel();

      const dialog = openResetDialog();
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

      expect(settingsFileMocks.resetMutate).not.toHaveBeenCalled();
      expect(
        screen.queryByRole("dialog", { name: PROVIDER_SETTINGS_RESET_TITLE }),
      ).toBeNull();
    });

    it("sends exactly one reset with empty params on confirm, and closes the dialog once it settles", () => {
      settingsFileMocks.statusData = {
        unreadable: true,
        unreadableProviderIds: [],
      };
      renderPanel();

      const dialog = openResetDialog();
      fireEvent.click(
        within(dialog).getByRole("button", {
          name: PROVIDER_SETTINGS_RESET_LABEL,
        }),
      );

      expect(settingsFileMocks.resetMutate).toHaveBeenCalledTimes(1);
      const call = settingsFileMocks.resetMutate.mock.calls.at(0);
      if (call === undefined) throw new Error("Expected a reset request.");
      expect(call[0]).toEqual({});
      act(() => {
        call[1].onSettled();
      });
      expect(
        screen.queryByRole("dialog", { name: PROVIDER_SETTINGS_RESET_TITLE }),
      ).toBeNull();
    });

    it("sends the reset from the read-fault card too", () => {
      failListWithReadFault();
      renderPanel();

      const dialog = openResetDialog();
      fireEvent.click(
        within(dialog).getByRole("button", {
          name: PROVIDER_SETTINGS_RESET_LABEL,
        }),
      );

      expect(settingsFileMocks.resetMutate).toHaveBeenCalledTimes(1);
      expect(settingsFileMocks.resetMutate.mock.calls.at(0)?.[0]).toEqual({});
    });

    describe("one unreadable provider row", () => {
      const LABEL = PROVIDER_DISPLAY_NAMES.opencode;

      it("offers that provider's own reset above the providers, and not the whole-file reset", () => {
        settingsFileMocks.statusData = {
          unreadable: false,
          unreadableProviderIds: ["opencode"],
        };

        renderPanel();

        const alert = screen.getByRole("alert");
        expect(
          within(alert).getByText(providerRowUnreadableCopy(LABEL)),
        ).toBeDefined();
        expect(
          within(alert).getByRole("button", {
            name: providerRowResetLabel(LABEL),
          }),
        ).toBeDefined();
        expect(
          screen.queryByRole("button", { name: PROVIDER_SETTINGS_RESET_LABEL }),
        ).toBeNull();
        const providers = desktopProviderNav(false);
        expect(
          alert.compareDocumentPosition(providers) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      });

      it("sends one reset naming only that provider on confirm, and closes the dialog once it settles", () => {
        settingsFileMocks.statusData = {
          unreadable: false,
          unreadableProviderIds: ["opencode"],
        };
        renderPanel();

        fireEvent.click(
          screen.getByRole("button", { name: providerRowResetLabel(LABEL) }),
        );
        const dialog = screen.getByRole("dialog", {
          name: `${providerRowResetLabel(LABEL)}?`,
        });
        expect(settingsFileMocks.resetProviderMutate).not.toHaveBeenCalled();
        fireEvent.click(
          within(dialog).getByRole("button", {
            name: providerRowResetLabel(LABEL),
          }),
        );

        expect(settingsFileMocks.resetProviderMutate).toHaveBeenCalledTimes(1);
        const call = settingsFileMocks.resetProviderMutate.mock.calls.at(0);
        if (call === undefined) throw new Error("Expected a reset request.");
        expect(call[0]).toEqual({ providerId: "opencode" });
        act(() => {
          call[1].onSettled();
        });
        expect(
          screen.queryByRole("dialog", {
            name: `${providerRowResetLabel(LABEL)}?`,
          }),
        ).toBeNull();
        expect(settingsFileMocks.resetMutate).not.toHaveBeenCalled();
      });

      it("shows only the whole-file reset while the whole document is unusable", () => {
        settingsFileMocks.statusData = {
          unreadable: true,
          unreadableProviderIds: ["opencode"],
        };

        renderPanel();

        expect(
          screen.getByRole("button", { name: PROVIDER_SETTINGS_RESET_LABEL }),
        ).toBeDefined();
        expect(
          screen.queryByRole("button", { name: providerRowResetLabel(LABEL) }),
        ).toBeNull();
      });

      it("shows nothing for an id the host names that this list has no provider for", () => {
        settingsFileMocks.statusData = {
          unreadable: false,
          unreadableProviderIds: ["some-future-provider"],
        };

        renderPanel();

        expect(screen.queryByRole("alert")).toBeNull();
      });

      it("offers no per-provider reset, but still reads the status, when the host lacks only resetProvider", () => {
        settingsFileMocks.unsupportedMethods.add(
          "providers.settingsFile.resetProvider",
        );
        settingsFileMocks.statusData = {
          unreadable: false,
          unreadableProviderIds: ["opencode"],
        };

        renderPanel();

        expect(screen.queryByRole("alert")).toBeNull();
        expect(settingsFileMocks.statusEnabledArgs).toContain(true);
      });

      it("reads the status for the per-provider reset alone when the host lacks the whole-file reset", () => {
        settingsFileMocks.unsupportedMethods.add(
          "providers.settingsFile.reset",
        );
        settingsFileMocks.statusData = {
          unreadable: false,
          unreadableProviderIds: ["opencode"],
        };

        renderPanel();

        expect(
          screen.getByRole("button", { name: providerRowResetLabel(LABEL) }),
        ).toBeDefined();
      });
    });
  });

  it("says Traycer Inference's switch changes this computer only, on its row alone", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    // OpenCode, ranked first, is selected: its row says nothing of the kind.
    expect(screen.queryByText(/this computer only/)).toBeNull();

    fireEvent.click(railProviderRow(/Traycer/i, false));

    expect(
      screen.getByText(
        "Traycer's managed harness uses the selected OpenCode CLI binary. Turning it on or off changes this computer only.",
      ),
    ).toBeDefined();
  });

  it("lists OpenCode CLI candidates for Traycer and mutates Traycer selection", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    fireEvent.click(railProviderRow(/Traycer/i, false));
    // CLI candidates live on CLI & Args; Profiles & Limits leads the tab order.
    selectTab("CLI & Args");

    expect(screen.getByText("/usr/local/bin/opencode")).toBeDefined();

    fireEvent.click(
      screen.getByRole("radio", {
        name: "Select /usr/local/bin/opencode",
      }),
    );

    expect(providerMocks.setSelectionMutate).toHaveBeenCalledWith({
      providerId: "traycer",
      selection: { kind: "path" },
    });
  });

  it("shows the CLI & Args tab and empty-state notice for amp (no longer id-hidden)", () => {
    // hidesCliCandidates(amp||cursor) used to suppress this whole tab on the
    // premise that those two have no user-selectable binary. Both spawn the
    // Traycer-resolved binary for MCP write verbs, so the table is the only
    // route out of the dead end when nothing is on PATH.
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "amp",
          selected: { kind: "path" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: {
            supportedTabs: ["general", "env", "mcp", "plugins", "skills"],
            mcp: sampleMcp,
            plugins: null,
            skills: null,
            modelProviders: null,
          },
          apiKey: { supported: true, configured: false, source: null },
        }),
      ],
    };

    render(
      <RunnerHostContext.Provider value={createRunnerHost()}>
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>
      </RunnerHostContext.Provider>,
    );

    expect(
      screen.getByRole("tab", { name: "Account" }).getAttribute("data-state"),
    ).toBe("active");
    expect(screen.queryByRole("region", { name: "Key" })).toBeNull();
    expect(
      within(screen.getByRole("tabpanel")).getByLabelText("API key"),
    ).toBeDefined();
    expect(
      within(screen.getByRole("tabpanel")).getByRole("button", {
        name: "Save",
      }),
    ).toBeDefined();
    expect(screen.getByRole("tab", { name: "CLI & Args" })).toBeDefined();
    selectTab("CLI & Args");
    expect(
      screen.getByText(
        "No Amp CLI was found on this computer, and Traycer ships no bundled copy of it. Install it, or add its path below.",
      ),
    ).toBeDefined();
    expect(
      screen.getByRole("link", { name: "Amp installation guide" }),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Add custom path" }),
    ).toBeDefined();
  });

  it("offers the pack's version menu on the computer's own CLI & Args", () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "claude-code",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/claude",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            nativeCapabilities: {
              supportedTabs: ["general", "env"],
              mcp: null,
              plugins: null,
              skills: null,
              modelProviders: null,
            },
          }),
          packId: "claude-pack",
          managedVersions: {
            autoDownload: true,
            pinnedVersion: null,
            updateAvailable: null,
            sharedWithProviders: [],
            totalSizeBytes: null,
            available: [],
          },
        },
      ],
    };

    render(
      <RunnerHostContext.Provider value={createRunnerHost()}>
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>
      </RunnerHostContext.Provider>,
    );
    selectTab("CLI & Args");

    expect(
      screen.getByRole("button", { name: "claude-pack CLI version" }),
    ).toBeDefined();
  });

  it("shows the CLI & Args tab and candidates table for cursor when a path is available", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "cursor",
          selected: { kind: "path" },
          candidates: [
            {
              kind: "path",
              path: "/usr/local/bin/cursor-agent",
              version: "0.50.0",
              available: true,
              versionPending: false,
            },
          ],
          envOverrides: [],
          nativeCapabilities: {
            supportedTabs: [
              "general",
              "env",
              "usage",
              "mcp",
              "plugins",
              "skills",
            ],
            mcp: {
              ...sampleMcp,
              perToolBacking: "degraded-server-level",
              instructionsSource: "none",
            },
            plugins: {
              addModes: ["read-only"],
              marketplaceBrowse: false,
              actionScopes: {
                list: ["global"],
                add: [],
                remove: [],
                setEnabled: [],
              },
              traycerSessionToolsNotice: true,
              openChatsApplyNextMessage: false,
            },
            skills: null,
            modelProviders: null,
          },
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByRole("tab", { name: "CLI & Args" })).toBeDefined();
    selectTab("CLI & Args");
    expect(
      screen.getByRole("radio", {
        name: "Select /usr/local/bin/cursor-agent",
      }),
    ).toBeDefined();
    expect(
      screen.queryByText(/No Cursor CLI was found on this machine/),
    ).toBeNull();
  });

  it("selects Hermes' PATH candidate without rendering a bundled row", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "hermes",
          selected: { kind: "path" },
          candidates: [
            {
              kind: "path",
              path: "/usr/local/bin/hermes",
              version: "0.1.0",
              available: true,
              versionPending: false,
            },
          ],
          envOverrides: [],
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    selectTab("CLI & Args");

    const pathRadio = screen.getByRole<HTMLInputElement>("radio", {
      name: "Select /usr/local/bin/hermes",
    });
    expect(pathRadio.checked).toBe(true);
    expect(
      screen.queryByRole("radio", { name: "Select bundled binary" }),
    ).toBeNull();
  });

  it("shows Hermes' PATH-only not-found guidance without a bundled row", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "hermes",
          selected: { kind: "path" },
          candidates: [],
          envOverrides: [],
        }),
      ],
    };

    render(
      <RunnerHostContext.Provider value={createRunnerHost()}>
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>
      </RunnerHostContext.Provider>,
    );

    selectTab("CLI & Args");

    expect(
      screen.getByText(
        "No Hermes Agent CLI was found on this computer, and Traycer ships no bundled copy of it. Install it, or add its path below.",
      ),
    ).toBeDefined();
    const guide = screen.getByRole("link", {
      name: "Hermes Agent installation guide",
    });
    expect(guide.getAttribute("href")).toBe(
      "https://hermes-agent.nousresearch.com/docs/getting-started/installation",
    );
    fireEvent.click(guide);
    expect(providerMocks.openLink).toHaveBeenCalledWith(
      "https://hermes-agent.nousresearch.com/docs/getting-started/installation",
      "docs",
      null,
    );
    expect(
      screen.getByRole("button", { name: "Add custom path" }),
    ).toBeDefined();
    expect(
      screen.queryByRole("radio", { name: "Select bundled binary" }),
    ).toBeNull();
  });

  it("orders the provider rail by the default provider order", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "openrouter",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
        providerState({
          providerId: "qwen",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
        providerState({
          providerId: "droid",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
        providerState({
          providerId: "kilocode",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
        providerState({
          providerId: "claude-code",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
        providerState({
          providerId: "copilot",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByRole("list", { name: "Providers" })).toBeNull();
    expect(railProviderNames()).toEqual([
      "Codex local sign-in",
      "Claude Code local sign-in",
      "OpenRouter local sign-in",
      "Droid local sign-in",
      "Cursor local sign-in",
      "Copilot local sign-in",
      "Kilo Code local sign-in",
      "Qwen Code local sign-in",
    ]);
    expect(phoneProviderLabelsAfterNarrowing()).toEqual([
      "Codex",
      "Claude Code",
      "OpenRouter",
      "Droid",
      "Cursor",
      "Copilot",
      "Kilo Code",
      "Qwen Code",
    ]);
  });

  it("narrows only the desktop rail to providers matching the search", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    fireEvent.change(
      screen.getByRole("textbox", { name: "Search providers" }),
      { target: { value: "open" } },
    );

    expect(railProviderNames()).toEqual([
      "OpenCode local sign-in",
      "OpenRouter local sign-in",
    ]);
    expect(
      within(desktopProviderNav(false)).queryByRole("button", {
        name: "Add provider",
      }),
    ).toBeNull();
    expect(screen.getByText("OpenCode CLI agent.")).toBeDefined();
  });

  it("renders configured, unavailable, and pending auth statuses", () => {
    providerMocks.listResult.data = {
      providers: [
        providerStateWithAuth(
          {
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
          },
          {
            status: "configured",
            badgeText: "Codex API Key",
            label: null,
            detail: null,
          },
          false,
        ),
        providerStateWithAuth(
          {
            providerId: "cursor",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
          },
          {
            status: "unavailable",
            badgeText: null,
            label: null,
            detail: "network failed",
          },
          false,
        ),
        providerStateWithAuth(
          {
            providerId: "qwen",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
          },
          {
            status: "authenticated",
            badgeText: null,
            label: "Authenticated as qwen@example.test",
            detail: null,
          },
          true,
        ),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByText("Configured, not verified")).toBeDefined();

    fireEvent.click(railProviderRow(/^Cursor/, false));
    expect(screen.getByText("Could not check account status")).toBeDefined();

    fireEvent.click(railProviderRow(/^Qwen Code/, false));
    expect(screen.getByText("Checking account")).toBeDefined();
  });

  it("does not render disabled attribution for providers", () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
          }),
          enabled: false,
          disabledBy: {
            userId: "a7f4dd6c-7f20-44c2-b83b-fdc71c258b80",
            handle: "teammate",
            at: 1,
          },
        },
        {
          ...providerState({
            providerId: "traycer",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
          }),
          enabled: false,
          disabledBy: {
            userId: "0c8cedd2-b928-4980-bf87-fb9f948c23e5",
            handle: null,
            at: 1,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByText(/Disabled by/)).toBeNull();

    fireEvent.click(railProviderRow(/Traycer/i, false));

    expect(screen.queryByText(/Disabled by/)).toBeNull();
  });
  it("shows provider-scoped environment controls from provider state", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: openCodeCandidates,
          envOverrides: [{ key: "OPENAI_API_KEY", value: null }],
          nativeCapabilities: fullTabs,
        }),
        providerState({
          providerId: "traycer",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    selectTab("Env");

    expect(screen.getByText("Variables")).toBeDefined();
    expect(screen.getByDisplayValue("OPENAI_API_KEY")).toBeDefined();
    expect(
      screen.getByText("Variables for the selected provider."),
    ).toBeDefined();
    expect(screen.queryByText(/each time it starts/)).toBeNull();
    expect(screen.queryByText(/this computer only/)).toBeNull();
  });

  // The panel used to carry its own host `Select` in the header - one of four
  // near-identical dropdowns doing one job - and then, briefly, an inert
  // readout of the scoped host. Both are gone: the sidebar owns the scope.
  //
  // Asserting on the host NAME, not on a testid. An earlier version of this
  // test checked that `host-scope-line` was absent, which is unfalsifiable -
  // that testid exists nowhere in the codebase, so the assertion passes no
  // matter what the panel renders. The name is the thing that must not
  // reappear, and the fixture puts it on screen the moment anything prints it.
  it("names no host and offers no host picker, leaving both to the sidebar", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByText("host-a")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Host" })).toBeNull();
    // The controls the header DOES own still render - so this test fails if
    // the fix that moved them inside the gate ever drops them entirely.
    expect(
      screen.getByRole("button", { name: "Refresh all providers" }),
    ).toBeDefined();
  });

  it("puts the global status on the heading row, and says it is global", () => {
    // `checkedAt` is a max over every provider and Refresh re-probes all of
    // them; at the card's top-right it sat inches from the selected provider's
    // Enabled toggle and read as that provider's own status.
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    const status = screen.getByTestId("providers-global-status");
    expect(status.textContent).toContain("All providers");
    expect(
      status.contains(
        screen.getByRole("button", { name: "Refresh all providers" }),
      ),
    ).toBe(true);
    expect(document.querySelector("header")?.contains(status)).toBe(true);
  });

  it("carries no Model list timeout control on the heading row - it lives in each provider's CLI & Args tab", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    const header = document.querySelector("header");
    if (header === null) throw new Error("expected the heading row");
    expect(screen.getByTestId("providers-global-status")).toBeTruthy();
    expect(within(header).queryByText(/Model list timeout/)).toBeNull();
    expect(within(header).queryByLabelText(/Model list timeout/)).toBeNull();
    expect(
      within(header).queryByTestId("providers-catalog-timeout-chip"),
    ).toBeNull();
    expect(screen.queryByTestId("providers-catalog-timeout-chip")).toBeNull();
  });

  it("refreshes the SELECTED host, never the ambient one", async () => {
    // The wrong-host bug's actual signature. DOM absence cannot see it: the
    // failure was never a missing control, it was a present control resolving
    // the wrong client - so this gives the two hosts distinct identities and
    // asks which one Refresh reached.
    //
    // Moving `HostRuntimeContext.Provider` back below the header - the exact
    // historical regression - makes this fail, because the header would then
    // resolve `ambient` instead of the selected host.
    providerMocks.ambientBinding = {
      hostClient: { getActiveHostId: () => "host-ambient" },
    };
    hostScopeMocks.status = "ready";
    hostScopeMocks.client = { getActiveHostId: () => "host-selected" };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Refresh all providers" }),
    );
    await waitFor(() => {
      expect(providerMocks.refreshedHostIds).toEqual(["host-selected"]);
    });
    expect(providerMocks.refreshedHostIds).not.toContain("host-ambient");
  });

  it("mounts NO global control - and no RPC - until the scope is ready", () => {
    // The real invariant, and the reason this control was kept out of the
    // header for a round. `headerAction` is not gated, so it is only safe
    // because `HostRuntimeContext.Provider` wraps the whole shell EXACTLY when
    // the scope resolved a client. Mounted any earlier, `useHostClient()` falls
    // back to the ambient host - which is how Refresh once re-probed and
    // rewrote the provider list of a host the page was not showing.
    //
    // "Not in the header" was the wrong thing to pin: it forbids a safe
    // implementation. What must hold is that nothing renders, and nothing is
    // requested, while the scope is unresolved.
    hostScopeMocks.status = "unreachable";

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByTestId("providers-global-status")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Refresh all providers" }),
    ).toBeNull();
  });

  function kiroWithManagedAccount(): ProviderCliState {
    return providerState({
      providerId: "kiro",
      selected: { kind: "bundled" },
      candidates: [
        {
          kind: "bundled",
          path: "/opt/traycer/bin/kiro-cli",
          version: "3.14.0",
          available: true,
          versionPending: false,
        },
      ],
      envOverrides: [],
      profiles: [
        profile({
          profileId: "managed-1",
          kind: "managed",
          label: "Work",
          email: null,
          tier: null,
          authStatus: "unauthenticated",
          duplicateOfProfileId: null,
          ambientDriftNotice: null,
        }),
      ],
    });
  }

  it("blocks Kiro account creation and managed sign-in when the provider turns off", () => {
    const state = kiroWithManagedAccount();
    providerMocks.listResult.data = { providers: [state] };
    const panel = () => (
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>
    );
    const view = render(panel());
    openProfilesTab();
    const action = (name: string) =>
      screen.getByRole<HTMLButtonElement>("button", { name });
    expect(action("Sign in").disabled).toBe(false);
    fireEvent.click(action("Add a profile"));
    fireEvent.change(screen.getByLabelText("Account name"), {
      target: { value: "Other" },
    });
    providerMocks.listResult.data = {
      providers: [{ ...state, enabled: false }],
    };
    view.rerender(panel());
    expect(action("Add account").disabled).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(action("Add a profile").disabled).toBe(true);
    expect(action("Sign in").disabled).toBe(true);
  });

  function kiroWithKeyAndProfiles(): ProvidersListEnvelope["providers"][number] {
    return {
      ...kiroWithManagedAccount(),
      apiKey: { supported: true, configured: false, source: null },
      nativeCapabilities: fullTabs,
      loginCapability: {
        oauthArgs: ["login"],
        terminalLogin: {},
        remoteSafe: null,
        codePaste: null,
        token: null,
        selfOpensBrowser: null,
      },
    };
  }

  it.each([
    { target: null, report: "signed-in", tab: null },
    { target: "managed-1", report: "signed-in", tab: null },
    { target: null, report: "legacy signed-out", tab: "usage" },
    { target: null, report: "signed-out", tab: null },
    { target: "managed-1", report: "signed-out", tab: "usage" },
  ] as const)(
    "opens one focused Kiro terminal for target $target with a $report local account",
    async ({ target, report, tab }) => {
      openProviderLink(hostScopeMocks.hostId, {
        harnessId: "kiro",
        profileId: target ?? "ambient",
        startSignIn: true,
        ...(tab === null ? {} : { tab }),
      });
      const state = kiroWithKeyAndProfiles();
      const ambient = profile({
        kind: "ambient",
        profileId: "ambient",
        label: "Local sign-in",
        email: null,
        tier: null,
        authStatus:
          report === "signed-in" ? "authenticated" : "unauthenticated",
        duplicateOfProfileId: null,
        ambientDriftNotice: null,
      });
      const { messenger } = renderKiroAccounts({
        ...state,
        ...(report === "legacy signed-out"
          ? {}
          : {
              localSignIn: {
                status: report,
                needsSignIn: report === "signed-out",
              },
            }),
        profiles:
          report === "signed-out"
            ? state.profiles
            : [ambient, ...state.profiles],
      });
      await screen.findAllByRole("button", { name: "Try again" });
      expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
      expect(
        screen.getByRole("dialog", { name: "Sign in on dev-box" }),
      ).toBeDefined();
      fireEvent.keyDown(document, { key: "Escape" });
      expect(
        screen.getByRole("tab", { name: "Profiles & Limits", selected: true }),
      ).toBeDefined();
      expect(screen.queryByLabelText("API key")).toBeNull();
      expect(
        messenger.calls
          .filter((call) => call.method === "providers.startTerminalLogin")
          .map((call) => call.params),
      ).toEqual([
        expect.objectContaining({ providerId: "kiro", profileId: target }),
      ]);
      expect(providerMocks.startLoginMutate).not.toHaveBeenCalled();
    },
  );

  it("opens a focused Kiro terminal when an older host only reports provider authentication", async () => {
    settingsFileMocks.unsupportedMethods.add("providers.createKiroProfile");
    openProviderLink(hostScopeMocks.hostId, {
      harnessId: "kiro",
      profileId: "ambient",
      startSignIn: true,
    });
    const state = kiroWithKeyAndProfiles();
    const { messenger } = renderKiroAccounts({
      ...state,
      profiles: [],
      auth: { ...state.auth, status: "unauthenticated" },
    });
    const dialog = await screen.findByRole("dialog", {
      name: "Sign in on dev-box",
    });
    await within(dialog).findByRole("button", { name: "Try again" });
    expect(
      messenger.calls.filter(
        (call) => call.method === "providers.startTerminalLogin",
      ),
    ).toHaveLength(1);
  });

  it("keeps an ordinary Kiro Account link on the key form until a profile sign-in arrives", async () => {
    const hostId = hostScopeMocks.hostId;
    openProviderLink(hostId, {
      harnessId: "kiro",
      profileId: "ambient",
      startSignIn: false,
      tab: "account",
    });
    const { messenger } = renderKiroAccounts(kiroWithKeyAndProfiles());
    await screen.findByLabelText("API key");
    expect(
      screen.getByRole("tab", { name: "Account", selected: true }),
    ).toBeDefined();
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() =>
      openProviderLink(hostId, {
        harnessId: "kiro",
        profileId: "managed-1",
        startSignIn: true,
      }),
    );
    await screen.findByRole("button", { name: "Try again" });
    expect(
      messenger.calls.find(
        (call) => call.method === "providers.startTerminalLogin",
      )?.params,
    ).toMatchObject({ profileId: "managed-1" });
  });

  it.each([
    { harnessId: "codex", profileId: "managed-1" },
    { harnessId: "kiro", profileId: "missing" },
  ] as const)(
    "does not reuse a $harnessId profile focus for another Kiro account",
    async ({ harnessId, profileId }) => {
      openProviderLink(hostScopeMocks.hostId, {
        harnessId,
        profileId,
        startSignIn: true,
        tab: "usage",
      });
      const { messenger } = renderKiroAccounts(kiroWithKeyAndProfiles());
      if (harnessId === "codex") await screen.findByLabelText("API key");
      else await screen.findByRole("button", { name: "Add a profile" });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        messenger.calls.some(
          (call) => call.method === "providers.startTerminalLogin",
        ),
      ).toBe(false);
    },
  );

  function renderKiroAccounts(
    state: ProvidersListEnvelope["providers"][number],
  ) {
    const creating = Promise.withResolvers<void>();
    const sent = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    recordNegotiatedHostManifest(
      hostScopeMocks.hostId,
      settingsFileMocks.unsupportedMethods.has("providers.createKiroProfile")
        ? { "providers.startTerminalLogin": { major: 2, minor: 0 } }
        : {
            "providers.createKiroProfile": { major: 1, minor: 0 },
            "providers.startTerminalLogin": { major: 3, minor: 0 },
            "providers.setProfileApiKey": { major: 1, minor: 0 },
          },
    );
    const { client, messenger } = buildEnvironmentClient({
      hostId: hostScopeMocks.hostId,
      handlers: {
        "providers.startTerminalLogin": () => {
          throw new Error("Test terminal unavailable");
        },
        "providers.createKiroProfile": async () => {
          await creating.promise;
          return { profileId: "managed-2" };
        },
        "providers.setProfileApiKey": async ({ profileId }) => {
          sent.resolve();
          await held.promise;
          return { profileId, apiKey: { supported: true, configured: true } };
        },
      },
    });
    providerMocks.liveClient = client;
    providerMocks.realStartLogin = true;
    providerMocks.listResult.data = { providers: [state] };
    const queryClient = new QueryClient();
    queryClient.setQueryData(
      providersListQueryKey(hostScopeMocks.hostId),
      providerMocks.listResult.data,
    );
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => (
          <TooltipProvider>
            <ProvidersSettingsPanel />
          </TooltipProvider>
        ),
      }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    rtlRender(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const openAccount = async (value: string) => {
      fireEvent.mouseDown(
        await screen.findByRole("tab", { name: "Profiles & Limits" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
      fireEvent.change(screen.getByLabelText("Account name"), {
        target: { value },
      });
    };
    return { openAccount, queryClient, sent, held, messenger, creating };
  }

  it("rechecks the Kiro host report before dispatching from a stale dialog", async () => {
    const { openAccount, queryClient, messenger, creating } =
      renderKiroAccounts(kiroWithManagedAccount());
    creating.resolve();
    await openAccount("Work two");
    // The host report arrives before the panel redraws.
    queryClient.setQueryData(providersListQueryKey(hostScopeMocks.hostId), {
      providers: [{ ...kiroWithManagedAccount(), cliBinaryResolved: false }],
      native: null,
    });
    fireEvent.keyDown(screen.getByLabelText("Account name"), { key: "Enter" });
    await within(screen.getByRole("dialog")).findByRole("alert");
    expect(
      messenger.calls.some(
        (call) => call.method === "providers.createKiroProfile",
      ),
    ).toBe(false);
  });

  it("preserves a second Kiro draft when a dismissed account's key save finishes", async () => {
    const { openAccount, queryClient, sent, held, creating } =
      renderKiroAccounts(kiroWithManagedAccount());
    await openAccount("First");
    expect(screen.getByText(/This account stays on dev-box/)).toBeDefined();
    const add = screen.getByRole<HTMLButtonElement>("button", {
      name: "Add account",
    });
    fireEvent.click(add);
    await waitFor(() => expect(add.getAttribute("aria-busy")).toBe("true"));
    expect(add.disabled).toBe(true);
    creating.resolve();
    fireEvent.change(
      await within(screen.getByRole("dialog")).findByLabelText("API key"),
      { target: { value: "synthetic-profile-api-key" } },
    );
    expect(screen.getByText(/API key.*dev-box/)).toBeDefined();
    const save = screen.getByRole<HTMLButtonElement>("button", {
      name: "Save key",
    });
    fireEvent.click(save);
    await sent.promise;
    await waitFor(() => expect(save.getAttribute("aria-busy")).toBe("true"));
    expect(save.disabled).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    await openAccount("Second");
    const listKey = providersListQueryKey(hostScopeMocks.hostId);
    queryClient.setQueryData(listKey, providerMocks.listResult.data);
    held.resolve();
    await waitFor(() =>
      expect(
        queryClient.isMutating({
          mutationKey: providersMutationKeys.setProfileApiKey(),
        }),
      ).toBe(0),
    );
    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>("Account name").value).toBe(
      "Second",
    );
  });

  it.each([
    { providerId: "kiro", label: "Kiro" },
    { providerId: "cursor", label: "Cursor" },
  ] as const)(
    "keeps $label's provider key on Account, with no Secrets link on a Local row",
    ({ providerId, label }) => {
      providerMocks.listResult.data = {
        providers: [
          providerState({
            providerId,
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
            nativeCapabilities: fullTabs,
            apiKey: { supported: true, configured: false, source: null },
          }),
        ],
      };

      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );

      selectTab("Account");
      expect(
        within(screen.getByRole("tabpanel")).getByLabelText("API key"),
      ).toBeDefined();
      expect(screen.queryByRole("region", { name: "Key" })).toBeNull();
      selectTab("Profiles & Limits");
      expect(
        within(screen.getByRole("tabpanel")).queryByLabelText("API key"),
      ).toBeNull();
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
      expect(screen.queryByRole("button", { name: "Open Secrets" })).toBeNull();
    },
  );

  it("blocks disabling the last enabled provider", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "traycer",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    const switchElement = screen.getByRole("switch");
    if (!(switchElement instanceof HTMLButtonElement)) {
      throw new Error("Expected provider switch to render as a button.");
    }

    expect(switchElement.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(switchElement);

    expect(providerMocks.setEnabledMutate).not.toHaveBeenCalled();
  });

  // The three-way Auto/On/Off enablement control (and the `enablementMode`/
  // `enablementSource` wire fields, the `mode` param on `providers.setEnabled`,
  // and the `legacyEnabledForMode` helper that translated a chosen mode into
  // the legacy `enabled` mirror) are gone. `providers-settings-panel.tsx`'s
  // own comment on `ProviderEnablementControl` explains why: "nobody could
  // tell what Auto meant from looking at it, and a provider it enabled could
  // silently switch itself off a few seconds later when a background probe
  // finally answered." Every provider row now renders the same binary switch
  // unconditionally - there is no second rendering path left to contrast it
  // against, so the "with enablementMode absent" framing this describe block
  // used to test under is gone too. What survives is the one fact worth
  // keeping on its own: the switch calls `setEnabled` with the plain
  // {providerId, enabled, profileAction} shape and no `mode` field.
  it("clicking the enable switch calls setEnabled with no mode field", () => {
    // Two enabled providers so the one-enabled floor doesn't block the click.
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "traycer",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: openCodeCandidates,
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    const switchElement = screen.getByRole("switch");
    fireEvent.click(switchElement);

    expect(providerMocks.setEnabledMutate).toHaveBeenCalledTimes(1);
    const variables = firstSetEnabledCall();
    expect(variables).not.toHaveProperty("mode");
    // Default-selected provider is whichever ORDERED_PROVIDERS ranks
    // first (opencode, ahead of traycer) - the row identity isn't the
    // point of this test, the absent `mode` is.
    //
    // `enabled: false` is asserted alongside it because the absence of `mode`
    // is only half the contract: with the tri-state gone, this boolean is the
    // ENTIRE payload's worth of intent, so a switch that sent the unflipped
    // value would satisfy every other assertion here. The row starts enabled
    // (see the two-provider fixture above), so the click must request off.
    expect(variables).toMatchObject({
      providerId: "opencode",
      enabled: false,
      profileAction: null,
    });
  });

  it("turns on a provider that lists no profile, on a host that supports profile enablement", () => {
    recordNegotiatedHostManifest(hostScopeMocks.hostId, {
      "providers.setProfileEnabled": { major: 1, minor: 0 },
    });
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "opencode",
            selected: { kind: "bundled" },
            candidates: openCodeCandidates,
            envOverrides: [],
            nativeCapabilities: fullTabs,
            profiles: [],
          }),
          enabled: false,
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    const providerSwitch = screen.getByRole("switch");
    expect(providerSwitch).toHaveProperty("disabled", false);
    fireEvent.click(providerSwitch);

    expect(firstSetEnabledCall()).toMatchObject({
      providerId: "opencode",
      enabled: true,
    });
  });

  // The detail pane's inert gate used to be keyed on the sticky MODE rather
  // than the effective `enabled` boolean, specifically so an auto-undetected
  // provider (`enabled: false` with no explicit off) stayed reachable for its
  // sign-in CTA. That distinction is gone along with the mode: `enabled: false`
  // now has exactly one cause - the user turned the provider off - so
  // `providers-settings-panel.tsx` keys the gate on `!state.enabled` directly
  // (see its comment on `detailPaneInert`), and there is no longer a case
  // where a disabled provider's pane stays reachable.
  describe("detail pane inert gate", () => {
    function singleProvider(overrides: { readonly enabled: boolean }): void {
      providerMocks.listResult.data = {
        providers: [
          {
            ...providerState({
              providerId: "traycer",
              selected: { kind: "bundled" },
              candidates: [],
              envOverrides: [],
              nativeCapabilities: fullTabs,
            }),
            enabled: overrides.enabled,
          },
        ],
      };
    }

    it("is inert exactly when the provider is disabled", () => {
      singleProvider({ enabled: false });
      const { container, unmount } = render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      expect(container.querySelector("[inert]")).not.toBeNull();
      unmount();

      singleProvider({ enabled: true });
      const { container: container2 } = render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      expect(container2.querySelector("[inert]")).toBeNull();
    });

    it("still offers the MCP tab while the provider is off", () => {
      singleProvider({ enabled: false });
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );

      selectTab("MCP");

      expect(screen.getByTestId("provider-mcp-tab")).toBeDefined();
    });

    it("names the reason at the top of the greyed tabs", () => {
      singleProvider({ enabled: false });
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      selectTab("CLI & Args");

      expect(
        screen.getByText(
          "Traycer is off. Turn it on to add a key or change its settings.",
        ),
      ).toBeTruthy();
    });

    it("control: names no reason once the provider is on", () => {
      singleProvider({ enabled: true });
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );

      expect(screen.queryByText(/is off\. Turn it on/)).toBeNull();
    });

    it("names no reason on the Usage tab, which stays usable while the provider is off", () => {
      singleProvider({ enabled: false });
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );

      selectTab("Profiles & Limits");

      expect(screen.queryByText(/is off\. Turn it on/)).toBeNull();
    });

    describe("the key on Account", () => {
      function keyedProvider(enabled: boolean): void {
        providerMocks.listResult.data = {
          providers: [
            {
              ...providerState({
                providerId: "codex",
                selected: { kind: "bundled" },
                candidates: [],
                envOverrides: [],
                nativeCapabilities: fullTabs,
                apiKey: { supported: true, configured: false, source: null },
                profiles: [
                  {
                    ...profile({
                      profileId: "managed-1",
                      kind: "managed",
                      label: "Work",
                      email: null,
                      tier: null,
                      authStatus: "authenticated",
                      duplicateOfProfileId: null,
                      ambientDriftNotice: null,
                    }),
                    enabled: false,
                  },
                ],
              }),
              enabled,
            },
          ],
        };
        render(
          <TooltipProvider>
            <ProvidersSettingsPanel />
          </TooltipProvider>,
        );
      }

      it("is out of reach on Account while the provider is off, and the profile controls are not", () => {
        keyedProvider(false);
        selectTab("Account");

        const keyField = within(screen.getByRole("tabpanel")).getByLabelText(
          "API key",
        );
        expect(keyField.closest("[inert]")).not.toBeNull();
        expect(screen.queryByRole("region", { name: "Key" })).toBeNull();
        const hint = screen.getByText(
          "Codex is off. Turn it on to add a key or change its settings.",
        );
        expect(hint.closest("[inert]")).toBeNull();
        expect(screen.getAllByText(/is off\. Turn it on/)).toHaveLength(1);

        selectTab("Profiles & Limits");
        expect(screen.queryByText(/is off\. Turn it on/)).toBeNull();
        expect(
          within(screen.getByRole("tabpanel")).queryByLabelText("API key"),
        ).toBeNull();
        const profileSwitches = screen.getAllByRole("switch", {
          name: "Allow agents to use Work",
        });
        for (const profileSwitch of profileSwitches) {
          expect(profileSwitch.closest("[inert]")).toBeNull();
        }
        fireEvent.click(profileSwitches[0]);
        expect(providerMocks.setProfileEnabledMutate).toHaveBeenCalledTimes(1);
      });

      it("control: is reachable once the provider is on", () => {
        keyedProvider(true);
        selectTab("Account");

        const keyField = within(screen.getByRole("tabpanel")).getByLabelText(
          "API key",
        );
        expect(keyField.closest("[inert]")).toBeNull();
        expect(screen.queryByText(/is off\. Turn it on/)).toBeNull();
        expect(screen.queryByRole("region", { name: "Key" })).toBeNull();
      });
    });
  });

  it("describes Cursor as its coding agent, signed in with its own API key", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: cursorTabs,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      screen.getByText(
        "Cursor's coding agent, signed in with your Cursor API key.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/SDK-driven agents/)).toBeNull();
  });

  it("renders capability-driven tabs and hides unsupported ones", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: openCodeCandidates,
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: cursorTabs,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    expect(screen.getByRole("tab", { name: "CLI & Args" })).toBeDefined();
    expect(screen.getByRole("tab", { name: "Env" })).toBeDefined();
    expect(
      screen.getByRole("tab", { name: "Profiles & Limits" }),
    ).toBeDefined();
    // Providers draws MCP wherever the provider advertises it, and never Skills.
    expect(screen.getByRole("tab", { name: "MCP" })).toBeDefined();
    expect(screen.getByRole("tab", { name: "Plugins" })).toBeDefined();
    expect(screen.queryByRole("tab", { name: "Skills" })).toBeNull();

    expectPinnedRailLayout();

    fireEvent.click(railProviderRow(/^Cursor/, false));

    expect(screen.queryByRole("tab", { name: "CLI & Args" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Profiles & Limits" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Env" })).toBeDefined();
    expect(screen.getByRole("tab", { name: "MCP" })).toBeDefined();
    expect(screen.getByRole("tab", { name: "Plugins" })).toBeDefined();
    expect(screen.queryByRole("tab", { name: "Skills" })).toBeNull();
  });

  it("offers the provider's Limits pick on its usage tab, which the Layout page no longer carries", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    expect(
      screen
        .getByTestId("provider-usage-limits")
        .getAttribute("data-provider-id"),
    ).toBe("codex");
  });

  it("subtitles Providers with what it holds on Personal, and names the computer on a Local row", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
      ],
    };
    const personal = "Sign-ins, keys and tools for each coding agent.";
    // The file's cases pick a Local row; this one starts on Personal.
    useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });

    const { unmount } = render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    expect(screen.getByText(personal)).toBeDefined();
    unmount();

    useSettingsEnvironmentPickStore.setState({
      pick: {
        kind: "local",
        hostId: "local",
        hostName: "windows-test-machine",
      },
    });
    try {
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      expect(
        screen.getByText(
          "Sign-ins, keys and tools for each coding agent on windows-test-machine.",
        ),
      ).toBeDefined();
      expect(screen.queryByText(personal)).toBeNull();
    } finally {
      useSettingsEnvironmentPickStore.setState({ pick: null });
    }
  });

  it("shows no move guidance while the host runs its own settings, on the phone and on the desktop", () => {
    const previousWidth = window.innerWidth;
    const expectNoMoveGuidance = (): void => {
      expect(
        screen.queryByRole("button", { name: "Move to Personal" }),
      ).toBeNull();
      expect(screen.queryByText(/not in Personal yet/)).toBeNull();
      expect(screen.queryByText(/Move them to Personal/)).toBeNull();
    };
    try {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: 1024,
      });
      const desktop = render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      expect(screen.getByRole("heading", { name: "Providers" })).toBeDefined();
      expect(screen.getByRole("tablist")).toBeDefined();
      expectNoMoveGuidance();
      desktop.unmount();

      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: 390,
      });
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      expect(screen.getByRole("heading", { name: "Providers" })).toBeDefined();
      expect(screen.getByRole("combobox", { name: "Section" })).toBeDefined();
      expect(screen.queryByRole("tablist")).toBeNull();
      expectNoMoveGuidance();
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: previousWidth,
      });
    }
  });

  it("subtitles a rail row with its profile count, or local sign-in when that is the only sign-in", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          profiles: [
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "work@example.test",
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
            profile({
              profileId: "managed-2",
              kind: "managed",
              label: "Home",
              email: "home@example.test",
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        }),
        providerState({
          providerId: "claude-code",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    const codex = railProviderRow(/^Codex/, false);
    expect(within(codex).getByText("2 profiles")).toBeDefined();
    expect(codex.className).toContain("whitespace-normal");
    expect(codex.className).toContain("break-words");
    expect(codex.className).not.toContain("truncate");
    expect(codex.querySelector("[aria-hidden='true']")).not.toBeNull();
    const claude = railProviderRow(/^Claude Code/, false);
    expect(within(claude).getByText("local sign-in")).toBeDefined();
    expect(within(claude).queryByText("key")).toBeNull();
    expect(visibleButtonText(claude)).toBe("Claude Code local sign-in");
  });

  it("keeps all providers visible on the idle rail with their reconciled standing", () => {
    const login = {
      oauthArgs: ["auth", "login"],
      token: null,
      codePaste: null,
      terminalLogin: null,
      remoteSafe: null,
      selfOpensBrowser: null,
    };
    const unknownAuth = {
      status: "unknown" as const,
      badgeText: null,
      label: null,
      detail: null,
    };
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
              profile({
                profileId: "managed-2",
                kind: "managed",
                label: "Home",
                email: "home@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          enabled: false,
        },
        providerState({
          providerId: "claude-code",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
        {
          ...providerState({
            providerId: "openrouter",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
            apiKey: { supported: true, configured: true, source: "stored" },
          }),
          auth: unknownAuth,
        },
        {
          ...providerState({
            providerId: "cursor",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
          }),
          auth: {
            status: "unauthenticated",
            badgeText: null,
            label: null,
            detail: null,
          },
        },
        {
          ...providerState({
            providerId: "kimi",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
          }),
          auth: unknownAuth,
          authPending: true,
        },
        {
          ...providerState({
            providerId: "qwen",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
          }),
          auth: unknownAuth,
          loginCapability: login,
        },
        providerState({
          providerId: "traycer",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(railProviderNames()).toEqual([
      "Codex off",
      "Claude Code local sign-in",
      "Traycer",
      "OpenRouter key",
      "Cursor signed out",
      "Kimi",
      "Qwen Code not checked",
    ]);
    expect(
      within(railProviderRow(/^OpenRouter/, false)).getByText("key"),
    ).toBeDefined();
    expect(
      within(railProviderRow(/^Claude Code/, false)).getByText("local sign-in"),
    ).toBeDefined();
    expect(visibleButtonText(railProviderRow(/^Qwen Code/, false))).toBe(
      "Qwen Code not checked",
    );
    expect(railProviderRow(/^Traycer/, false)).toBeDefined();
    expect(screen.getByText("OpenAI's Codex CLI.")).toBeDefined();

    fireEvent.change(
      screen.getByRole("textbox", { name: "Search providers" }),
      {
        target: { value: "qwen" },
      },
    );
    expect(railProviderNames()).toEqual(["Qwen Code not checked"]);
    expect(screen.getByText("OpenAI's Codex CLI.")).toBeDefined();
    // Search narrows only the desktop rail: a phone still lists every provider.
    expect(phoneProviderLabelsAfterNarrowing()).toEqual([
      "Codex",
      "Claude Code",
      "Traycer",
      "OpenRouter",
      "Cursor",
      "Kimi",
      "Qwen Code",
    ]);
  });

  it("reads Profiles & Limits on every provider's usage tab, including one with no managed profiles", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "openrouter",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      screen.getByRole("tab", { name: "Profiles & Limits" }),
    ).toBeDefined();
    expect(screen.queryByRole("tab", { name: "Usage limits" })).toBeNull();
  });

  it("keeps the current tab across providers when both support it", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: openCodeCandidates,
          envOverrides: [{ key: "A", value: "1" }],
          nativeCapabilities: fullTabs,
        }),
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [{ key: "B", value: "2" }],
          nativeCapabilities: cursorTabs,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    selectTab("Env");
    expect(screen.getByDisplayValue("A")).toBeDefined();

    fireEvent.click(railProviderRow(/^Cursor/, false));
    expect(screen.getByDisplayValue("B")).toBeDefined();
    expect(
      screen.getByRole("tab", { name: "Env" }).getAttribute("data-state"),
    ).toBe("active");
  });

  // The Account tab renders the API-key field, and Radix UNMOUNTS an inactive
  // `TabsContent`. Held inside the section, a pasted key would be destroyed by
  // an ordinary tab switch - the section used to escape that by sitting outside
  // the tab bar entirely, so moving it onto a tab is what put the draft at
  // risk. A provider switch is the one case that MUST still clear it: a key
  // typed for Cursor appearing in Devin's field would be a far worse bug than
  // losing it.
  it("keeps a typed API key across tab switches, but not across providers", () => {
    const apiKeyProvider = (
      providerId: ProviderCliState["providerId"],
    ): ProviderCliState =>
      providerState({
        providerId,
        selected: { kind: "bundled" },
        candidates: [],
        envOverrides: [],
        nativeCapabilities: cursorTabs,
        apiKey: { supported: true, configured: false, source: null },
      });
    providerMocks.listResult.data = {
      providers: [apiKeyProvider("cursor"), apiKeyProvider("devin")],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    selectTab("Account");
    const field = (): HTMLInputElement =>
      within(screen.getByRole("tabpanel")).getByLabelText("API key");
    fireEvent.change(field(), { target: { value: "sk-live-secret" } });
    expect(field().value).toBe("sk-live-secret");

    selectTab("Env");
    selectTab("Account");
    expect(field().value).toBe("sk-live-secret");

    fireEvent.click(railProviderRow(/^Devin/, false));
    selectTab("Account");
    expect(field().value).toBe("");
  });

  describe("a provider's own key typed on its Env tab (Personal page)", () => {
    const KEY_VALUE = "sk-9fA3kLm2Qx7ZpR4tVb8NcW1yHd6Je5Gs";

    function renderOnPersonalPage(providers: ProviderCliState[]): void {
      providerMocks.listResult.data = { providers };
      render(
        <QueryClientProvider client={new QueryClient()}>
          <TooltipProvider>
            <PersonalPageContext.Provider
              value={{
                section: "providers",
                pick: { kind: "personal" },
                state: { kind: "unknown" },
                hostName: "dev-box",
                hostId: null,
                client: null,
                notices: [],
              }}
            >
              <ProvidersSettingsPanel />
            </PersonalPageContext.Provider>
          </TooltipProvider>
        </QueryClientProvider>,
      );
    }

    function typeVariable(name: string, value: string): void {
      fireEvent.click(screen.getByRole("button", { name: "Add a variable" }));
      fireEvent.change(screen.getByLabelText("New variable name"), {
        target: { value: name },
      });
      fireEvent.change(screen.getByLabelText("New variable value"), {
        target: { value },
      });
      fireEvent.click(screen.getByRole("button", { name: "Apply variable" }));
    }

    const withKey = (providerId: ProviderCliState["providerId"]) =>
      providerState({
        providerId,
        selected: { kind: "bundled" },
        candidates: [],
        envOverrides: [],
        nativeCapabilities: cursorTabs,
        apiKey: { supported: true, configured: false, source: null },
      });

    it("saves the provider's own key variable through the Env tab", async () => {
      renderOnPersonalPage([withKey("cursor")]);
      selectTab("Env");

      typeVariable("CURSOR_API_KEY", KEY_VALUE);

      await waitFor(() =>
        expect(providerMocks.setEnvOverrideMutate).toHaveBeenCalledTimes(1),
      );
      expect(providerMocks.setEnvOverrideMutate.mock.calls[0]?.[0]).toEqual({
        providerId: "cursor",
        key: "CURSOR_API_KEY",
        value: KEY_VALUE,
        executableWriteGrant: null,
      });
      expect(screen.queryByTestId("env-key-refusal")).toBeNull();
    });

    it("saves another key-shaped name through the Env tab", async () => {
      renderOnPersonalPage([withKey("cursor")]);
      selectTab("Env");

      typeVariable("NOTES", KEY_VALUE);

      await waitFor(() =>
        expect(providerMocks.setEnvOverrideMutate).toHaveBeenCalledTimes(1),
      );
      expect(providerMocks.setEnvOverrideMutate.mock.calls[0]?.[0]).toEqual({
        providerId: "cursor",
        key: "NOTES",
        value: KEY_VALUE,
        executableWriteGrant: null,
      });
      expect(screen.queryByTestId("env-key-refusal")).toBeNull();
    });

    it("saves a key-shaped name for a provider without an Account key", async () => {
      renderOnPersonalPage([
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: openCodeCandidates,
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
      ]);
      selectTab("Env");

      typeVariable("ANTHROPIC_API_KEY", KEY_VALUE);

      await waitFor(() =>
        expect(providerMocks.setEnvOverrideMutate).toHaveBeenCalledTimes(1),
      );
      expect(providerMocks.setEnvOverrideMutate.mock.calls[0]?.[0]).toEqual({
        providerId: "opencode",
        key: "ANTHROPIC_API_KEY",
        value: KEY_VALUE,
        executableWriteGrant: null,
      });
      expect(screen.queryByTestId("env-key-refusal")).toBeNull();
    });

    const SAVED_KEY = "sk-9fA3kLm2Qx7ZpR4tVb8NcW1yHd6Je5Gs";

    function savedOn(
      providerId: ProviderCliState["providerId"],
      variable: string,
      accountTab: boolean,
    ): ProviderCliState {
      return providerState({
        providerId,
        selected: { kind: "bundled" },
        candidates: [],
        envOverrides: [{ key: variable, value: SAVED_KEY }],
        nativeCapabilities: cursorTabs,
        apiKey: { supported: accountTab, configured: false, source: null },
      });
    }

    it("shows the saved key of a provider with no Account tab in its field and leaves it saved", () => {
      renderOnPersonalPage([
        savedOn("claude-code", "ANTHROPIC_API_KEY", false),
      ]);
      selectTab("Env");

      expect(
        screen.getByLabelText("Value for ANTHROPIC_API_KEY"),
      ).toHaveProperty("value", SAVED_KEY);
      expect(providerMocks.setEnvOverrideMutate).not.toHaveBeenCalled();
      expect(providerMocks.deleteEnvOverrideMutate).not.toHaveBeenCalled();
    });

    it("shows the saved own key of a provider with an Account tab in its field and leaves it saved", () => {
      renderOnPersonalPage([savedOn("cursor", "CURSOR_API_KEY", true)]);
      selectTab("Env");

      expect(screen.getByLabelText("Value for CURSOR_API_KEY")).toHaveProperty(
        "value",
        SAVED_KEY,
      );
      expect(providerMocks.setEnvOverrideMutate).not.toHaveBeenCalled();
      expect(providerMocks.deleteEnvOverrideMutate).not.toHaveBeenCalled();
    });

    it("saves Amp's own key variable through the Env tab", async () => {
      renderOnPersonalPage([
        providerState({
          providerId: "amp",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: cursorTabs,
          apiKey: { supported: true, configured: false, source: null },
        }),
      ]);
      selectTab("Env");
      typeVariable("AMP_API_KEY", KEY_VALUE);

      await waitFor(() =>
        expect(providerMocks.setEnvOverrideMutate).toHaveBeenCalledTimes(1),
      );
      expect(providerMocks.setEnvOverrideMutate.mock.calls[0]?.[0]).toEqual({
        providerId: "amp",
        key: "AMP_API_KEY",
        value: KEY_VALUE,
        executableWriteGrant: null,
      });
      expect(screen.queryByTestId("env-key-refusal")).toBeNull();
    });
  });

  describe("Account tab credentials", () => {
    function apiKeyProvider(): ProviderCliState {
      return providerState({
        providerId: "cursor",
        selected: { kind: "bundled" },
        candidates: [],
        envOverrides: [],
        nativeCapabilities: cursorTabs,
        apiKey: { supported: true, configured: false, source: null },
      });
    }

    function renderPanel(): void {
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
    }

    it("shows the API key field in Account", () => {
      providerMocks.listResult.data = { providers: [apiKeyProvider()] };
      renderPanel();

      selectTab("Account");

      const panel = within(screen.getByRole("tabpanel"));
      expect(panel.getByLabelText("API key")).toBeDefined();
    });
  });

  it("falls back to the first supported tab when the current tab is missing", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: openCodeCandidates,
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
        providerState({
          providerId: "amp",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: envOnlyTabs,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    selectTab("Plugins");
    expect(
      screen.getByRole("button", { name: /^Plugins location/ }),
    ).toBeDefined();

    fireEvent.click(railProviderRow(/^Amp/, false));
    expect(screen.queryByRole("tab", { name: "Plugins" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Env" })).toBeDefined();
    expect(screen.getByText("Variables")).toBeDefined();
  });

  it("opens the requested provider and tab once", () => {
    openProviderLink(null, { harnessId: "cursor", tab: "plugins" });

    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: openCodeCandidates,
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: cursorTabs,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      screen.getByRole("tab", { name: "Plugins" }).getAttribute("data-state"),
    ).toBe("active");
    expect(useSettingsHostScopeStore.getState().providerRequest).toBeNull();
  });

  it("opens a deep link's MCP tab on Providers, and clears the link", () => {
    openProviderLink(null, { harnessId: "cursor", tab: "mcp" });

    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: cursorTabs,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByTestId("provider-mcp-tab")).toBeDefined();
    expect(
      screen.getByRole("tab", { name: "MCP" }).getAttribute("data-state"),
    ).toBe("active");
    expect(useSettingsHostScopeStore.getState().providerRequest).toBeNull();
  });

  it("opens the FOCUSED provider's own first tab when no focusTab is given", () => {
    openProviderLink(null, { harnessId: "amp" });

    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: openCodeCandidates,
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
        providerState({
          providerId: "amp",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: fullTabs,
          apiKey: { supported: true, configured: false, source: null },
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      screen.getByRole("tab", { name: "Profiles & Limits" }),
    ).toBeDefined();
    expect(
      screen.getByRole("tab", { name: "Account" }).getAttribute("data-state"),
    ).toBe("active");
    const account = within(screen.getByRole("tabpanel"));
    expect(account.queryByRole("region", { name: "Key" })).toBeNull();
    expect(account.getByLabelText("API key")).toBeDefined();
    expect(account.getByRole("button", { name: "Save" })).toBeDefined();
    expect(useSettingsHostScopeStore.getState().providerRequest).toBeNull();
  });

  it("keeps a preferred account tab on Account when usage is also supported", () => {
    openProviderLink(null, { harnessId: "cursor", tab: "account" });
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: fullTabs,
          apiKey: { supported: true, configured: false, source: null },
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      screen.getByRole("tab", { name: "Profiles & Limits" }),
    ).toBeDefined();
    expect(
      screen.getByRole("tab", { name: "Account" }).getAttribute("data-state"),
    ).toBe("active");
    expect(
      within(screen.getByRole("tabpanel")).getByLabelText("API key"),
    ).toBeDefined();
    expect(
      within(screen.getByRole("tabpanel")).queryByRole("region", {
        name: "Key",
      }),
    ).toBeNull();
    expect(useSettingsHostScopeStore.getState().providerRequest).toBeNull();
  });

  it.each([
    { focusTab: "general", why: "the target provider does not support it" },
    { focusTab: "skills", why: "it names the skills a computer advertises" },
  ])("ignores a focusTab of $focusTab, when $why", ({ focusTab }) => {
    openProviderLink(null, { harnessId: "cursor", tab: focusTab });

    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: cursorTabs,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByRole("tab", { name: "CLI & Args" })).toBeNull();
    expect(
      screen.getByRole("tab", { name: "Env" }).getAttribute("data-state"),
    ).toBe("active");
  });

  it("shows the Plugins tab body", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    selectTab("Plugins");
    // The "Installed plugins" heading was replaced with the shared scope
    // picker. Match the MCP suite's aria-label idiom so this both identifies
    // the Plugins tab body and covers the control the heading used to stand
    // in for.
    expect(
      screen.getByRole("button", { name: /^Plugins location/ }),
    ).toBeDefined();
  });

  it("does not render profile management when the host reports no profiles", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByText("Profiles")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a profile" })).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: "Add a profile" }),
    ).toBeNull();
  });

  // The Permissions tab is derived from the NEGOTIATED
  // `agent.gui.listHarnesses` line, which is the fact that says this machine
  // has Auto mode at all. Two earlier gates are retired: the host-wide
  // `autoJudge.get` method (a different question one method over) and the
  // catalog's UNION of `supportedPermissionModes` (which an unconstrained row
  // contributes nothing to - see `permissionsTab` in
  // `providers-settings-panel.tsx`).
  //
  // `useHostSupportsMethod` is stubbed `() => true` for every method throughout
  // this file, which is what makes these cases prove the gate moved off the
  // method; and they hold the ROWS fixed while moving the line, which is what
  // proves it moved off the union.
  it("hides the Permissions tab when the negotiated catalog line predates auto, even though the rows name it", () => {
    recordNegotiatedHostManifest(hostScopeMocks.hostId, {
      "agent.gui.listHarnesses": {
        major: agentGuiListHarnessesV91.schemaVersion.major,
        minor: agentGuiListHarnessesV91.schemaVersion.minor - 1,
      },
    });
    guiHarnessesCatalogMock.data = { harnesses: defaultCatalogHarnesses };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByRole("tab", { name: "Permissions" })).toBeNull();
  });

  // THE REGRESSION the line-based gate exists for: rows that constrain nothing
  // are rows the host accepts every mode on, and they contribute nothing to the
  // union the previous gate read - so a union test hid the tab on exactly the
  // host that would run Auto.
  it("shows the Permissions tab on an auto-capable line whose rows are all unconstrained", () => {
    guiHarnessesCatalogMock.data = {
      harnesses: defaultCatalogHarnesses.map((harness) => ({
        ...harness,
        supportedPermissionModes: [],
      })),
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByRole("tab", { name: "Permissions" })).toBeDefined();
  });

  it("hides the Permissions tab until a handshake with this host has been recorded", () => {
    resetNegotiatedManifests();
    guiHarnessesCatalogMock.data = { harnesses: defaultCatalogHarnesses };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByRole("tab", { name: "Permissions" })).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// Mobile section picker: below `md`, `ProviderDetail` swaps the desktop tab rail
// for a dropdown (see `provider-section-select.tsx`). A separate, top-level
// `describe` rather than nesting inside the suite above - it needs its own
// narrow-viewport `beforeEach`/`afterEach` (the outer suite's tests assume the
// default 1024px width), and keeping the override scoped to these tests is what
// stops it leaking into every test above or below.
// -----------------------------------------------------------------------------

// Radix Select opens from a click on the trigger, and the trigger is named by
// its `aria-label` - which is what tells it apart from the PROVIDER select one
// row above it. (The three-way Auto/On/Off enablement control used to render
// a THIRD combobox, labelled "Availability", when a provider's `enablementMode`
// was set - that control is gone, so querying by name is now belt-and-braces
// rather than load-bearing, and is kept for that reason.)
function openSectionPicker(): void {
  fireEvent.click(screen.getByRole("combobox", { name: "Section" }));
}

function phoneProviderButton(providerId: string): HTMLButtonElement {
  const button = Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      `[data-settings-provider-id="${providerId}"]`,
    ),
  ).find((candidate) => candidate.closest('[class*="md:hidden"]') !== null);
  if (button === undefined) {
    throw new Error(`Provider ${providerId} is missing from the phone list`);
  }
  return button;
}

/**
 * The section picker's own rendered items, scoped to ITS `Select` root - not
 * `screen`, which also holds the always-mounted `ProvidersMobileSelect` one
 * row above it (same collision `railProviderRow` exists for). The mock
 * renders a `Select`'s trigger and content as siblings under one wrapping
 * element (see the `@/components/ui/select` mock), and the trigger is
 * `role="combobox"` rather than `"button"`, so scoping to that sibling group
 * and querying `role="button"` reaches exactly the section rows and nothing
 * else on the page.
 */
function sectionPicker(): BoundFunctions<typeof queries> {
  const trigger = screen.getByRole("combobox", { name: "Section" });
  const root = trigger.parentElement;
  if (root === null) {
    throw new Error("Section picker trigger has no parent element");
  }
  return within(root);
}

// `fullTabs` (general/env/usage/mcp/plugins/skills) has no `account` or
// `modelProviders` entry, so it cannot exercise every section row. This adds
// both, on top of the same `mcp`/`plugins`/`skills` capability blocks.
const PICKER_EIGHT_TABS: ProviderNativeCapabilities = {
  ...fullTabs,
  supportedTabs: [
    "general",
    "usage",
    "env",
    "modelProviders",
    "mcp",
    "plugins",
    "skills",
  ],
};

function pickerProviderState(input: {
  readonly providerId: ProviderCliState["providerId"];
  readonly nativeCapabilities: ProviderNativeCapabilities;
}): ProviderCliState {
  return providerState({
    providerId: input.providerId,
    selected: { kind: "bundled" },
    candidates: [],
    envOverrides: [],
    nativeCapabilities: input.nativeCapabilities,
    // These fixtures need `account` among the sections, and `supportedTabsFor`
    // derives that one from the API key rather than from the advertisement.
    apiKey: { supported: true, configured: false, source: null },
  });
}

describe("<ProvidersSettingsPanel /> mobile section picker", () => {
  beforeEach(() => {
    // The main desktop describe's last test can leave this at any value
    // (including `undefined`, for its "still loading" case) - reset to the
    // "everything supported" default here so this suite's Permissions-tab
    // row is unaffected by test order.
    guiHarnessesCatalogMock.data = { harnesses: defaultCatalogHarnesses };
    // `useIsMobileViewport` reads `window.innerWidth` directly (not
    // `matchMedia().matches`, which the global test shim always reports as
    // `false`), so setting it before render is enough to force the phone
    // presentation.
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 400,
    });
    useSettingsHostScopeStore.setState({ providerRequest: null });
    hostScopeMocks.hostId = "host-a";
    hostScopeMocks.host = undefined;
    hostScopeMocks.hosts = undefined;
    hostScopeMocks.status = undefined;
    hostScopeMocks.client = null;
    // Same auto-capable line the desktop suite records: the Permissions section
    // is drawn from the negotiated `agent.gui.listHarnesses` minor, and this
    // describe asserts the phone picker offers EVERY supported section.
    recordNegotiatedHostManifest(hostScopeMocks.hostId, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    // Default fixture for the "entering a provider" tests below: a single
    // provider advertising every hub section.
    providerMocks.listResult.data = {
      providers: [
        pickerProviderState({
          providerId: "claude-code",
          nativeCapabilities: PICKER_EIGHT_TABS,
        }),
      ],
    };
    providerMocks.listResult.isError = false;
    providerMocks.listResult.error = undefined;
  });

  afterEach(() => {
    cleanup();
    resetNegotiatedManifests();
    // Restore before the next file's tests (or the suite above, if test order
    // ever changes) see the default desktop width again.
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1024,
    });
    useSettingsHostScopeStore.setState({ providerRequest: null });
  });

  it("reveals the already selected provider without invoking selection again", () => {
    const onSelect = vi.fn();
    const onReopen = vi.fn();
    const view = render(
      <ProvidersLayout
        statusFilter
        rows={[
          { providerId: "claude-code", enabled: true, subtitle: null },
          { providerId: "codex", enabled: true, subtitle: null },
        ]}
        providerId="claude-code"
        onSelect={onSelect}
        phone={{ revealKey: null, onReopen }}
      >
        <input aria-label="Provider detail draft" defaultValue="before" />
      </ProvidersLayout>,
    );

    expect(screen.queryByTestId("providers-phone-back")).toBeNull();
    fireEvent.click(phoneProviderButton("claude-code"));
    expect(onSelect).not.toHaveBeenCalled();
    expect(onReopen).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("providers-phone-back")).toBeTruthy();
    expect(screen.getByLabelText("Provider detail draft")).toHaveProperty(
      "value",
      "before",
    );
    fireEvent.click(screen.getByTestId("providers-phone-back"));
    view.rerender(
      <ProvidersLayout
        statusFilter
        rows={[
          { providerId: "claude-code", enabled: true, subtitle: null },
          { providerId: "codex", enabled: true, subtitle: null },
        ]}
        providerId="codex"
        onSelect={onSelect}
        phone={{ revealKey: 1, onReopen }}
      >
        <input aria-label="Provider detail draft" defaultValue="before" />
      </ProvidersLayout>,
    );
    expect(screen.getByTestId("providers-phone-back")).toBeTruthy();
  });

  it("reopens the selected provider on desktop without changing its tab or draft", () => {
    const onSelect = vi.fn();
    const onReopen = vi.fn();
    render(
      <ProvidersLayout
        statusFilter
        rows={[
          { providerId: "claude-code", enabled: true, subtitle: null },
          { providerId: "codex", enabled: true, subtitle: null },
        ]}
        providerId="claude-code"
        onSelect={onSelect}
        phone={{ revealKey: 0, onReopen }}
      >
        <input aria-label="Provider detail draft" defaultValue="unsaved" />
      </ProvidersLayout>,
    );

    fireEvent.click(railProviderRow(/^Claude Code/, false));
    expect(onSelect).not.toHaveBeenCalled();
    expect(onReopen).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Provider detail draft")).toHaveProperty(
      "value",
      "unsaved",
    );
  });

  it("reopens Local provider detail for a focus link after Back", async () => {
    providerMocks.listResult.data = {
      providers: [
        pickerProviderState({
          providerId: "claude-code",
          nativeCapabilities: PICKER_EIGHT_TABS,
        }),
        pickerProviderState({
          providerId: "codex",
          nativeCapabilities: PICKER_EIGHT_TABS,
        }),
      ],
    };
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    fireEvent.click(phoneProviderButton("claude-code"));
    fireEvent.click(screen.getByTestId("providers-phone-back"));
    act(() => {
      openProviderLink(null, { harnessId: "codex", tab: "env" });
    });

    expect(await screen.findByTestId("providers-phone-back")).toBeTruthy();
    openSectionPicker();
    expect(
      sectionPicker()
        .getByRole("button", { name: "Env" })
        .getAttribute("data-state"),
    ).toBe("checked");
    expect(
      within(screen.getByRole("navigation", { name: "Providers" }))
        .getByRole("button", { name: /Codex/ })
        .getAttribute("aria-current"),
    ).toBe("true");
  });

  it("returns the Local phone page to its provider list on a plain Providers open", async () => {
    providerMocks.listResult.data = {
      providers: [
        pickerProviderState({
          providerId: "claude-code",
          nativeCapabilities: PICKER_EIGHT_TABS,
        }),
        pickerProviderState({
          providerId: "codex",
          nativeCapabilities: PICKER_EIGHT_TABS,
        }),
      ],
    };
    function OpenProvidersButton() {
      const { openSettings } = useSystemTabModalActions();
      return (
        <button
          onClick={() =>
            openSettings({
              section: "providers",
              resetToGeneral: false,
              tab: null,
              draft: null,
              hostId: null,
            })
          }
        >
          Open Providers
        </button>
      );
    }
    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const providersRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings/providers",
      component: () => (
        <TooltipProvider>
          <OpenProvidersButton />
          <ProvidersSettingsPanel />
        </TooltipProvider>
      ),
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([providersRoute]),
      history: createMemoryHistory({ initialEntries: ["/settings/providers"] }),
    });
    render(<RouterProvider router={router} />);
    await screen.findByRole("button", { name: "Open Providers" });
    await waitFor(() => expect(phoneProviderButton("codex")).toBeTruthy());

    fireEvent.click(phoneProviderButton("codex"));
    expect(screen.getByTestId("providers-phone-back")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Providers" }));

    await waitFor(() =>
      expect(screen.queryByTestId("providers-phone-back")).toBeNull(),
    );
    expect(phoneProviderButton("codex")).toBeTruthy();
  });

  it("keeps the Section picker hidden until a phone provider is chosen", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(phoneProviderButton("claude-code")).toBeDefined();
    const hiddenSection = screen.getByRole("combobox", { name: "Section" });
    expect(hiddenSection.closest('[class*="max-md:hidden"]')).not.toBeNull();

    fireEvent.click(phoneProviderButton("claude-code"));
    const section = screen.getByRole("combobox", { name: "Section" });
    expect(section.closest('[class*="max-md:hidden"]')).toBeNull();

    openSectionPicker();

    // Same list and same labels the desktop rail draws, in `PROVIDER_TAB_ORDER`
    // - the point of the swap is that only the CONTAINER differs. Compared as
    // one ordered array rather than eight presence checks, since the order is
    // half of what is being asserted.
    expect(
      sectionPicker()
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([
      "Account",
      "Profiles & Limits",
      "CLI & Args",
      "Env",
      "Permissions",
      "Model Providers",
      "MCP",
      "Plugins",
    ]);
  });

  it("names each section pane, since a phone renders no tab to name it after", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    fireEvent.click(phoneProviderButton("claude-code"));
    // Radix points a pane's `aria-labelledby` at the trigger that selects it.
    // The dropdown replaces the whole `TabsList`, so that id names an element
    // that is not rendered - the phone arm labels the pane by its section
    // instead, and clears the dangling reference.
    const panel = screen.getByRole("tabpanel");
    expect(panel.getAttribute("aria-labelledby")).toBeNull();
    expect(panel.getAttribute("aria-label")).toBe("Account");
    expect(within(panel).queryByRole("region", { name: "Key" })).toBeNull();
    expect(within(panel).getByLabelText("API key")).toBeDefined();
    expect(within(panel).getByRole("button", { name: "Save" })).toBeDefined();

    fireEvent.click(
      sectionPicker().getByRole("button", { name: "Profiles & Limits" }),
    );
    const usage = screen.getByRole("tabpanel");
    expect(usage.getAttribute("aria-label")).toBe("Profiles & Limits");
    expect(within(usage).queryByLabelText("API key")).toBeNull();
    expect(within(usage).queryByRole("region", { name: "Key" })).toBeNull();
  });

  it("opens a deep link straight on the requested tab", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: openCodeCandidates,
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
        providerState({
          providerId: "traycer",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
        providerState({
          providerId: "openrouter",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
      ],
    };
    useSettingsHostScopeStore.setState({
      providerRequest: { hostId: null, harnessId: "opencode", tab: "env" },
    });

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    // The deep link's section is the one on screen, and it is READABLE on
    // arrival rather than merely present in the DOM - a phone spends no gesture
    // on a chooser for a question the caller already answered.
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.getByText("Variables")).toBeDefined();
    expect(screen.getByRole("tabpanel").getAttribute("aria-label")).toBe("Env");
  });

  it("does not make the section pane a scroll box on a phone", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    // Checked as exact class-LIST membership rather than a substring: the
    // `md:`-prefixed class contains the unprefixed one as a substring
    // (`md:overflow-y-auto` contains `overflow-y-auto`), so a substring check
    // cannot tell "scrolls at every width" from "scrolls from md up" apart -
    // and telling those two apart is the entire point of this assertion.
    // jsdom applies no CSS and computes no layout, so the class list is the
    // only observable this test has for which breakpoint a scroll declaration
    // lives under.
    const panel = screen.getByRole("tabpanel");
    const classes = panel.className.split(" ");
    expect(classes).not.toContain("overflow-y-auto");
    expect(classes).not.toContain("min-h-0");
    expect(classes).toContain("md:overflow-y-auto");
    expect(classes).toContain("md:min-h-0");
  });
});

describe("<ProvidersSettingsPanel /> MCP tab by pick", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: openCodeCandidates,
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
      ],
    };
  });

  it("draws the computer's own MCP tab on a Local row", () => {
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    selectTab("MCP");
    expect(screen.getByTestId("provider-mcp-tab")).toBeDefined();
    expect(screen.queryByTestId("environment-mcp-tab")).toBeNull();
  });

  it("draws the host's own MCP tab rather than retired Personal environment MCP UI", () => {
    useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    selectTab("MCP");
    const hostMcpTab = screen.getByTestId("provider-mcp-tab");
    expect(within(hostMcpTab).getByText("Add MCP server")).toBeTruthy();
    expect(within(hostMcpTab).getByText("No MCP servers")).toBeTruthy();
    expect(screen.queryByTestId("boundary-personal")).toBeNull();
    expect(screen.queryByTestId("environment-mcp-tab")).toBeNull();
  });
});
