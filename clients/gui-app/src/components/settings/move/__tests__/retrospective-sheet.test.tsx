import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { EnvironmentItemStatus } from "@traycer/protocol/host/environment-schemas";
import { RETROSPECTIVE_GOT_IT } from "@/components/settings/move/retrospective-copy";
import { sharedInUseFromItems } from "@/components/settings/move/review-inventory";
import {
  RetrospectiveSheet,
  type SharedInUseItem,
  type StillLocalRow,
} from "@/components/settings/move/retrospective-sheet";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

const openProvider = vi.hoisted(() => vi.fn());
vi.mock("@/stores/tabs/system-tab-modal-bridge", () => ({
  getSystemTabModalApi: () => ({ openSettings: openProvider }),
}));
const navigateMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: (section: string): void => {
    navigateMock(section);
  },
}));

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  navigateMock.mockReset();
  openProvider.mockReset();
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

const OCT_14 = Date.UTC(2026, 9, 14, 12, 0, 0);

const SHARED: readonly SharedInUseItem[] = [
  {
    id: "keys",
    label: "2 API keys",
    names: ["Codex", "OpenCode"],
    page: "providers",
  },
];

const STILL_LOCAL: readonly StillLocalRow[] = [
  { id: "records", summary: "settings are not in Personal yet" },
];

interface SheetOverrides {
  readonly open: boolean;
  readonly inventoryReady: boolean;
  readonly shownAt: number | null;
  readonly onShown: () => void;
  readonly onAcknowledged: () => void;
  readonly onOpenChange: (open: boolean) => void;
  readonly onMoveToPersonal: () => void;
  readonly onStopSharing: (() => void) | null;
  readonly evidenceVersion: string | null;
  readonly evidenceAt: number | null;
}

function sheetElement(overrides: SheetOverrides): ReactNode {
  return (
    <RetrospectiveSheet
      open={overrides.open}
      inventoryReady={overrides.inventoryReady}
      hostName="MacBook Pro"
      evidence={{
        version: overrides.evidenceVersion,
        at: overrides.evidenceAt,
      }}
      sharedInUse={SHARED}
      roomShared="The skills folder (6 skills) and the agent selection guide"
      appliedOn={["MacBook Pro", "dev-box"]}
      stillLocal={STILL_LOCAL}
      inventoryRead={null}
      onOpenChange={overrides.onOpenChange}
      onShown={overrides.onShown}
      onAcknowledged={overrides.onAcknowledged}
      onMoveToPersonal={overrides.onMoveToPersonal}
      onStopSharing={overrides.onStopSharing}
    />
  );
}

function renderSheet(overrides: SheetOverrides): void {
  render(sheetElement(overrides));
}

function openSheet() {
  const onShown = vi.fn();
  const onAcknowledged = vi.fn();
  const onOpenChange = vi.fn();
  const onMoveToPersonal = vi.fn();
  const onStopSharing = vi.fn();
  renderSheet({
    open: true,
    inventoryReady: true,
    shownAt: null,
    onShown,
    onAcknowledged,
    onOpenChange,
    onMoveToPersonal,
    onStopSharing,
    evidenceVersion: "1.5.2",
    evidenceAt: OCT_14,
  });
  return {
    onShown,
    onAcknowledged,
    onOpenChange,
    onMoveToPersonal,
    onStopSharing,
  };
}

const smtpPassword: EnvironmentItemStatus = {
  kind: "secret",
  key: "NOTIFICATION_SMTP_PASSWORD",
  os: "macos",
  desiredRevision: 1,
  status: "applied",
  code: "ok",
  args: { exitStatus: null, stage: null, durationMs: null, kind: null },
  brokerEnforced: null,
  minimumHostVersion: null,
  appliedAs: null,
};

/** The sheet listing `sharedInUse`, with nothing shared from the room. */
function renderSharing(sharedInUse: readonly SharedInUseItem[]): void {
  render(
    <RetrospectiveSheet
      open
      inventoryReady
      hostName="MacBook Pro"
      evidence={{ version: "1.5.2", at: OCT_14 }}
      sharedInUse={sharedInUse}
      roomShared={null}
      appliedOn={["MacBook Pro"]}
      stillLocal={STILL_LOCAL}
      inventoryRead={null}
      onOpenChange={vi.fn()}
      onShown={vi.fn()}
      onAcknowledged={vi.fn()}
      onMoveToPersonal={vi.fn()}
      onStopSharing={vi.fn()}
    />,
  );
}

/** One applied connector, secret and setup script. */
const SHARED_BY_PAGE = sharedInUseFromItems([
  { ...smtpPassword, kind: "mcp_server", key: "tickets", os: "any" },
  smtpPassword,
  { ...smtpPassword, kind: "setup_script", key: "bootstrap", os: "any" },
]);

describe("RetrospectiveSheet", () => {
  it("records shown when it opens and acknowledged only on Got it", () => {
    const handlers = openSheet();
    expect(handlers.onShown).toHaveBeenCalledTimes(1);
    expect(handlers.onAcknowledged).not.toHaveBeenCalled();
    expect(screen.getByTestId("retrospective-no-consent").textContent).toBe(
      "You never approved this upload.",
    );
    fireEvent.click(screen.getByTestId("retrospective-got-it"));
    expect(handlers.onAcknowledged).toHaveBeenCalledTimes(1);
    expect(handlers.onOpenChange).toHaveBeenCalledWith(false);
    expect(
      screen.getByRole("button", { name: RETROSPECTIVE_GOT_IT }),
    ).toBeTruthy();
  });

  it("labels the shared files and draws no held row", () => {
    openSheet();
    expect(screen.getByText("Shared files")).toBeTruthy();
    expect(
      screen.getByText(
        "The skills folder (6 skills) and the agent selection guide",
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId("retrospective-held-commands")).toBeNull();
    expect(screen.queryByText("Commands on hold")).toBeNull();
  });

  it("records no acknowledgement when the sheet is closed", () => {
    const handlers = openSheet();
    fireEvent.keyDown(screen.getByTestId("retrospective-sheet"), {
      key: "Escape",
    });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(handlers.onAcknowledged).not.toHaveBeenCalled();
    expect(handlers.onShown).toHaveBeenCalledTimes(1);
  });

  it("records shown only once the inventory it shows has loaded", () => {
    const onShown = vi.fn();
    const overrides: SheetOverrides = {
      open: true,
      inventoryReady: false,
      shownAt: null,
      onShown,
      onAcknowledged: vi.fn(),
      onOpenChange: vi.fn(),
      onMoveToPersonal: vi.fn(),
      onStopSharing: vi.fn(),
      evidenceVersion: null,
      evidenceAt: null,
    };
    const { rerender } = render(sheetElement(overrides));
    expect(onShown).not.toHaveBeenCalled();

    rerender(sheetElement({ ...overrides, inventoryReady: true }));
    expect(onShown).toHaveBeenCalledTimes(1);
  });

  it("does not render while closed, so it is shown once", () => {
    const onShown = vi.fn();
    renderSheet({
      open: false,
      inventoryReady: true,
      shownAt: null,
      onShown,
      onAcknowledged: vi.fn(),
      onOpenChange: vi.fn(),
      onMoveToPersonal: vi.fn(),
      onStopSharing: vi.fn(),
      evidenceVersion: "1.5.2",
      evidenceAt: OCT_14,
    });
    expect(onShown).not.toHaveBeenCalled();
    expect(screen.queryByTestId("retrospective-sheet")).toBeNull();
  });

  it.each([
    [
      "1.5.2",
      OCT_14,
      "Traycer 1.5.2 shared this computer's settings into Personal on 14 Oct without asking.",
    ],
    [
      null,
      OCT_14,
      "An earlier version of Traycer shared this computer's settings into Personal on 14 Oct without asking.",
    ],
    [
      "1.5.2",
      null,
      "Traycer 1.5.2 shared this computer's settings into Personal without asking; the date wasn't recorded.",
    ],
    [
      null,
      null,
      "An earlier version of Traycer shared this computer's settings into Personal without asking; the date wasn't recorded.",
    ],
  ])(
    "names the upload from its evidence (version %s, at %s) without ever saying unknown",
    (evidenceVersion, evidenceAt, line) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(Date.UTC(2026, 9, 15, 12, 0, 0)));
      renderSheet({
        open: true,
        inventoryReady: true,
        shownAt: null,
        onShown: vi.fn(),
        onAcknowledged: vi.fn(),
        onOpenChange: vi.fn(),
        onMoveToPersonal: vi.fn(),
        onStopSharing: vi.fn(),
        evidenceVersion,
        evidenceAt,
      });
      const sheet = screen.getByTestId("retrospective-sheet");
      expect(within(sheet).getByText(line)).toBeTruthy();
      expect(sheet.textContent).not.toMatch(/unknown/i);
    },
  );

  it("hides Stop using Personal when none is offered, and keeps Got it", () => {
    renderSheet({
      open: true,
      inventoryReady: true,
      shownAt: null,
      onShown: vi.fn(),
      onAcknowledged: vi.fn(),
      onOpenChange: vi.fn(),
      onMoveToPersonal: vi.fn(),
      onStopSharing: null,
      evidenceVersion: "1.5.2",
      evidenceAt: OCT_14,
    });
    expect(screen.queryByTestId("retrospective-stop-sharing")).toBeNull();
    expect(screen.getByTestId("retrospective-got-it")).toBeTruthy();
  });

  it("opens the page that owns a shared item, and offers Stop using Personal", () => {
    const { onStopSharing } = openSheet();
    fireEvent.click(screen.getByTestId("retrospective-link-keys"));
    expect(navigateMock).toHaveBeenCalledWith("providers");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Stop using Personal on this computer",
      }),
    );
    expect(onStopSharing).toHaveBeenCalledTimes(1);
  });

  it("shows an applied notification password as an ordinary secret", () => {
    renderSharing(sharedInUseFromItems([smtpPassword]));
    const link = screen.getByRole("button", { name: "1 secret" });
    fireEvent.click(link);
    expect(navigateMock).toHaveBeenCalledWith("secrets");
    expect(screen.queryByText(/mail password/)).toBeNull();
  });

  it("opens Providers on the MCP tab for connectors, and links no page Local lacks, under a Local pick", () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "host-old", hostName: "Old laptop" },
    });
    renderSharing(SHARED_BY_PAGE);

    for (const label of ["1 secret", "1 setup script", "1 MCP server"]) {
      fireEvent.click(screen.getByText(label));
    }

    expect(openProvider.mock.calls).toMatchObject([
      [
        {
          section: "providers",
          hostId: null,
          provider: { tab: "mcp" },
        },
      ],
    ]);
  });

  it("shows a plain group's names to the keyboard under a Local pick", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "host-old", hostName: "Old laptop" },
    });
    renderSharing(SHARED_BY_PAGE);

    act(() => screen.getByText("1 secret").focus());

    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "NOTIFICATION_SMTP_PASSWORD",
    );
  });

  it("opens the Connectors and setup script pages under a Personal pick", () => {
    useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
    renderSharing(SHARED_BY_PAGE);

    fireEvent.click(screen.getByRole("button", { name: "1 MCP server" }));
    fireEvent.click(screen.getByRole("button", { name: "1 setup script" }));

    expect(navigateMock.mock.calls).toEqual([
      ["mcp-servers"],
      ["machine-setup"],
    ]);
  });
});
