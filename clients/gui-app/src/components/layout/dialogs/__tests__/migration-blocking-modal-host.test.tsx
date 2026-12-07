import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MigrationBlockingModalHost } from "@/components/layout/dialogs/migration-blocking-modal-host";
import { useMigrationRunStore } from "@/stores/migration/migration-run-store";

const HOST_ID = "host-a";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useMigrationRunStore.setState({ runs: new Map(), remoteRunning: false });
});

describe("<MigrationBlockingModalHost />", () => {
  it("gives focus back to the field being typed in when the migration ends", async () => {
    render(
      <>
        <input aria-label="Composer" />
        <MigrationBlockingModalHost />
      </>,
    );
    const field = screen.getByRole("textbox", { name: "Composer" });
    field.focus();

    act(() => {
      useMigrationRunStore.getState().markRunning(HOST_ID);
    });
    const modal = await screen.findByTestId("migration-blocking-modal");
    expect(modal.contains(document.activeElement)).toBe(true);

    vi.useFakeTimers();
    act(() => {
      useMigrationRunStore.getState().reset(HOST_ID);
    });
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(screen.queryByTestId("migration-blocking-modal")).toBeNull();
    expect(document.activeElement).toBe(field);
  });
});
