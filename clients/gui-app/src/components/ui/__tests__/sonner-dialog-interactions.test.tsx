import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Toaster } from "@/components/ui/sonner";
import {
  progressSuccessToast,
  progressToast,
} from "@/lib/toast/progress-toast";
import { setWebApp } from "@/lib/mobile-app";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";

async function waitForDismissableLayerListener(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0));
  });
}

describe("<Toaster /> dialog interactions", () => {
  afterEach(() => {
    toast.dismiss();
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setWebApp(false);
    useMobileNavStore.setState({ open: false });
  });

  it("keeps every toast out of sight while the website's phone menu is open", async () => {
    const real = window.matchMedia.bind(window);
    vi.stubGlobal("matchMedia", (query: string) => ({
      ...real(query),
      matches: query.startsWith("(width <"),
    }));
    setWebApp(true);
    render(<Toaster />);
    act(() => {
      toast("New in this release", { duration: Infinity });
    });
    const list = (await screen.findByText("New in this release")).closest("ol");
    expect(list?.classList.contains("invisible")).toBe(false);

    act(() => useMobileNavStore.getState().setOpen(true));
    expect(list?.classList.contains("invisible")).toBe(true);

    act(() => useMobileNavStore.getState().setOpen(false));
    expect(list?.classList.contains("invisible")).toBe(false);
    expect(screen.getByText("New in this release").closest("ol")).toBe(list);
  });

  // The mark is the sonner patch's (`patches/sonner@<version>.patch`), which is
  // keyed by the exact version: a bump drops it, and this is what notices.
  it("hides what waits for the person while the website's keyboard is up, and nothing that leaves by itself", async () => {
    const real = window.matchMedia.bind(window);
    vi.stubGlobal("matchMedia", (query: string) => ({
      ...real(query),
      matches: query.startsWith("(width <"),
    }));
    const viewport = Object.assign(new EventTarget(), {
      height: 800,
      offsetTop: 0,
      scale: 1,
    });
    vi.stubGlobal("visualViewport", viewport);
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
      800,
    );
    const show = (height: number, offsetTop: number): void => {
      act(() => {
        Object.assign(viewport, { height, offsetTop });
        viewport.dispatchEvent(new Event("resize"));
      });
    };
    setWebApp(true);
    render(<Toaster />);
    act(() => {
      toast("You're all set", { duration: Infinity });
      toast.loading("Importing");
      toast("Couldn't attach f20.txt.");
    });
    const rowOf = async (text: string) =>
      (await screen.findByText(text)).closest("li");
    const card = await rowOf("You're all set");
    const running = await rowOf("Importing");
    const message = await rowOf("Couldn't attach f20.txt.");
    expect(card?.hasAttribute("data-persistent")).toBe(true);
    expect(running?.hasAttribute("data-persistent")).toBe(true);
    expect(message?.hasAttribute("data-persistent")).toBe(false);
    const branch = card?.closest('[data-slot="toaster-branch"]');
    const keyboard = (): string | null | undefined =>
      branch?.getAttribute("data-keyboard-up");
    expect(keyboard()).toBe("false");

    // Safari, sliding the page up as far as the keyboard is tall.
    show(400, 400);
    expect(keyboard()).toBe("true");

    show(800, 0);
    expect(keyboard()).toBe("false");
    expect((await rowOf("You're all set")) === card).toBe(true);
  });

  it("does not dismiss an open dialog when a toast close button is clicked", async () => {
    const onOpenChange = vi.fn();

    render(
      <>
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogTitle>Settings</DialogTitle>
          </DialogContent>
        </Dialog>
        <Toaster />
      </>,
    );

    await waitForDismissableLayerListener();

    act(() => {
      toast.info("Settings saved");
    });

    const closeToastButton = await screen.findByRole("button", {
      name: "Close toast",
    });

    fireEvent.pointerDown(closeToastButton, {
      button: 0,
      pointerType: "mouse",
    });
    fireEvent.click(closeToastButton);

    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("renders progress with the shared close button", async () => {
    render(<Toaster />);

    act(() => {
      progressToast("Deleting worktrees", {
        description: "16/17 deleted",
        duration: Infinity,
      });
    });

    const closeToastButton = await screen.findByRole("button", {
      name: "Close toast",
    });

    fireEvent.click(closeToastButton);

    await waitFor(() => {
      expect(screen.queryByText("Deleting worktrees")).toBeNull();
    });
  });

  it("uses a four-second duration for completed progress", () => {
    const success = vi.spyOn(toast, "success").mockReturnValue("success");

    progressSuccessToast("Deleted 13 worktrees", {
      id: "worktree-delete-progress",
      cancel: null,
    });

    expect(success).toHaveBeenCalledWith("Deleted 13 worktrees", {
      id: "worktree-delete-progress",
      cancel: null,
      duration: 4000,
      icon: undefined,
    });
  });

  it("auto-dismisses a success that replaces persistent progress", async () => {
    render(<Toaster />);

    act(() => {
      progressToast("Deleting worktrees", {
        id: "worktree-delete-progress",
        description: "12/13 deleted",
        duration: Infinity,
        cancel: null,
      });
    });

    act(() => {
      progressSuccessToast("Deleted 13 worktrees", {
        id: "worktree-delete-progress",
        description: "13/13 deleted",
        duration: 20,
        cancel: null,
      });
    });

    await screen.findByText("Deleted 13 worktrees");
    expect(
      document.querySelector("[data-icon] span[aria-hidden='true']"),
    ).toBeNull();
    expect(
      document.querySelector("[data-icon] .lucide-circle-check"),
    ).not.toBeNull();

    await waitFor(
      () => {
        expect(screen.queryByText("Deleted 13 worktrees")).toBeNull();
      },
      { timeout: 500 },
    );
  });
});
