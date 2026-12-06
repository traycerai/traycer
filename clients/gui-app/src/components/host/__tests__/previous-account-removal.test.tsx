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
vi.mock("@/hooks/host/use-host-previous-account", () => ({
  useHostPreviousAccountRemove: () => ({
    data: mutation.data,
    variables: mutation.variables,
    isPending: false,
    mutate: mutation.mutate,
  }),
}));

import { PreviousAccountRemoval } from "@/components/host/previous-account";

afterEach(() => {
  cleanup();
  mutation.data = undefined;
  mutation.variables = undefined;
  mutation.mutate.mockReset();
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
});
