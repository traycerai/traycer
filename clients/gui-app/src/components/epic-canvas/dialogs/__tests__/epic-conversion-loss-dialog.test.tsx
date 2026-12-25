import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { EpicConversionLoss } from "@traycer/protocol/host/epic/status-subscribe";
import type { EpicMigrationStatus } from "@/stores/epics/open-epic/runtime/epic-runtime-projection";
import { EpicConversionLossDialog } from "@/components/epic-canvas/dialogs/epic-conversion-loss-dialog";

interface MockState {
  migrationStatus: EpicMigrationStatus;
  conversionLoss: EpicConversionLoss | null;
  userId: string | null;
}

const mockState = vi.hoisted((): MockState => ({
  migrationStatus: "idle",
  conversionLoss: null,
  userId: "user-1",
}));

vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: (
    selector: (state: {
      readonly migration: { readonly status: EpicMigrationStatus };
      readonly conversionLoss: EpicConversionLoss | null;
    }) => unknown,
  ) =>
    selector({
      migration: { status: mockState.migrationStatus },
      conversionLoss: mockState.conversionLoss,
    }),
}));

vi.mock("@/stores/auth/auth-store", () => ({
  useAuthStore: (
    selector: (state: {
      readonly contextMetadata: { readonly userId: string } | null;
      readonly profile: { readonly userId: string } | null;
    }) => unknown,
  ) =>
    selector({
      contextMetadata:
        mockState.userId === null ? null : { userId: mockState.userId },
      profile: null,
    }),
}));

describe("<EpicConversionLossDialog />", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockState.migrationStatus = "idle";
    mockState.conversionLoss = null;
    mockState.userId = "user-1";
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("renders nothing when the task has no conversion losses or while migration is still running", () => {
    const { rerender } = render(<EpicConversionLossDialog epicId="epic-1" />);
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();

    mockState.conversionLoss = { items: [], more: 0 };
    rerender(<EpicConversionLossDialog epicId="epic-1" />);
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();

    mockState.migrationStatus = "running";
    mockState.conversionLoss = {
      items: [{ name: "Checkout spec", kind: "document", why: "older" }],
      more: 0,
    };
    rerender(<EpicConversionLossDialog epicId="epic-1" />);
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();
  });

  it("renders the three groups in order, item kinds, overflow count, and a single Close button", () => {
    mockState.conversionLoss = {
      items: [
        { name: "Checkout spec", kind: "document", why: "older" },
        { name: "System map", kind: "canvas", why: "older" },
        { name: "Image in Release notes", kind: "file", why: "lost" },
        { name: "Release notes", kind: "document", why: "partial" },
      ],
      more: 12,
    };

    render(<EpicConversionLossDialog epicId="epic-1" />);

    const dialog = screen.getByTestId("epic-conversion-loss-dialog");
    expect(dialog.textContent).toContain("Some items weren't fully recovered");
    expect(
      screen.getByTestId("epic-conversion-loss-group-older").textContent,
    ).toContain("Earlier version used");
    expect(
      screen.getByTestId("epic-conversion-loss-group-older").textContent,
    ).toContain("Checkout spec");
    expect(
      screen.getByTestId("epic-conversion-loss-group-older").textContent,
    ).toContain("Document");
    expect(
      screen.getByTestId("epic-conversion-loss-group-older").textContent,
    ).toContain("System map");
    expect(
      screen.getByTestId("epic-conversion-loss-group-older").textContent,
    ).toContain("Canvas");
    expect(
      screen.getByTestId("epic-conversion-loss-group-lost").textContent,
    ).toContain("Couldn't be recovered");
    expect(
      screen.getByTestId("epic-conversion-loss-group-lost").textContent,
    ).toContain("Image in Release notes");
    expect(
      screen.getByTestId("epic-conversion-loss-group-lost").textContent,
    ).toContain("File");
    expect(
      screen.getByTestId("epic-conversion-loss-group-partial").textContent,
    ).toContain("Some parts missing");
    expect(
      screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual([
      "Earlier version used",
      "Some parts missing",
      "Couldn't be recovered",
    ]);
    expect(screen.getByTestId("epic-conversion-loss-more").textContent).toBe(
      "and 12 more",
    );
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByTestId("epic-conversion-loss-close").textContent).toBe(
      "Close",
    );
  });

  it("hides whichever group has no items", () => {
    mockState.conversionLoss = {
      items: [{ name: "Checkout spec", kind: "document", why: "older" }],
      more: 0,
    };
    const { rerender } = render(<EpicConversionLossDialog epicId="epic-1" />);
    expect(
      screen.queryByTestId("epic-conversion-loss-group-older"),
    ).not.toBeNull();
    expect(screen.queryByTestId("epic-conversion-loss-group-lost")).toBeNull();
    expect(screen.queryByTestId("epic-conversion-loss-more")).toBeNull();

    mockState.conversionLoss = {
      items: [{ name: "Image in Release notes", kind: "file", why: "lost" }],
      more: 0,
    };
    rerender(<EpicConversionLossDialog epicId="epic-1" />);
    expect(screen.queryByTestId("epic-conversion-loss-group-older")).toBeNull();
    expect(
      screen.queryByTestId("epic-conversion-loss-group-lost"),
    ).not.toBeNull();
  });

  it("remembers dismissal once per person on this device without suppressing another person", () => {
    mockState.conversionLoss = {
      items: [{ name: "Checkout spec", kind: "document", why: "older" }],
      more: 0,
    };

    const { unmount } = render(<EpicConversionLossDialog epicId="epic-1" />);
    fireEvent.click(screen.getByTestId("epic-conversion-loss-close"));
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();
    unmount();

    const reopened = render(<EpicConversionLossDialog epicId="epic-1" />);
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();
    reopened.unmount();

    mockState.userId = "user-2";
    render(<EpicConversionLossDialog epicId="epic-1" />);
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).not.toBeNull();
  });
});
