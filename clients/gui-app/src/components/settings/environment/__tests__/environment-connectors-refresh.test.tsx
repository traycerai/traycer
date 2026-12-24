import { CHANGED_LINE } from "./environment-connectors-github-test-support";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { wireRefusal } from "./connector-return-runtime-test-support";
import {
  ACCESS_DENIED,
  ACCESS_LINE,
  MOVED_AT,
  REFUSED_LINE,
  SERVICES_READ,
  answerWith,
  expectPlainConnectRow,
  holdNext,
  mountSettings,
  openSettings,
  prepareRoute,
  press,
  requireSingleItem,
  rereadServices,
  settled,
  startRoute,
} from "./environment-connectors-plain-row-support";

describe("a Connect whose sign-in, access or page goes away mid-start", () => {
  describe.each([
    { stage: "its service read", route: SERVICES_READ, sent: 0, starts: 0 },
    { stage: "its prepare", route: prepareRoute("slack"), sent: 1, starts: 0 },
    { stage: "its start", route: startRoute("slack"), sent: 1, starts: 1 },
  ])("during $stage", ({ route, sent, starts }) => {
    it.each(["the sign-in changes", "access is lost", "the page closes"])(
      "opens nothing and leaves no line when %s",
      async (cause) => {
        const { harness, signIn, wire, runtime } = await mountSettings({});
        const page = openSettings(harness);
        await waitFor(() => requireSingleItem("Slack"));
        const held = holdNext(harness, route);
        await press("Slack", "Connect");
        await held.asked();

        if (cause === "the sign-in changes") signIn.switchTo("another-user");
        else if (cause === "the page closes") page.close();
        else {
          answerWith(harness, SERVICES_READ, ACCESS_DENIED);
          await rereadServices(harness);
          expect(await screen.findByText(ACCESS_LINE)).toBeTruthy();
        }
        held.release(null);
        await settled(harness);

        expect(runtime.opened).toEqual([]);
        expect(wire.starts()).toHaveLength(starts);
        // Only an attempt the server already holds has anything to cancel.
        expect(wire.attemptCalls().map((call) => call.operation)).toEqual(
          sent === 1 && cause !== "the sign-in changes" ? ["cancel"] : [],
        );
        if (cause === "the page closes") {
          page.reopen();
          expectPlainConnectRow(
            await waitFor(() => requireSingleItem("Slack")),
            "Slack",
          );
        }
        expect(screen.queryByText(REFUSED_LINE)).toBeNull();
      },
    );
  });

  describe.each([
    { row: "Slack", button: "Connect", provider: "slack", line: REFUSED_LINE },
    {
      row: "GitHub",
      button: "Connect another account",
      provider: "github",
      line: CHANGED_LINE,
    },
    {
      row: "GitHub",
      button: "Link my account",
      provider: "github",
      line: CHANGED_LINE,
    },
  ])("$row's $button", ({ row, button, provider, line }) => {
    it.each([
      { stage: "its service read", route: SERVICES_READ, sent: 0, starts: 0 },
      {
        stage: "its prepare",
        route: prepareRoute(provider),
        sent: 1,
        starts: 0,
      },
      { stage: "its start", route: startRoute(provider), sent: 1, starts: 1 },
    ])(
      "shows its line and opens nothing when the same person's session refreshes during $stage",
      async ({ route, sent, starts }) => {
        const { harness, wire, runtime } = await mountSettings({});
        openSettings(harness);
        await waitFor(() => requireSingleItem(row));
        const held = holdNext(harness, route);
        await press(row, button);
        await held.asked();

        await runtime.refreshSession();
        held.release(null);

        expect(await screen.findByText(line)).toBeTruthy();
        await settled(harness);
        expect(runtime.opened).toEqual([]);
        expect(wire.starts()).toHaveLength(starts);
        expect(wire.attemptCalls().map((call) => call.operation)).toEqual(
          sent === 1 ? ["cancel"] : [],
        );
        expect(screen.getByText(line)).toBeTruthy();
      },
    );
  });

  it("keeps the changed line for a service that really changed while the page closed", async () => {
    const { world, harness, wire } = await mountSettings({});
    const page = openSettings(harness);
    await waitFor(() => requireSingleItem("Slack"));
    const start = holdNext(harness, startRoute("slack"));
    await press("Slack", "Connect");
    await start.asked();
    world.updatedAt = MOVED_AT;
    page.close();
    start.release(wireRefusal(409, "revision_conflict", null));
    await settled(harness);

    page.reopen();

    expect(
      await within(await waitFor(() => requireSingleItem("Slack"))).findByText(
        REFUSED_LINE,
      ),
    ).toBeTruthy();
    expect(wire.starts()).toHaveLength(1);
  });
});
