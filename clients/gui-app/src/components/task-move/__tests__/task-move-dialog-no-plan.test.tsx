/** What a team without a plan offers, by what this app may say about buying. */
import "../../../../__tests__/test-browser-apis";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../__tests__/buying-cases";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { harness, openReview, reviewDialog } from "./task-move-dialog-rig";

const opened = vi.hoisted<string[]>(() => []);

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => (url: string) => {
    opened.push(url);
    return Promise.resolve();
  },
}));

afterEach(() => {
  leaveBuyingCase();
  opened.length = 0;
});

describe.each(BUYING_CASES)("a team without a plan on $name", (buyingCase) => {
  it("offers only what may be said", async () => {
    const appStorefront = enterBuyingCase(buyingCase);
    harness.planHandle = "acme";
    harness.taskMove.mockResolvedValue({
      kind: "refused",
      code: "PLAN_REQUIRED",
    });
    render(
      <RunnerHostContext
        value={createFakeRunnerHost({
          appStorefront,
          signInUrl: "https://billing.test/sign-in",
        })}
      >
        {reviewDialog()}
      </RunnerHostContext>,
    );
    openReview();

    await screen.findByText("Acme Platform has no paid plan");

    const way = {
      link: "Start a plan for Acme Platform",
      words: "You can start a plan for Acme Platform on our website",
      nothing: null,
    }[buyingCase.offer];
    expect(
      screen.queryByRole("heading", { name: "What you can do" }) !== null,
    ).toBe(way !== null);
    expect(screen.queryByText(/start a plan/i)?.textContent ?? null).toBe(way);
    expect(screen.queryByText("An admin of the team can do it.") !== null).toBe(
      way !== null,
    );
    const plans = screen.queryByRole("button", { name: "Open Plans" });
    expect(plans !== null).toBe(buyingCase.offer === "link");
    if (plans !== null) await userEvent.setup().click(plans);
    await waitFor(() => {
      expect(opened).toEqual(
        buyingCase.offer === "link"
          ? ["https://billing.test/team/acme/billing"]
          : [],
      );
    });
  });
});
