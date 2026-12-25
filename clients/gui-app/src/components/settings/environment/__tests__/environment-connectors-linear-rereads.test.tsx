// @vitest-environment jsdom

import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  LINEAR_ADMIN_NEEDED,
  LINEAR_ASKED_MINE,
  LINEAR_CONNECTED,
  LINEAR_NO_TEAMS,
  LINEAR_REVOKED,
  type LinearState,
} from "@traycer/protocol/environment/__fixtures__/linear-service-fixture";
import {
  linearBot,
  prepareLinearPage,
  rowSays,
  type LinearPage,
} from "./environment-connectors-linear-support";
import { settled } from "./environment-connectors-plain-row-support";

const CONNECTED_LINE = "Connected · Acme";

/** Linear with the app's stale time, so only the window's return rereads. */
function prepare(state: LinearState): LinearPage {
  const mounted = prepareLinearPage("team", {
    state,
    bots: [linearBot("reviewer", "Reviewer")],
    unnamed: { kind: "none", canChange: true },
  });
  const { queryClient } = mounted.harness;
  const defaults = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, staleTime: 60_000 },
  });
  return mounted;
}

/** Comes back to the window, and answers how often the services were read. */
async function comeBack({
  harness,
  environmentPath,
}: LinearPage): Promise<number> {
  const reads = () =>
    harness.cloudRequests.filter(
      ({ method, url }) =>
        method === "GET" &&
        new URL(url).pathname === `${environmentPath}/connector-services`,
    ).length;
  const before = reads();
  // The reread a return starts is under way once this returns.
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  await settled(harness);
  return reads() - before;
}

describe("Linear's row when the window comes back", () => {
  it.each([
    {
      state: "an admin is needed",
      linear: LINEAR_ADMIN_NEEDED,
      line: "Needs a Linear admin · Acme",
      reads: 1,
      after: CONNECTED_LINE,
    },
    {
      state: "a link was copied",
      linear: LINEAR_ASKED_MINE,
      line: "Waiting for a Linear admin · Acme",
      reads: 1,
      after: CONNECTED_LINE,
    },
    {
      state: "no team can be read",
      linear: LINEAR_NO_TEAMS,
      line: "Connected · Acme · No Linear teams yet",
      reads: 1,
      after: CONNECTED_LINE,
    },
    {
      state: "it needs approval again",
      linear: LINEAR_REVOKED,
      line: "Needs approval again · Acme",
      reads: 0,
      after: "Needs approval again · Acme",
    },
    {
      state: "it is connected",
      linear: LINEAR_CONNECTED,
      line: CONNECTED_LINE,
      reads: 0,
      after: CONNECTED_LINE,
    },
  ])(
    "reads the services $reads more time where $state",
    async ({ linear, line, reads, after }) => {
      const mounted = prepare(linear);
      render(mounted.page, { wrapper: mounted.harness.Wrapper });
      await rowSays(line);
      await settled(mounted.harness);
      mounted.world.state = LINEAR_CONNECTED;

      expect(await comeBack(mounted)).toBe(reads);

      await rowSays(after);
    },
  );

  it("leaves a Connect view for Linear as it is", async () => {
    const mounted = prepare(LINEAR_ADMIN_NEEDED);
    render(mounted.visiting, { wrapper: mounted.harness.Wrapper });
    await screen.findByRole("button", { name: "Continue in browser" });
    await settled(mounted.harness);

    expect(await comeBack(mounted)).toBe(0);
  });
});
