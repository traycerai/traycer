import { act, cleanup, render, screen } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROUTE_PENDING_MS } from "@/components/loading/route-pending-screen";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { deferredWindow } from "@/lib/deferred-window";

interface ReportProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
}

function Report(props: ReportProps): ReactNode {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>{props.title}</DialogTitle>
      </DialogContent>
    </Dialog>
  );
}

function setUp() {
  const code = Promise.withResolvers<typeof Report>();
  const load = vi.fn(() => code.promise);
  const report = deferredWindow<ReportProps>(load, "Couldn't open the report.");
  function Page(): ReactNode {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open
        </button>
        <output>{open ? "open" : "closed"}</output>
        <report.Component open={open} onOpenChange={setOpen} title="Usage" />
      </>
    );
  }
  render(<Page />);
  const button = screen.getByRole("button", { name: "Open" });
  const press = () =>
    act(() => {
      button.focus();
      button.click();
    });
  return { code, load, press, button };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(toast, "error").mockReturnValue(1);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("deferredWindow", () => {
  it("loads nothing until it is opened", () => {
    const { load, press } = setUp();
    expect(load).not.toHaveBeenCalled();
    press();
    expect(load).toHaveBeenCalledOnce();
  });

  it("says it is opening only once the wait is long enough to notice", () => {
    const { press, button } = setUp();
    press();
    act(() => {
      vi.advanceTimersByTime(ROUTE_PENDING_MS - 1);
    });
    expect(screen.queryByRole("status", { name: "Opening" })).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole("status", { name: "Opening" })).not.toBeNull();
    // The window gives focus back to what has it now.
    expect(document.activeElement).toBe(button);
  });

  it("draws the window once its code is here, and the sign goes", async () => {
    const { code, press } = setUp();
    press();
    act(() => {
      vi.advanceTimersByTime(ROUTE_PENDING_MS);
    });
    await act(async () => {
      code.resolve(Report);
      await code.promise;
    });
    expect(screen.getByRole("dialog", { name: "Usage" })).not.toBeNull();
    expect(screen.queryByRole("status", { name: "Opening" })).toBeNull();
  });

  it("closes and says so when its code cannot load", async () => {
    const { code, press } = setUp();
    press();
    await act(async () => {
      code.reject(new TypeError("Failed to fetch"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      "Couldn't open the report.",
    );
    expect(screen.getByText("closed")).not.toBeNull();
    // Each further press gets an answer too.
    press();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(toast.error).toHaveBeenCalledTimes(2);
    expect(screen.getByText("closed")).not.toBeNull();
  });
});
