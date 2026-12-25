// @vitest-environment jsdom

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LINEAR_CONNECTED } from "@traycer/protocol/environment/__fixtures__/linear-service-fixture";
import { authnWritesSince } from "./environment-mcp-servers-test-support";
import {
  INSTALL,
  linearBot,
  linearDeclaration,
  prepareLinearPage,
  type LinearBot,
  type Viewer,
} from "./environment-connectors-linear-support";
import { pastedTokenServer } from "./environment-connectors-plain-row-fixtures";
import { settled } from "./environment-connectors-plain-row-support";
import { connectorNamed, isTile } from "./connector-list-test-support";

const SEVERAL = [
  linearBot("reviewer", "Reviewer"),
  linearBot("release", "Release notes"),
];
const ONE = [linearBot("reviewer", "Reviewer")];

/** How Linear's tools are signed in. */
type ToolsSignIn = "a browser" | "a pasted key";

async function ask(
  viewer: Viewer,
  bots: readonly LinearBot[] | null,
  signIn: ToolsSignIn,
) {
  const mounted = prepareLinearPage(viewer, {
    state: LINEAR_CONNECTED,
    bots,
    unnamed: { kind: "none", canChange: true },
  });
  if (signIn === "a pasted key")
    mounted.harness.cloudResponses.set(
      `GET ${mounted.environmentPath}/mcp-servers`,
      () => ({
        status: 200,
        text: JSON.stringify({
          servers: [pastedTokenServer(linearDeclaration())],
        }),
      }),
    );
  render(mounted.page, { wrapper: mounted.harness.Wrapper });
  await screen.findByRole("button", { name: "More for Linear" });
  await settled(mounted.harness);
  const start = mounted.harness.cloudRequests.length;
  fireEvent.keyDown(screen.getByRole("button", { name: "More for Linear" }), {
    key: "Enter",
  });
  fireEvent.click(
    screen.getByRole("menuitem", {
      name: viewer === "personal" ? "Disconnect" : "Disconnect for Acme",
    }),
  );
  const title =
    viewer === "personal"
      ? "Disconnect Linear?"
      : "Disconnect Linear for Acme?";
  const question = within(await screen.findByRole("dialog", { name: title }));
  return { ...mounted, start, question };
}

describe("Linear's Disconnect question", () => {
  it.each([
    {
      viewer: "personal",
      when: "several bots work there",
      bots: SEVERAL,
      reach:
        "Reviewer, Release notes and your other agents stop working with Linear.",
    },
    {
      viewer: "team",
      when: "several bots work there",
      bots: SEVERAL,
      reach:
        "Reviewer, Release notes and the team’s other agents stop working with Linear.",
    },
    {
      viewer: "personal",
      when: "one bot works there",
      bots: ONE,
      reach: "Reviewer and your other agents stop working with Linear.",
    },
    {
      viewer: "team",
      when: "one bot works there",
      bots: ONE,
      reach: "Reviewer and the team’s other agents stop working with Linear.",
    },
    {
      viewer: "personal",
      when: "no bot works there",
      bots: [],
      reach: "Your agents stop working with Linear.",
    },
    {
      viewer: "team",
      when: "no bot works there",
      bots: [],
      reach: "The team’s agents stop working with Linear.",
    },
    {
      viewer: "personal",
      when: "the bots can't be read",
      bots: null,
      reach: "Your agents stop working with Linear.",
    },
    {
      viewer: "team",
      when: "the bots can't be read",
      bots: null,
      reach: "The team’s agents stop working with Linear.",
    },
  ] as const)(
    "$viewer, $when: says who stops, and Cancel sends nothing",
    async ({ viewer, bots, reach }) => {
      const mounted = await ask(viewer, bots, "a browser");

      expect(mounted.question.getByText(reach)).toBeTruthy();
      expect(mounted.question.queryByRole("list")).toBeNull();

      fireEvent.click(mounted.question.getByRole("button", { name: "Cancel" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await settled(mounted.harness);
      expect(authnWritesSince(mounted.harness, mounted.start)).toEqual([]);
    },
  );

  it.each(["personal", "team"] as const)(
    "%s: Disconnect sends one write and the row goes back to the tile",
    async (viewer) => {
      const mounted = await ask(viewer, SEVERAL, "a browser");
      const path = `${mounted.environmentPath}/connector-services/linear/disconnect`;
      mounted.harness.cloudResponses.set(`POST ${path}`, () => {
        mounted.world.state = null;
        return {
          status: 200,
          text: JSON.stringify({ status: "disconnected" }),
        };
      });

      fireEvent.click(
        mounted.question.getByRole("button", { name: "Disconnect" }),
      );

      await waitFor(() => expect(isTile(connectorNamed("Linear"))).toBe(true));
      await settled(mounted.harness);
      expect(authnWritesSince(mounted.harness, mounted.start)).toMatchObject([
        {
          method: "POST",
          path,
          body: { actionSnapshot: { install: INSTALL } },
        },
      ]);
    },
  );

  it.each([
    {
      viewer: "personal",
      when: "several bots work there",
      bots: SEVERAL,
      reach:
        "Reviewer, Release notes and your other agents stop working with Linear.",
    },
    {
      viewer: "team",
      when: "several bots work there",
      bots: SEVERAL,
      reach:
        "Reviewer, Release notes and the team’s other agents stop working with Linear.",
    },
    {
      viewer: "personal",
      when: "no bot works there",
      bots: [],
      reach: "Your agents stop working with Linear.",
    },
  ] as const)(
    "$viewer, a pasted key, $when: Linear's own window, sent at once",
    async ({ viewer, bots, reach }) => {
      const mounted = await ask(viewer, bots, "a pasted key");
      const path = `${mounted.environmentPath}/connector-services/linear/disconnect`;
      mounted.harness.cloudResponses.set(`POST ${path}`, () => ({
        status: 200,
        text: JSON.stringify({ status: "disconnected" }),
      }));

      expect(mounted.question.getByText(reach)).toBeTruthy();
      expect(mounted.question.queryByRole("list")).toBeNull();
      expect(mounted.question.queryByText(/key|token|secret/iu)).toBeNull();
      const confirm = mounted.question.getByRole("button", {
        name: "Disconnect",
      });
      expect(confirm).toHaveProperty("disabled", false);

      fireEvent.click(confirm);

      await settled(mounted.harness);
      expect(authnWritesSince(mounted.harness, mounted.start)).toMatchObject([
        { method: "POST", path },
      ]);
    },
  );
});
