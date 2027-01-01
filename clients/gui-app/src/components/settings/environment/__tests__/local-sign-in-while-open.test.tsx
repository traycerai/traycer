import {
  act,
  configure,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  openSignInDialog,
  type OpenSignIn,
} from "./local-sign-in-test-support";

const WAYS_OF_CLOSING: readonly {
  readonly way: string;
  readonly close: (signIn: OpenSignIn) => Promise<void>;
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
      const signIn = await openSignInDialog("devin");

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

  it.each([
    { phase: "sending", close: "Escape" },
    { phase: "sending", close: "unmount" },
    { phase: "checking", close: "Escape" },
    { phase: "checking", close: "unmount" },
  ])(
    "releases the holder on $close while $phase a code",
    async ({ phase, close }) => {
      const { user, dialog, harness, holderId, view, acceptCode } =
        await openSignInDialog("claude-code");
      const controls = within(dialog);
      fireEvent.paste(await controls.findByLabelText("Paste the code"), {
        clipboardData: { getData: () => "synthetic-code#state" },
      });
      await controls.findByText("Sending the code…");
      if (phase === "checking") {
        acceptCode();
        await controls.findByText("Checking approval…");
      }
      expect(
        controls.getByRole("button", { name: "Cancel sign-in" }),
      ).toHaveProperty("disabled", true);
      if (close === "Escape") await user.keyboard("{Escape}");
      else view.unmount();
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => {
        expect(harness.paramsOf("providers.cancelLogin")).toEqual([
          { providerId: "claude-code", profileId: null, holderId },
        ]);
      });
      if (phase === "sending") acceptCode();
    },
  );

  it("releases a remote Codex sign-in on dismissal", async () => {
    const { user, harness, holderId } = await openSignInDialog("codex");
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(harness.paramsOf("providers.cancelLogin")).toEqual([
        { providerId: "codex", profileId: null, holderId },
      ]);
    });
  });

  it("keeps renewing after a lost request and shows Devin's reason when its browser wait expires", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { dialog, refuse, loseWait, harness } =
      await openSignInDialog("devin");
    await act(() => vi.advanceTimersByTimeAsync(24000));
    await act(() => {
      loseWait();
      return Promise.resolve();
    });
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(2);
    expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(570000));
    expect(harness.paramsOf("providers.touchLogin")).toHaveLength(10);
    expect(
      within(dialog).getByRole("button", { name: "Cancel sign-in" }),
    ).toBeDefined();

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
    const { user, harness } = await openSignInDialog("devin");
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
    const { harness } = await openSignInDialog("devin");

    expect(harness.paramsOf("providers.cancelLogin")).toEqual([]);
  });

  it("closes its dialog by itself once it worked, and is not cancelled by that", async () => {
    const { harness, finish } = await openSignInDialog("devin");

    finish();

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(harness.paramsOf("providers.cancelLogin")).toEqual([]);
  });

  it.each(["devin", "devin-with-link", "codex"] as const)(
    "renews %s immediately and every minute until the dialog goes away",
    async (attempt) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { harness, dialog, view } = await openSignInDialog(attempt);
      const browser = within(dialog).queryByRole("button", {
        name: /Open browser/,
      });
      if (attempt === "devin") expect(browser).toBeNull();
      if (attempt === "devin-with-link") expect(browser).not.toBeNull();
      if (attempt === "codex")
        expect(within(dialog).getByText("ABCD-EFGH")).toBeDefined();
      const providerId = attempt === "codex" ? "codex" : "devin";
      for (let minute = 0; minute <= 5; minute += 1) {
        if (minute > 0) await vi.advanceTimersByTimeAsync(60_000);
        expect(harness.paramsOf("providers.touchLogin")).toEqual(
          Array.from({ length: minute + 1 }, () => ({
            providerId,
            profileId: null,
          })),
        );
      }
      view.unmount();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(harness.paramsOf("providers.touchLogin")).toHaveLength(6);
    },
  );
});
