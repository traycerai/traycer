// What is in view when a row on Settings › Sandboxes opens its sandbox's page
// and the person comes back: the real Settings over the account's cloud. jsdom
// lays nothing out, so a case sets how far the pane is scrolled and records
// what is scrolled to.
// First: registers the Settings shell's boundary mocks and its reset.
import {
  account,
  mountAccount,
  SUBJECT_HOST as SANDBOX_HOST,
} from "./account-hosts-fixture";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useLayoutEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { SandboxPageRequestHost } from "@/components/hosts/sandbox-page-request-host";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { shownHostName } from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { SettingsModalContent } from "@/components/settings/settings-modal-content";
import { SANDBOXES_PAGE_SIZE } from "@/components/settings/panels/sandboxes-list-page";
import { PANEL_PANE_SELECTOR } from "@/components/settings/use-settings-anchor-reveal";
import { TooltipProvider } from "@/components/ui/tooltip";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  clearSandboxPageRequest,
  requestSandboxPage,
} from "@/stores/sandboxes/sandbox-page-request-store";
import { resetSandboxesPage } from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

const SANDBOX_ID = "sbx_1";
const SCROLLED = 400;
const OPEN_ROW = sandboxSummaryFixture({
  id: SANDBOX_ID,
  hostId: SANDBOX_HOST,
  lastActivityAt: 1,
});

/** The rows scrolled to, by sandbox id, oldest first. */
let scrolledTo: (string | null)[] = [];

beforeEach(() => {
  scrolledTo = [];
  Element.prototype.scrollIntoView = function (options): void {
    expect(options).toEqual({ block: "nearest" });
    scrolledTo.push(this.getAttribute("data-sandbox-row"));
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  clearSandboxPageRequest();
  resetSandboxesPage();
  setSystemTabModalApi(null);
  showSection("general");
});

/** The open Settings, on the section its rail and its links pick. */
function Settings(): ReactNode {
  const actions = useSystemTabModalActions();
  const section = useSettingsSectionStore((state) => state.section);
  useLayoutEffect(() => {
    setSystemTabModalApi({
      ...actions,
      active: null,
      isOverlayActive: (kind) => kind === "settings",
    });
  }, [actions]);
  return <SettingsModalContent section={section} />;
}

function showSection(section: "general" | "sandboxes" | "host"): void {
  act(() => useSettingsSectionStore.getState().setSection(section));
}

/** Settings › Sandboxes, listing one awake sandbox whose row is folded out. */
async function mountOpenRow(): Promise<TeamPageHarness> {
  const harness = mountAccount();
  world.directory = [mockLocalHostEntry, sandboxHostEntry(SANDBOX_HOST, null)];
  world.options = null;
  account.sandboxes = [OPEN_ROW];
  account.personalMembers = [{ hostId: SANDBOX_HOST, kind: "sandbox" }];
  vi.spyOn(harness.auth, "fetchAuthenticatedUser").mockResolvedValue(
    createAuthenticatedUserFixture(undefined),
  );
  showSection("sandboxes");
  render(
    <harness.Wrapper>
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        <TooltipProvider>
          <Settings />
          <SandboxPageRequestHost />
        </TooltipProvider>
      </RunnerHostProvider>
    </harness.Wrapper>,
  );
  const name = rowName(await findRow());
  fireEvent.click(name);
  expect(name.getAttribute("aria-expanded")).toBe("true");
  return harness;
}

function findRow(): Promise<HTMLElement> {
  return screen.findByTestId("sandboxes-row", {}, { timeout: 5_000 });
}

/** The button that folds the row out. */
function rowName(row: HTMLElement): HTMLElement {
  return within(row).getByRole("button", { name: "build-box" });
}

function tickBox(): HTMLElement {
  return screen.getByRole("checkbox", { name: "Select build-box" });
}

function pane(): Element {
  const found = document.querySelector(PANEL_PANE_SELECTOR);
  if (found === null) throw new Error("Settings has no pane");
  return found;
}

async function showsItsPage(): Promise<void> {
  await waitFor(() => expect(shownHostName()).toBe("Sandbox"), {
    timeout: 5_000,
  });
}

describe("a row's page on Settings › Hosts, and back", () => {
  it("opens at its top, and comes back once to the open row, still ticked and with focus on its name", async () => {
    const harness = await mountOpenRow();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    fireEvent.click(tickBox());
    pane().scrollTop = SCROLLED;

    fireEvent.click(screen.getByRole("button", { name: "More in Hosts" }));
    await showsItsPage();
    expect(pane().scrollTop).toBe(0);
    expect(scrolledTo).toEqual([]);

    fireEvent.click(screen.getByTestId("hosts-return-link"));
    const row = await findRow();
    expect(scrolledTo).toEqual([SANDBOX_ID]);
    expect(screen.getByRole("button", { name: "More in Hosts" })).toBeTruthy();
    expect(tickBox().getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(rowName(row));
    // Focus would scroll by itself.
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });

    account.sandboxes = [{ ...OPEN_ROW, displayName: "renamed" }];
    await act(() => harness.queryClient.invalidateQueries());
    await waitFor(() => expect(row.textContent).toContain("renamed"));
    expect(scrolledTo).toEqual([SANDBOX_ID]);

    showSection("general");
    showSection("sandboxes");
    await findRow();
    expect(scrolledTo).toEqual([SANDBOX_ID]);
  });

  it("comes back to the open row on the page of the list it has moved to", async () => {
    const harness = await mountOpenRow();
    fireEvent.click(screen.getByRole("button", { name: "More in Hosts" }));
    await showsItsPage();

    account.sandboxes = [
      ...Array.from({ length: SANDBOXES_PAGE_SIZE }, (_, index) => ({
        ...OPEN_ROW,
        id: `sbx_newer_${index}`,
        hostId: `host-newer-${index}`,
        lastActivityAt: 2,
      })),
      OPEN_ROW,
    ];
    await act(() => harness.queryClient.invalidateQueries());
    fireEvent.click(screen.getByTestId("hosts-return-link"));

    expect((await findRow()).getAttribute("data-sandbox-row")).toBe(SANDBOX_ID);
    expect(scrolledTo).toEqual([SANDBOX_ID]);
  });

  it("comes back to the open row and leaves focus with what has it", async () => {
    await mountOpenRow();
    fireEvent.click(screen.getByRole("button", { name: "More in Hosts" }));
    await showsItsPage();
    const sidebarItem = screen.getByTestId("settings-sidebar-item-sandboxes");
    act(() => sidebarItem.focus());

    showSection("sandboxes");
    await findRow();

    expect(scrolledTo).toEqual([SANDBOX_ID]);
    expect(document.activeElement).toBe(sidebarItem);
  });

  it("leaves the scrolling alone when Hosts is opened again after another page", async () => {
    await mountOpenRow();
    fireEvent.click(screen.getByRole("button", { name: "More in Hosts" }));
    await showsItsPage();
    showSection("general");
    pane().scrollTop = SCROLLED;

    showSection("host");
    expect(await screen.findByTestId("hosts-return-link")).toBeTruthy();

    expect(pane().scrollTop).toBe(SCROLLED);
  });

  it("leaves the scrolling alone for a page opened from anywhere else", async () => {
    await mountOpenRow();
    pane().scrollTop = SCROLLED;

    act(() => requestSandboxPage(SANDBOX_ID, null));
    await showsItsPage();
    expect(pane().scrollTop).toBe(SCROLLED);

    showSection("sandboxes");
    await findRow();
    expect(scrolledTo).toEqual([]);
  });
});
