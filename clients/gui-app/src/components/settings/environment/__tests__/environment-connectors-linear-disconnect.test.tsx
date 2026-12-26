// @vitest-environment jsdom

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  LINEAR_ADMIN_NEEDED,
  LINEAR_CONNECTED,
  LINEAR_PERSON_ENDED,
  LINEAR_SIGN_IN_REFUSED,
  LINEAR_TEAM_REMOVED,
  type LinearState,
} from "@traycer/protocol/environment/__fixtures__/linear-service-fixture";
import { authnWritesSince } from "./environment-mcp-servers-test-support";
import {
  INSTALL,
  linearBot,
  linearDeclaration,
  linearReported,
  prepareLinearPage,
  type LinearBot,
  type Viewer,
} from "./environment-connectors-linear-support";
import { declaredServer } from "./mcp-skills-test-support";
import { SELECTED_TOOLS_SERVER_ID } from "./environment-connectors-support";
import { pastedTokenServer } from "./environment-connectors-plain-row-fixtures";
import { settled } from "./environment-connectors-plain-row-support";
import { connectorNamed, isTile } from "./connector-list-test-support";

const SEVERAL = [
  linearBot("reviewer", "Reviewer"),
  linearBot("release", "Release notes"),
];
const ONE = [linearBot("reviewer", "Reviewer")];

/** How Linear's tools are signed in. */
type ToolsSignIn = "a browser" | "a pasted key" | LinearState;

async function ask(
  viewer: Viewer,
  bots: readonly LinearBot[] | null,
  signIn: ToolsSignIn,
) {
  const mounted = prepareLinearPage(viewer, {
    state: typeof signIn === "string" ? LINEAR_CONNECTED : signIn,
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

  it.each([
    ["personal", "connected", LINEAR_CONNECTED],
    ["team", "connected", LINEAR_CONNECTED],
    ["team", "removed in Linear", LINEAR_TEAM_REMOVED],
    ["personal", "removed in Linear", LINEAR_TEAM_REMOVED],
    ["personal", "person's approval ended", LINEAR_PERSON_ENDED],
    ["personal", "sign-in refused", LINEAR_SIGN_IN_REFUSED],
    ["personal", "waiting for an admin", LINEAR_ADMIN_NEEDED],
  ] as const)(
    "%s, %s: Disconnect sends one write and the row goes back to the tile",
    async (viewer, _when, state) => {
      const named = state === LINEAR_CONNECTED || state === LINEAR_TEAM_REMOVED;
      const mounted = await ask(
        viewer,
        SEVERAL,
        named ? state : { ...state, tools: null, toolsServerHidden: true },
      );
      const namedReach =
        viewer === "team"
          ? "Reviewer, Release notes and the team’s other agents stop working with Linear."
          : "Reviewer, Release notes and your other agents stop working with Linear.";
      const reach = named
        ? namedReach
        : "Your agents stop working with Linear.";
      expect(mounted.question.getByText(reach)).toBeTruthy();
      expect(authnWritesSince(mounted.harness, mounted.start)).toEqual([]);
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
          body: {
            actionSnapshot: {
              install: INSTALL,
              tools: {
                serverId: SELECTED_TOOLS_SERVER_ID,
                updatedAt: new Date(10).toISOString(),
              },
            },
          },
        },
      ]);
    },
  );

  it.each([true, false])(
    "refuses a contradictory server list (hidden in the service: %s)",
    async (hidden) => {
      const mounted = prepareLinearPage("team", {
        state: LINEAR_TEAM_REMOVED,
        bots: SEVERAL,
        unnamed: { kind: "none", canChange: true },
      });
      const { harness, environmentPath } = mounted;
      const service = linearReported("env-a", LINEAR_TEAM_REMOVED, false);
      harness.cloudResponses.set(
        `GET ${environmentPath}/connector-services`,
        () => ({
          status: 200,
          text: JSON.stringify({
            connectors: [
              { ...service, toolsServerHidden: hidden || undefined },
            ],
          }),
        }),
      );
      harness.cloudResponses.set(`GET ${environmentPath}/mcp-servers`, () => ({
        status: 200,
        text: JSON.stringify({
          servers: hidden ? [pastedTokenServer(linearDeclaration())] : [],
        }),
      }));
      render(mounted.page, { wrapper: harness.Wrapper });
      const status = await screen.findByText(/Needs approval again/);
      const row = status.closest("li");
      if (!row) throw new Error("missing Linear row");
      const more = within(row).getByRole("button", {
        name: "More for Linear",
      });
      await settled(harness);
      const start = harness.cloudRequests.length;
      fireEvent.keyDown(more, { key: "Enter" });
      fireEvent.click(
        screen.getByRole("menuitem", { name: "Disconnect for Acme" }),
      );
      await screen.findByText("Couldn't disconnect. Try again.");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(authnWritesSince(harness, start)).toEqual([]);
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

const SECRET_ID = "77777777-7777-4777-8777-777777777777";
const SERVER_PREFIX = `MCP_${SELECTED_TOOLS_SERVER_ID.replace(/-/g, "").toUpperCase()}_`;
const KEPT_LINE = "Its secret, Linear token, stays on Secrets.";

interface PastedSecret {
  /** Whether it was made with the server, and so goes with it. */
  readonly owned: boolean;
  /** Whether the bots' part of Linear is connected beside the tools. */
  readonly bots: "connected" | "disconnected";
}

/** The catalogue's Linear, its pasted key a secret whose read a test answers. */
async function askWithSecret(viewer: Viewer, { owned, bots }: PastedSecret) {
  const mounted = prepareLinearPage(viewer, {
    state: { ...LINEAR_CONNECTED, status: bots },
    bots: SEVERAL,
    unnamed: { kind: "none", canChange: true },
  });
  const { environmentPath, harness } = mounted;
  const name = owned ? `${SERVER_PREFIX}TOKEN` : "Linear token";
  const kind = owned ? "mcp_credential" : "secret";
  const pasted = pastedTokenServer(
    declaredServer({
      ...linearDeclaration(),
      credential: {
        kind: "secret",
        secretId: SECRET_ID,
        secretName: name,
        owned,
      },
    }),
  );
  let removed = false;
  harness.cloudResponses.set(`GET ${environmentPath}/mcp-servers`, () => ({
    status: 200,
    text: JSON.stringify({
      servers: removed
        ? []
        : [
            {
              ...pasted,
              credentials: {
                ...pasted.credentials,
                pat: { present: true, secretId: SECRET_ID },
              },
            },
          ],
    }),
  }));
  const secretRead = Promise.withResolvers<void>();
  harness.cloudResponses.set(`GET ${environmentPath}/secrets`, async () => {
    await secretRead.promise;
    return {
      status: 200,
      text: JSON.stringify({
        secrets: [{ id: SECRET_ID, name, kind, hosts: [] }],
      }),
    };
  });
  const serverPath = `${environmentPath}/mcp-servers/${SELECTED_TOOLS_SERVER_ID}`;
  const disconnectPath = `${environmentPath}/connector-services/linear/disconnect`;
  harness.cloudResponses.set(`DELETE ${serverPath}`, () => {
    removed = true;
    return { status: 200, text: JSON.stringify({ deleted: true }) };
  });
  harness.cloudResponses.set(`POST ${disconnectPath}`, () => ({
    status: 200,
    text: JSON.stringify({ status: "disconnected" }),
  }));
  render(mounted.page, { wrapper: harness.Wrapper });
  await screen.findByRole("button", { name: "More for Linear" });
  await settled(harness);
  const start = harness.cloudRequests.length;
  fireEvent.keyDown(screen.getByRole("button", { name: "More for Linear" }), {
    key: "Enter",
  });
  fireEvent.click(
    screen.getByRole("menuitem", {
      name: viewer === "personal" ? "Disconnect" : "Disconnect for Acme",
    }),
  );
  const question = within(
    await screen.findByRole("dialog", {
      name:
        viewer === "personal"
          ? "Disconnect Linear?"
          : "Disconnect Linear for Acme?",
    }),
  );
  return {
    ...mounted,
    start,
    question,
    serverPath,
    disconnectPath,
    answerSecret: () => secretRead.resolve(),
  };
}

const ASKERS = [
  {
    viewer: "personal",
    reach:
      "Reviewer, Release notes and your other agents stop working with Linear.",
  },
  {
    viewer: "team",
    reach:
      "Reviewer, Release notes and the team’s other agents stop working with Linear.",
  },
] as const;

describe("Linear's Disconnect question over a secret", () => {
  it.each(
    ASKERS.flatMap((asker) => [
      {
        ...asker,
        secret: "picked",
        owned: false,
        line: KEPT_LINE,
        bots: "connected" as const,
        removes: false,
      },
      {
        ...asker,
        secret: "made with the server",
        owned: true,
        line: null,
        bots: "connected" as const,
        removes: false,
      },
      {
        ...asker,
        secret: "picked, the bots' part off",
        owned: false,
        line: KEPT_LINE,
        // Bots that are already off aren't named.
        reach:
          asker.viewer === "personal"
            ? "Your agents stop working with Linear."
            : "The team’s agents stop working with Linear.",
        bots: "disconnected" as const,
        removes: true,
      },
    ]),
  )(
    "$viewer, a secret $secret: waits for its read, then sends one request",
    async ({ viewer, reach, owned, bots, line, removes }) => {
      const mounted = await askWithSecret(viewer, { owned, bots });
      const confirm = mounted.question.getByRole("button", {
        name: "Disconnect",
      });
      expect(confirm).toHaveProperty("disabled", true);
      fireEvent.click(confirm);
      expect(authnWritesSince(mounted.harness, mounted.start)).toEqual([]);

      mounted.answerSecret();

      await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
      expect(mounted.question.getByText(reach)).toBeTruthy();
      expect(mounted.question.queryByRole("list")).toBeNull();
      expect(
        mounted.question
          .queryAllByText(/secret/iu)
          .map((element) => element.textContent),
      ).toEqual(line === null ? [] : [line]);

      fireEvent.click(confirm);

      await settled(mounted.harness);
      expect(authnWritesSince(mounted.harness, mounted.start)).toMatchObject([
        removes
          ? { method: "DELETE", path: mounted.serverPath }
          : { method: "POST", path: mounted.disconnectPath },
      ]);
    },
  );
});
