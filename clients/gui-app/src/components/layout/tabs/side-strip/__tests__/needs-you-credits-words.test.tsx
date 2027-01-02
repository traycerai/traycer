import type { ReactElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
  SAYS_OF_BUYING,
} from "../../../../../../__tests__/buying-cases";
import { createFakeRunnerHost } from "../../../../../../__tests__/create-fake-runner-host";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { StripAgentRow } from "../strip-agent-row";
import { NeedsYouDetail, PairNeedsYouDetail } from "../strip-section-detail";
import type { NeedsYouRow } from "../strip-sections";

const WAITING: NeedsYouRow = {
  section: "needs-you",
  reason: "credits",
  agentTitle: "Perf agent",
  agentTitleKind: "agent",
  count: 1,
  createdAt: null,
};

afterEach(() => {
  cleanup();
  leaveBuyingCase();
});

describe.each(BUYING_CASES)("a wait over credits on $name", (buyingCase) => {
  const linked = buyingCase.offer === "link";

  function renderHere(element: ReactElement): void {
    const appStorefront = enterBuyingCase(buyingCase);
    render(
      <RunnerHostContext value={createFakeRunnerHost({ appStorefront })}>
        {element}
      </RunnerHostContext>,
    );
  }

  it("is named on an agent's row", () => {
    renderHere(
      <StripAgentRow
        agent={{
          id: "a1",
          openId: "a1",
          title: "Runs",
          titleKind: "agent",
          status: "waiting",
          marks: { activity: "idle", needsYou: "credits", failed: false },
          since: 0,
          unread: false,
        }}
        pausedService={null}
        onScreen={false}
        onClick={undefined}
        onHoverChange={undefined}
      />,
    );

    const said = screen
      .getByTestId("strip-agent-a1")
      .getAttribute("aria-label");
    expect(said).toBe(
      linked
        ? "Runs, needs you: add credits"
        : "Runs, needs you: out of credits",
    );
  });

  it.each([
    { line: "a task's line", element: <NeedsYouDetail row={WAITING} /> },
    {
      line: "a pair's line",
      element: <PairNeedsYouDetail halves={[WAITING]} className="" />,
    },
  ])("is named on $line", ({ element }) => {
    renderHere(element);

    const line = screen.getByTestId("side-tab-section-detail").textContent;
    expect(line).toBe(
      linked ? "Add credits · Perf agent" : "Out of credits · Perf agent",
    );
    if (buyingCase.offer === "nothing") {
      expect(line).not.toMatch(SAYS_OF_BUYING);
    }
  });
});
