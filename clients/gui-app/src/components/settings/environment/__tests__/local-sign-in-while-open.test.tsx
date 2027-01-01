import { configure, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  openDevinSignInDialog,
  type OpenDevinSignIn,
} from "./local-sign-in-test-support";

const WAYS_OF_CLOSING: readonly {
  readonly way: string;
  readonly close: (signIn: OpenDevinSignIn) => Promise<void>;
}[] = [
  {
    way: "Cancel",
    close: ({ user, dialog }) =>
      user.click(
        within(dialog).getByRole("button", { name: "Cancel sign-in" }),
      ),
  },
  { way: "Escape", close: ({ user }) => user.keyboard("{Escape}") },
  {
    way: "the dialog's own close button",
    close: ({ user, dialog }) =>
      user.click(within(dialog).getByRole("button", { name: "Close" })),
  },
  {
    way: "a click outside",
    close: ({ user }) => {
      const outside = document.querySelector('[data-slot="dialog-overlay"]');
      if (outside === null) throw new Error("expected the dialog's overlay");
      return user.click(outside);
    },
  },
  {
    way: "the page going away",
    close: ({ view }) => {
      view.unmount();
      return Promise.resolve();
    },
  },
];

describe("a sign-in on a computer, while its dialog waits", () => {
  afterEach(() => {
    configure({ reactStrictMode: false });
    vi.useRealTimers();
  });

  it.each(WAYS_OF_CLOSING)(
    "is released on the computer when $way closes the dialog",
    async ({ close }) => {
      const signIn = await openDevinSignInDialog();

      await close(signIn);

      await waitFor(() => {
        expect(signIn.harness.paramsOf("providers.cancelLogin")).toEqual([
          {
            providerId: "devin",
            profileId: null,
            holderId: signIn.holderId,
          },
        ]);
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => {
        expect(signIn.harness.queryClient.isMutating()).toBe(0);
      });
      expect(signIn.harness.paramsOf("providers.cancelLogin")).toHaveLength(1);
    },
  );

  it("shows Devin's reason and a retry when its browser wait expires", async () => {
    const { dialog, refuse } = await openDevinSignInDialog();

    refuse("Authentication timed out");

    const alert = await within(dialog).findByRole("alert");
    expect(
      within(alert).getByText("Devin turned down this sign-in."),
    ).toBeDefined();
    expect(within(alert).getByText("Authentication timed out")).toBeDefined();
    expect(
      within(dialog).getByRole("button", { name: "Try again" }),
    ).toBeDefined();
  });

  it("does not carry a closed sign-in's disconnect into the next dialog", async () => {
    const { user, harness } = await openDevinSignInDialog();
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(screen.queryByText("the client disconnected")).toBeNull();

    await user.click(await screen.findByRole("button", { name: "Sign in" }));
    await waitFor(() => {
      expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(2);
    });
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByRole("button", { name: "Cancel sign-in" }),
    ).toBeDefined();
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("is not ended by the remount React does in development", async () => {
    configure({ reactStrictMode: true });
    const { harness } = await openDevinSignInDialog();

    expect(harness.paramsOf("providers.cancelLogin")).toEqual([]);
  });

  it("closes its dialog by itself once it worked, and is not cancelled by that", async () => {
    const { harness, finish } = await openDevinSignInDialog();

    finish();

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(harness.paramsOf("providers.cancelLogin")).toEqual([]);
  });

  it("is kept open on the computer, though Devin gives the dialog no link to show", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { harness } = await openDevinSignInDialog();

    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(60_000);

    await waitFor(() => {
      expect(harness.paramsOf("providers.touchLogin")).toEqual([
        { providerId: "devin", profileId: null },
        { providerId: "devin", profileId: null },
      ]);
    });
  });
});
