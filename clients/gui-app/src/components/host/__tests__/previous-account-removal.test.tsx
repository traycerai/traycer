import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PreviousAccountHeld } from "@traycer-clients/shared/host-client/previous-account-words";

const mutation = vi.hoisted(() => ({
  data: undefined as { readonly outcome: string } | undefined,
  variables: undefined as { readonly planRef: string } | undefined,
  mutate: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("@/hooks/host/use-host-previous-account", () => ({
  useHostPreviousAccountRemove: () => ({
    data: mutation.data,
    variables: mutation.variables,
    isPending: false,
    mutate: mutation.mutate,
  }),
}));

import { toast } from "sonner";
import { PreviousAccountRemoval } from "@/components/host/previous-account";

afterEach(() => {
  cleanup();
  mutation.data = undefined;
  mutation.variables = undefined;
  mutation.mutate.mockReset();
  vi.mocked(toast.error).mockReset();
});

const planA: PreviousAccountHeld = {
  held: true,
  planRef: "plan-a",
  settings: [{ providerId: "claude-code", count: 2 }],
  signIns: 1,
};
const planB: PreviousAccountHeld = {
  held: true,
  planRef: "plan-b",
  settings: [{ providerId: "claude-code", count: 5 }],
  signIns: 2,
};
const presentation = {
  kind: "window" as const,
  align: "center" as const,
  onSignOut: undefined,
};

function show(held: PreviousAccountHeld) {
  return render(
    <PreviousAccountRemoval
      hostId="host-test"
      held={held}
      presentation={presentation}
    />,
  );
}

describe("PreviousAccountRemoval window confirmation", () => {
  it("holds the shown plan through a stale result and waits for a manual second question", () => {
    const onSettled = vi.fn();
    mutation.mutate.mockImplementation(
      (_input, callbacks: { onSettled: () => void }) => {
        onSettled.mockImplementation(callbacks.onSettled);
      },
    );
    const view = show(planA);
    expect(
      screen.getByText("2 settings and 1 sign-in in Claude Code"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    expect(
      screen.getByRole("heading", {
        name: "Remove the previous account's settings?",
      }),
    ).toBeTruthy();

    view.rerender(
      <PreviousAccountRemoval
        hostId="host-test"
        held={planB}
        presentation={presentation}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(mutation.mutate).toHaveBeenCalledWith(
      { planRef: "plan-a" },
      expect.any(Object),
    );

    act(() => {
      mutation.variables = { planRef: "plan-a" };
      mutation.data = { outcome: "stale" };
      onSettled();
    });
    view.rerender(
      <PreviousAccountRemoval
        hostId="host-test"
        held={planB}
        presentation={presentation}
      />,
    );
    expect(
      screen.queryByRole("heading", {
        name: "Remove the previous account's settings?",
      }),
    ).toBeNull();
    expect(
      screen.getByText("5 settings and 2 sign-ins in Claude Code"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    const freshQuestion = screen.getByRole("heading", {
      name: "Remove the previous account's settings?",
    });
    expect(freshQuestion).toBeTruthy();
    expect(screen.getByText("5 settings in Claude Code")).toBeTruthy();
    expect(screen.getByText("2 sign-ins")).toBeTruthy();
    expect(mutation.mutate).toHaveBeenCalledTimes(1);
  });

  it("says when the computer answers that the removal failed, and leaves Remove to press again", () => {
    interface RemoveCallbacks {
      readonly onSuccess: (result: { readonly outcome: string }) => void;
      readonly onSettled: () => void;
    }
    const given: { callbacks: RemoveCallbacks | null } = { callbacks: null };
    mutation.mutate.mockImplementation(
      (_input: unknown, callbacks: RemoveCallbacks) => {
        given.callbacks = callbacks;
      },
    );
    show(planA);
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    const callbacks = given.callbacks;
    if (callbacks === null) throw new Error("the removal was not sent");

    act(() => {
      callbacks.onSuccess({ outcome: "failed" });
      callbacks.onSettled();
    });

    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't remove the previous account's settings.",
    );
    const again = screen.getByRole("button", { name: "Remove…" });
    expect(again.hasAttribute("disabled")).toBe(false);
  });
});
