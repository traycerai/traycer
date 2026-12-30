import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { AddHostDialog } from "@/components/settings/host-scope/add-host-dialog";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import * as platform from "@/lib/keybindings/platform";
import { setWebApp } from "@/lib/mobile-app";
import { useOnboardingTourOpenStore } from "@/stores/onboarding/onboarding-tour-open-store";

/**
 * The arrival watcher's contract: announce a host that was NOT in the last
 * COMPLETE picture of the account, and say only what is true of it. Both
 * halves broke in different releases:
 *
 *   - requiring `connectable` stranded free-plan users, whose newly enrolled
 *     remote hosts stay non-connectable by design — the dialog watched forever
 *     over a host already in the account;
 *   - trusting the click-time snapshot let a dialog opened during a list
 *     failure diff against an empty baseline, so the failed list's PRE-EXISTING
 *     hosts were announced as the new machine when the retry landed.
 */

const scopeMocks: { scope: Partial<HostScope> } = vi.hoisted(() => ({
  scope: {},
}));
const navigationMocks = vi.hoisted(() => ({
  navigateToSettingsSection: vi.fn(),
}));

vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    useHostScope: () => hostScopeFixture(scopeMocks.scope),
    useHostScopeFor: () => hostScopeFixture(scopeMocks.scope),
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
    },
  };
});

vi.mock("@/lib/settings-navigation", () => navigationMocks);

const downloadMocks = vi.hoisted(() => ({
  openLink:
    vi.fn<(url: string, kind: string, event: object) => Promise<void>>(),
  signInUrl: "",
}));

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => downloadMocks.openLink,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => ({ signInUrl: downloadMocks.signInUrl }),
}));

beforeEach(() => {
  navigationMocks.navigateToSettingsSection.mockClear();
  useAddHostDialogStore.getState().closeDialog();
});

afterEach(() => {
  cleanup();
  useAddHostDialogStore.getState().closeDialog();
  useSettingsHostScopeStore.getState().reset();
  scopeMocks.scope = {};
});

async function hostOption(overrides: {
  readonly hostId: string;
  readonly name: string;
  readonly registered: boolean;
  readonly connectable: boolean;
}) {
  const { hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return hostScopeOptionFixture(overrides);
}

describe("<AddHostDialog /> arrival", () => {
  it("announces a registered host the plan keeps non-connectable", async () => {
    // The free-plan case: the remote machine enrolled, the registry lists it,
    // and the plan gate keeps `connectable` false forever. `registered &&
    // connectable` spun on "Watching…" here for good.
    const newcomer = await hostOption({
      hostId: "host-new",
      name: "Office Linux",
      registered: true,
      connectable: false,
    });
    scopeMocks.scope = {
      hosts: [newcomer],
      isLoading: false,
      listsFailed: false,
    };
    useAddHostDialogStore.getState().openDialog([]);

    render(<AddHostDialog />);

    expect(screen.getByTestId("add-host-arrived")).not.toBeNull();
    // ...and the copy claims registration, not a connection that is not there.
    expect(
      screen.getByRole("heading", { name: "Host registered" }),
    ).not.toBeNull();
    expect(screen.queryByText(/ready to run agents/)).toBeNull();
  });

  it("still claims a connection for a host it can actually dial", async () => {
    const newcomer = await hostOption({
      hostId: "host-new",
      name: "Office Linux",
      registered: true,
      connectable: true,
    });
    scopeMocks.scope = {
      hosts: [newcomer],
      isLoading: false,
      listsFailed: false,
    };
    useAddHostDialogStore.getState().openDialog([]);

    render(<AddHostDialog />);

    expect(
      screen.getByRole("heading", { name: "Host connected" }),
    ).not.toBeNull();
    expect(screen.getByText(/ready to run agents/)).not.toBeNull();
  });

  it("does not announce a pre-existing host revealed by a recovered list", async () => {
    // Open while the registry request is failed: the click-time snapshot is
    // EMPTY, and the union is about to gain every host the failed list was
    // hiding. Diffing against that snapshot announced one of them as the new
    // machine. The baseline instead waits for the first complete picture, so
    // the recovered host lands inside it and the dialog keeps watching.
    const preExisting = await hostOption({
      hostId: "host-old",
      name: "Old Faithful",
      registered: true,
      connectable: true,
    });
    scopeMocks.scope = { hosts: [], isLoading: false, listsFailed: true };
    useAddHostDialogStore.getState().openDialog([]);

    const { rerender } = render(<AddHostDialog />);
    expect(screen.queryByTestId("add-host-arrived")).toBeNull();

    // The retry lands: the union now holds the pre-existing host.
    scopeMocks.scope = {
      hosts: [preExisting],
      isLoading: false,
      listsFailed: false,
    };
    rerender(<AddHostDialog />);

    // Not an arrival — it forms the baseline. Still watching.
    expect(screen.queryByTestId("add-host-arrived")).toBeNull();

    // A host that appears AFTER the complete picture is the real newcomer.
    const newcomer = await hostOption({
      hostId: "host-new",
      name: "Office Linux",
      registered: true,
      connectable: true,
    });
    scopeMocks.scope = {
      hosts: [preExisting, newcomer],
      isLoading: false,
      listsFailed: false,
    };
    rerender(<AddHostDialog />);

    expect(screen.getByTestId("add-host-arrived")).not.toBeNull();
    expect(
      screen.getByRole("heading", { name: "Host connected" }),
    ).not.toBeNull();
  });

  it("announces a host that finished enrolling before the first clean read", async () => {
    // Open during a failed list: the baseline waits for the retry, and a
    // fast machine can register INSIDE that window — landing in the first
    // clean read, where set membership alone swallows it as pre-existing
    // forever. The registry's createdAt breaks the tie: enrolled after this
    // dialog opened means it is the arrival being watched for, while the
    // recovered pre-existing host (old or absent createdAt) stays silent.
    const preExisting = await hostOption({
      hostId: "host-old",
      name: "Old Faithful",
      registered: true,
      connectable: true,
    });
    const { hostScopeOptionFixture } =
      await import("@/components/settings/host-scope/host-scope-fixture");
    const fastEnroller = hostScopeOptionFixture({
      hostId: "host-fast",
      name: "Office Linux",
      registered: true,
      connectable: true,
      item: {
        hostId: "host-fast",
        displayName: "Office Linux",
        platform: "linux-x64",
        kind: "personal",
        publicKey: "pk",
        createdAt: new Date().toISOString(),
        updatePolicy: "manual",
        status: {
          connectivity: "connectable",
          viewerReachability: "unknown",
          clientCloud: "ok",
          updateState: "current",
          appVersion: "1.4.2",
          lastSeenAt: new Date().toISOString(),
        },
      },
    });
    scopeMocks.scope = { hosts: [], isLoading: false, listsFailed: true };
    useAddHostDialogStore.getState().openDialog([]);

    const { rerender } = render(<AddHostDialog />);
    expect(screen.queryByTestId("add-host-arrived")).toBeNull();

    // The retry lands with BOTH: the failed list's pre-existing host and the
    // machine that enrolled during the failure window.
    scopeMocks.scope = {
      hosts: [preExisting, fastEnroller],
      isLoading: false,
      listsFailed: false,
    };
    rerender(<AddHostDialog />);

    expect(screen.getByTestId("add-host-arrived")).not.toBeNull();
    expect(
      screen.getByRole("heading", { name: "Host connected" }),
    ).not.toBeNull();
  });

  it("contains a long unbroken host name inside the identity card", async () => {
    const longName = `host-${"a".repeat(160)}.internal`;
    const newcomer = await hostOption({
      hostId: "host-long",
      name: longName,
      registered: true,
      connectable: true,
    });
    scopeMocks.scope = {
      hosts: [newcomer],
      isLoading: false,
      listsFailed: false,
    };
    useAddHostDialogStore.getState().openDialog([]);

    render(<AddHostDialog />);

    const card = screen.getByTestId("add-host-arrived");
    const name = within(card).getByLabelText(longName);
    expect(name.className).toContain("[overflow-wrap:anywhere]");
    expect(
      screen.getByRole("heading", { name: "Host connected" }),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "Set up host" })).not.toBeNull();
  });

  it("requests the arrived host before opening its Overview page", async () => {
    const newcomer = await hostOption({
      hostId: "host-new",
      name: "Office Linux",
      registered: true,
      connectable: true,
    });
    scopeMocks.scope = {
      hosts: [newcomer],
      isLoading: false,
      listsFailed: false,
    };
    useAddHostDialogStore.getState().openDialog([]);

    render(<AddHostDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Set up host" }));

    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe("host-new");
    expect(navigationMocks.navigateToSettingsSection).toHaveBeenCalledWith(
      "host",
    );
  });

  it("does not announce a directory-only row that never registered", async () => {
    // The counterweight the old `&& connectable` half was protecting: a row
    // this client can dial but the account does not know is not an enrollment.
    const unregistered = await hostOption({
      hostId: "host-dial-only",
      name: "Mystery Box",
      registered: false,
      connectable: true,
    });
    scopeMocks.scope = {
      hosts: [unregistered],
      isLoading: false,
      listsFailed: false,
    };
    useAddHostDialogStore.getState().openDialog([]);

    render(<AddHostDialog />);

    expect(screen.queryByTestId("add-host-arrived")).toBeNull();
  });
});

/**
 * The instructions are a contract with a machine nobody in this window can
 * see, and every line of the previous version was wrong: it printed a
 * `curl … | sh` installer for a URL that redirects to an HTML docs page, an
 * `install.ps1` that 404s, and then stopped at `traycer login` — which
 * authenticates and deliberately provisions nothing (`commands/login.ts`). A
 * person who followed it exactly ended with no host, and this dialog watched
 * for an arrival that could not come.
 *
 * So these lock the two facts that made it wrong, not the prose around them:
 * the fictional installers are gone, and the steps end on the command that
 * actually installs and starts the host.
 */
describe("<AddHostDialog /> setup instructions", () => {
  beforeEach(() => {
    scopeMocks.scope = { hosts: [], isLoading: false, listsFailed: false };
    useAddHostDialogStore.getState().openDialog([]);
  });

  it("ends on `host ensure`, not on `login`", () => {
    render(<AddHostDialog />);

    // The ORDER is the fact under test, not just presence: install, then
    // sign in, then the command that actually provisions. Presence checks
    // alone passed with the steps shuffled.
    const steps = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(steps).toHaveLength(3);
    expect(steps[0].textContent).toContain("npm install -g @traycerai/cli");
    expect(steps[1].textContent).toContain("traycer login");
    // The step whose absence made the whole dialog unreachable.
    expect(steps[2].textContent).toContain("traycer host ensure");
  });

  it("states the CLI package's minimum Node version", () => {
    render(<AddHostDialog />);

    const prerequisite = screen.getByText(/Requires Node/).textContent;
    expect(prerequisite).toBe("Requires Node 22.13.0 or newer.");
  });

  it("shows one installer command and switches it in place", async () => {
    const user = userEvent.setup();
    render(<AddHostDialog />);
    const npmTab = screen.getByRole("tab", { name: "npm" });
    const homebrewTab = screen.getByRole("tab", { name: "Homebrew" });

    expect(npmTab.getAttribute("data-state")).toBe("active");
    expect(npmTab.className).toContain("data-[state=active]:bg-background");
    expect(screen.getByText("npm install -g @traycerai/cli")).not.toBeNull();
    expect(
      screen.queryByText("brew install traycerai/traycer/traycer"),
    ).toBeNull();

    await user.click(homebrewTab);

    expect(homebrewTab.getAttribute("data-state")).toBe("active");
    expect(
      screen.getByText("brew install traycerai/traycer/traycer"),
    ).not.toBeNull();
    expect(screen.queryByText("npm install -g @traycerai/cli")).toBeNull();
    expect(screen.getByText("Available on macOS and Linux.")).not.toBeNull();
  });

  it("no longer prints the curl installer", () => {
    render(<AddHostDialog />);

    // Substring, not a word-boundary regex: adjacent nodes concatenate with no
    // separator in `textContent`, and one negative claim per assertion.
    expect(screen.queryByText(/curl/i)).toBeNull();
  });

  it("no longer prints the install.ps1 one-liner", () => {
    render(<AddHostDialog />);

    expect(screen.queryByText(/install\.ps1/i)).toBeNull();
  });
});

async function connectNewHost(): Promise<void> {
  const newcomer = await hostOption({
    hostId: "host-new",
    name: "Office Linux",
    registered: true,
    connectable: true,
  });
  scopeMocks.scope = {
    hosts: [newcomer],
    isLoading: false,
    listsFailed: false,
  };
}

describe("<AddHostDialog /> desktop app download", () => {
  const DOWNLOAD = { name: "Download the desktop app" } as const;

  beforeEach(() => {
    setWebApp(true);
    downloadMocks.openLink.mockReset().mockResolvedValue(undefined);
    downloadMocks.signInUrl = "";
    scopeMocks.scope = { hosts: [], isLoading: false, listsFailed: false };
    useAddHostDialogStore.getState().openDialog([]);
  });

  afterEach(() => {
    setWebApp(false);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator, "maxTouchPoints");
  });

  /** The hardware as the browser describes it. */
  function hardware(coarse: boolean, mac: boolean, touchPoints: number): void {
    const real = window.matchMedia.bind(window);
    vi.stubGlobal("matchMedia", (query: string) =>
      query === "(pointer: coarse)"
        ? { ...real(query), matches: coarse }
        : real(query),
    );
    vi.spyOn(platform, "isMac").mockReturnValue(mac);
    Object.defineProperty(navigator, "maxTouchPoints", {
      configurable: true,
      value: touchPoints,
    });
  }

  it.each([
    ["", "https://traycer.ai/download"],
    ["https://dev.traycer.ai/sign-in", "https://dev.traycer.ai/download"],
  ])("opens the download page for sign-in address %j", (signInUrl, page) => {
    downloadMocks.signInUrl = signInUrl;
    render(<AddHostDialog />);

    fireEvent.click(screen.getByRole("button", DOWNLOAD));

    expect(downloadMocks.openLink).toHaveBeenCalledWith(
      page,
      "app",
      expect.objectContaining({ button: 0 }),
    );
  });

  // Neither a phone on its side nor an iPad can run the download.
  it.each([
    ["a phone or tablet", true, false, 5],
    ["an iPad with a trackpad", false, true, 5],
  ])(
    "gives %s the address to copy instead of a button",
    async (_name, coarse, mac, touchPoints) => {
      const user = userEvent.setup();
      hardware(coarse, mac, touchPoints);
      render(<AddHostDialog />);

      expect(screen.queryByRole("button", DOWNLOAD)).toBeNull();
      await user.click(
        screen.getByRole("button", {
          name: "Copy: https://traycer.ai/download",
        }),
      );

      expect(await navigator.clipboard.readText()).toBe(
        "https://traycer.ai/download",
      );
    },
  );

  it("keeps the button on a touch-screen laptop", () => {
    hardware(false, false, 10);
    render(<AddHostDialog />);

    expect(screen.getByRole("button", DOWNLOAD)).not.toBeNull();
  });

  it("leaves the download out of the installed apps", () => {
    setWebApp(false);
    render(<AddHostDialog />);

    expect(screen.queryByRole("button", DOWNLOAD)).toBeNull();
    expect(screen.queryByText("Or use the terminal")).toBeNull();
    expect(screen.getByText(/Run these commands/)).not.toBeNull();
  });

  it("keeps the terminal steps, and drops the download on arrival", async () => {
    const { rerender } = render(<AddHostDialog />);
    expect(
      within(screen.getByRole("list")).getAllByRole("listitem"),
    ).toHaveLength(3);
    expect(screen.getByRole("button", DOWNLOAD)).not.toBeNull();

    await connectNewHost();
    rerender(<AddHostDialog />);

    expect(
      screen.getByRole("heading", { name: "Host connected" }),
    ).not.toBeNull();
    expect(screen.queryByRole("button", DOWNLOAD)).toBeNull();
  });
});

describe("<AddHostDialog /> over the tour", () => {
  afterEach(() => {
    useOnboardingTourOpenStore.getState().setOpen(false);
  });

  it("reports the arrival without the way into Settings", async () => {
    await connectNewHost();
    useOnboardingTourOpenStore.getState().setOpen(true);
    useAddHostDialogStore.getState().openDialog([]);

    render(<AddHostDialog />);

    expect(
      screen.getByRole("heading", { name: "Host connected" }),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Set up host" })).toBeNull();
  });
});
