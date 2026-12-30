import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog as DialogPrimitive } from "radix-ui";
import { SystemTabModalSurface } from "@/components/layout/dialogs/system-tab-modal-host";
import { setWebApp } from "@/lib/mobile-app";

// Settings' and History's windows load their bodies when first opened. The
// Settings code never arrives here; History's arrives when the test says.
const historyCode = vi.hoisted(() => Promise.withResolvers<void>());

vi.mock("@/components/settings/settings-modal-content", async () => {
  await new Promise(() => undefined);
  return { SettingsModalContent: () => null };
});
vi.mock("@/components/epics/history-modal-content", async () => {
  await historyCode.promise;
  return { HistoryModalContent: () => <p>history body</p> };
});

function OpenModal(props: {
  readonly kind: "settings" | "history";
}): ReactNode {
  const [open, setOpen] = useState(true);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      {open ? (
        <SystemTabModalSurface
          active={{ kind: props.kind, section: null }}
          editingTheme={false}
          onPromote={null}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </DialogPrimitive.Root>
  );
}

describe("a window whose body is still loading, on the website", () => {
  beforeEach(() => setWebApp(true));
  afterEach(() => {
    cleanup();
    setWebApp(false);
  });

  it("shows a loading sign, and Escape closes it", async () => {
    render(<OpenModal kind="settings" />);

    expect(await screen.findByTestId("route-pending-screen")).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the page once its code arrives", async () => {
    render(<OpenModal kind="history" />);
    expect(await screen.findByTestId("route-pending-screen")).toBeTruthy();

    await act(async () => {
      historyCode.resolve();
      await import("@/components/epics/history-modal-content");
    });

    expect(await screen.findByText("history body")).toBeTruthy();
    expect(screen.queryByTestId("route-pending-screen")).toBeNull();
  });
});
