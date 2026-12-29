import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  VersionPicker,
  type VersionPickerProps,
} from "../host-overview-version-picker";
import { HostVersionRows, type HostVersionRow } from "../host-version-rows";

afterEach(cleanup);

const baseRow: HostVersionRow = {
  version: "1.3.0-rc.3",
  releasedAt: "2026-08-01T00:00:00.000Z",
  yanked: false,
  isLatest: false,
  isInstalled: false,
  unavailableReason: null,
  unavailableDetail: null,
  newerData: false,
  storeFormatConfirmation: null,
};

function renderRows(
  rows: readonly HostVersionRow[],
  onInstallAnyway: (version: string) => void,
) {
  const onInstall = vi.fn();
  render(
    <TooltipProvider>
      <HostVersionRows
        rows={rows}
        totalCount={rows.length}
        showAll={false}
        onToggleShowAll={vi.fn()}
        installingVersion={null}
        disabled={false}
        describedBy={null}
        onInstall={onInstall}
        onInstallAnyway={onInstallAnyway}
      />
    </TooltipProvider>,
  );
  return { onInstall, onInstallAnyway };
}

describe("HostVersionRows store-format actions", () => {
  it("hides the latest pill below the minimum but retains installed status", () => {
    renderRows(
      [
        {
          ...baseRow,
          version: "1.5.5",
          isLatest: true,
          isInstalled: true,
        },
      ],
      vi.fn(),
    );

    expect(screen.queryByText("latest")).toBeNull();
    expect(screen.getByText("installed")).toBeTruthy();
  });

  it.each([MINIMUM_HOST_VERSION, `${MINIMUM_HOST_VERSION}-rc.1`])(
    "shows both latest and installed pills for supported version %s",
    (version) => {
      renderRows(
        [
          {
            ...baseRow,
            version,
            isLatest: true,
            isInstalled: true,
          },
        ],
        vi.fn(),
      );

      expect(screen.getByText("latest")).toBeTruthy();
      expect(screen.getByText("installed")).toBeTruthy();
    },
  );

  it("keeps pending rows disabled but enables a blocked row through Install anyway", () => {
    const { onInstallAnyway } = renderRows(
      [
        {
          ...baseRow,
          version: "1.2.0",
          unavailableReason: "Checking agent data stores…",
          unavailableDetail: null,
        },
        {
          ...baseRow,
          version: "1.3.0-rc.2",
          unavailableReason:
            "Reads agent data store format 8; this device has 9",
          unavailableDetail:
            "Installing anyway may lose access to newer chats.",
          newerData: true,
          storeFormatConfirmation:
            "Nothing is deleted; a host that reads format 9 opens them again.",
        },
      ],
      vi.fn(),
    );

    expect(
      screen.getByRole("button", { name: "Install 1.2.0" }),
    ).toHaveProperty("disabled", true);
    screen.getByText("newer data");
    const override = screen.getByRole("button", {
      name: "Install 1.3.0-rc.2 anyway",
    });
    expect(override).toHaveProperty("disabled", false);
    fireEvent.click(override);
    expect(onInstallAnyway).toHaveBeenCalledWith("1.3.0-rc.2");
  });

  it("closes Install anyway confirmation when the policy route stops being writable", () => {
    const onInstall = vi.fn();
    const props: VersionPickerProps & { readonly checkNowShown: boolean } = {
      rows: [
        {
          ...baseRow,
          version: "1.2.0",
          unavailableReason: "Reads chat store format 8; this device has 9",
          unavailableDetail:
            "Installing anyway may lose access to newer chats.",
          newerData: true,
          storeFormatConfirmation:
            "Nothing is deleted; a host that reads format 9 opens them again.",
        },
      ],
      storeFloorNotice: true,
      totalCount: 1,
      showAll: false,
      onToggleShowAll: vi.fn(),
      includePreReleases: false,
      onIncludePreReleasesChange: vi.fn(),
      includePreReleasesExplanation: null,
      installingVersion: null,
      disabled: false,
      writable: true,
      foregroundUpdateLine: null,
      onInstall,
      awaitingFirstCheck: false,
      checking: false,
      onCheck: vi.fn(),
      failureDescription: null,
      checkNowShown: true,
    };
    const picker = (writable: boolean) => (
      <TooltipProvider>
        <VersionPicker {...props} writable={writable} />
      </TooltipProvider>
    );
    const rendered = render(picker(true));

    fireEvent.click(
      screen.getByRole("button", { name: "Install 1.2.0 anyway" }),
    );
    expect(screen.getByTestId("confirm-destructive-dialog")).not.toBeNull();

    rendered.rerender(picker(false));

    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    expect(onInstall).not.toHaveBeenCalled();
  });

  it("keeps a completed same-format row on the ordinary install path", () => {
    const { onInstall } = renderRows([baseRow], vi.fn());
    const install = screen.getByRole("button", { name: "Install 1.3.0-rc.3" });
    expect(install).toHaveProperty("disabled", false);
    fireEvent.click(install);
    expect(onInstall).toHaveBeenCalledWith("1.3.0-rc.3");
  });

  it("renders flush without an outer border when embedded and aligns unavailableReason beneath metadata beside Install anyway", () => {
    render(
      <TooltipProvider>
        <HostVersionRows
          rows={[
            {
              ...baseRow,
              version: "1.2.0",
              unavailableReason: "Reads chat store format 8; this device has 9",
              unavailableDetail: "Installing anyway may lose newer chats.",
              newerData: true,
              storeFormatConfirmation: "Nothing is deleted.",
            },
          ]}
          totalCount={1}
          showAll={false}
          onToggleShowAll={vi.fn()}
          installingVersion={null}
          disabled={false}
          describedBy={null}
          embedded
          onInstall={vi.fn()}
          onInstallAnyway={vi.fn()}
        />
      </TooltipProvider>,
    );

    const list = screen.getByTestId("host-version-rows");
    expect(list.className).not.toContain("border ");
    expect(list.className).not.toContain("rounded-lg");
    const reason = screen.getByText(
      "Reads chat store format 8; this device has 9",
    );
    const installAnyway = screen.getByRole("button", {
      name: "Install 1.2.0 anyway",
    });
    expect(reason.className).toContain("text-muted-foreground");
    expect(installAnyway.parentElement?.className).toContain("shrink-0");
  });
});
