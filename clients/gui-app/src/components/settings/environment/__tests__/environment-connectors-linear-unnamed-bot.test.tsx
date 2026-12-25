import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ConnectorUnnamedBot } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { LINEAR_CONNECTED } from "@traycer/protocol/environment/__fixtures__/linear-service-fixture";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { authnWritesSince } from "./environment-mcp-servers-test-support";
import {
  INSTALL,
  linearBot,
  prepareLinearPage,
  rowSays,
  type LinearBot,
  type LinearWorld,
  type Viewer,
} from "./environment-connectors-linear-support";
import { SELECTED_TOOLS_SERVER_ID } from "./environment-connectors-support";
import {
  mountHeldServiceRow,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  personalPoolSource,
  poolSource,
} from "./team-configuration-test-support";
import {
  connectorNamed,
  menuOf,
  offeredBy,
  waitForOffer,
} from "./connector-list-test-support";

const REVIEWER = linearBot("reviewer", "Reviewer");
const BUILDER = linearBot("builder", "Builder");
const OTHER_REVIEWER = linearBot("second-reviewer", "Reviewer");
/** What the usage read lists, which is not what the setting offers. */
const WORKING = [
  linearBot("triage", "Triage"),
  linearBot("release", "Release notes"),
];
const SETTING = "When no bot is named";
const SAVE_FAILED = "Couldn't save. Try again.";

function chosen(bot: LinearBot, canChange: boolean): ConnectorUnnamedBot {
  return offering(bot, canChange, [REVIEWER, BUILDER]);
}

function keyOf({ taskId, botOwnerKey, botChatId }: LinearBot) {
  return { taskId, botOwnerKey, botChatId };
}

function offering(
  bot: LinearBot,
  canChange: boolean,
  choices: readonly LinearBot[],
): ConnectorUnnamedBot {
  return {
    kind: "bot",
    bot: keyOf(bot),
    name: bot.title,
    stored: true,
    canChange,
    choices: choices.map((choice) => ({
      bot: keyOf(choice),
      name: choice.title,
    })),
  };
}

/** A connected Linear with two bots, drawn with the app's stale time. */
async function mountConnected(viewer: Viewer, unnamed: LinearWorld["unnamed"]) {
  const mounted = prepareLinearPage(viewer, {
    state: LINEAR_CONNECTED,
    bots: WORKING,
    unnamed,
  });
  const { queryClient, Wrapper } = mounted.harness;
  const defaults = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, staleTime: 60_000 },
  });
  const source =
    viewer === "personal" ? personalPoolSource() : poolSource("editor");
  const view = render(
    <ConfigurationSourceContext value={source}>
      {mounted.page}
    </ConfigurationSourceContext>,
    { wrapper: Wrapper },
  );
  await rowSays("Connected · Acme");
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "2 bots" })).not.toBeNull(),
  );
  // A read that never answers is never settled.
  if (unnamed !== "unanswered") await settled(mounted.harness);
  const loseTheRight = () =>
    view.rerender(
      <ConfigurationSourceContext value={poolSource("viewer")}>
        {mounted.page}
      </ConfigurationSourceContext>,
    );
  return {
    ...mounted,
    start: mounted.harness.cloudRequests.length,
    loseTheRight,
  };
}

function moreButton(): HTMLElement {
  return screen.getByRole("button", { name: "More for Linear" });
}

function openMenu(): void {
  fireEvent.keyDown(moreButton(), { key: "Enter" });
}

function entry(name: string): HTMLElement {
  return screen.getByRole("menuitem", { name });
}

function focused(): Element {
  const element = document.activeElement;
  if (element === null) throw new Error("Nothing has the focus.");
  return element;
}

function choices() {
  return screen
    .queryAllByRole("menuitemradio")
    .map((item) => [item.textContent, item.getAttribute("aria-checked")]);
}

describe("the bot Linear's menu names", () => {
  it.each([
    {
      when: "a bot is chosen",
      unnamed: chosen(REVIEWER, true),
      shown: `${SETTING} · Reviewer`,
      pressable: true,
    },
    {
      when: "it can't be changed",
      unnamed: chosen(REVIEWER, false),
      shown: `${SETTING} · Reviewer`,
      pressable: false,
    },
    {
      when: "nobody gets it",
      unnamed: { kind: "nobody", canChange: true },
      shown: `${SETTING} · Nobody`,
      pressable: false,
    },
  ] as const)(
    "stands between Tools and Disconnect when $when",
    async ({ unnamed, shown, pressable }) => {
      await mountConnected("team", unnamed);

      await waitForOffer(() =>
        expect(menuOf(connectorNamed("Linear"))).toEqual([
          "Tools",
          shown,
          "Disconnect for Acme",
        ]),
      );
      openMenu();
      expect(entry(shown).getAttribute("aria-disabled") === "true").toBe(
        !pressable,
      );
      fireEvent.click(entry(shown));
      expect(choices()).toHaveLength(pressable ? 2 : 0);
    },
  );

  it.each([
    { when: "there is none", unnamed: { kind: "none", canChange: true } },
    { when: "it is still being read", unnamed: "unanswered" },
    { when: "the read failed", unnamed: null },
  ] as const)("is left out when $when", async ({ unnamed }) => {
    await mountConnected("team", unnamed);

    expect(menuOf(connectorNamed("Linear"))).toEqual([
      "Tools",
      "Disconnect for Acme",
    ]);
  });

  it.each([
    {
      back: "Escape",
      goBack: () => fireEvent.keyDown(focused(), { key: "Escape" }),
    },
    {
      back: "a press on the heading",
      goBack: () => fireEvent.click(entry(SETTING)),
    },
  ])(
    "opens its bots with the focus on the chosen one, and $back goes back",
    async ({ goBack }) => {
      await mountConnected("team", chosen(BUILDER, true));
      openMenu();

      fireEvent.click(entry(`${SETTING} · Builder`));

      expect(choices()).toEqual([
        ["Reviewer", "false"],
        ["Builder", "true"],
      ]);
      await waitFor(() => expect(focused().textContent).toBe("Builder"));

      goBack();

      expect(choices()).toEqual([]);
      await waitFor(() =>
        expect(focused()).toBe(entry(`${SETTING} · Builder`)),
      );
      fireEvent.keyDown(focused(), { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    },
  );

  it("saves another bot once for two presses, and names it once the server has", async () => {
    const mounted = await mountConnected("team", chosen(REVIEWER, true));
    const path = `${mounted.environmentPath}/connectors/linear/unnamed-bot`;
    const saved = Promise.withResolvers<void>();
    mounted.harness.cloudResponses.set(`PUT ${path}`, async () => {
      await saved.promise;
      mounted.world.unnamed = chosen(BUILDER, true);
      return { status: 200, text: JSON.stringify({ status: "saved" }) };
    });
    openMenu();
    fireEvent.click(entry(`${SETTING} · Reviewer`));
    const builder = screen.getByRole("menuitemradio", { name: "Builder" });

    act(() => {
      fireEvent.click(builder);
      fireEvent.click(builder);
    });

    await waitFor(() =>
      expect(authnWritesSince(mounted.harness, mounted.start)).toHaveLength(1),
    );
    expect(entry(`${SETTING} · Reviewer`).getAttribute("aria-disabled")).toBe(
      "true",
    );

    saved.resolve();

    await waitFor(() => expect(entry(`${SETTING} · Builder`)).toBeTruthy());
    await settled(mounted.harness);
    const { taskId, botOwnerKey, botChatId } = BUILDER;
    expect(authnWritesSince(mounted.harness, mounted.start)).toEqual([
      {
        method: "PUT",
        path,
        body: {
          bot: { taskId, botOwnerKey, botChatId },
          actionSnapshot: {
            tools: {
              serverId: SELECTED_TOOLS_SERVER_ID,
              updatedAt: new Date(10).toISOString(),
            },
            install: INSTALL,
          },
        },
      },
    ]);
  });

  it("lists the answer's choices in their order, not the bots that work there", async () => {
    await mountConnected("team", offering(REVIEWER, true, [BUILDER, REVIEWER]));
    openMenu();

    fireEvent.click(entry(`${SETTING} · Reviewer`));

    expect(choices()).toEqual([
      ["Builder", "false"],
      ["Reviewer", "true"],
    ]);
  });

  it.each([
    {
      when: "the server lists no choices",
      unnamed: {
        kind: "bot",
        bot: keyOf(REVIEWER),
        name: "Reviewer",
        stored: true,
        canChange: true,
      },
    },
    { when: "its list is empty", unnamed: offering(REVIEWER, true, []) },
  ] as const)("only names the bot when $when", async ({ unnamed }) => {
    await mountConnected("team", unnamed);
    openMenu();

    fireEvent.click(entry(`${SETTING} · Reviewer`));

    expect(choices()).toEqual([]);
  });

  it("keeps two bots of one name apart, and saves the one picked", async () => {
    const mounted = await mountConnected(
      "team",
      offering(REVIEWER, true, [REVIEWER, OTHER_REVIEWER]),
    );
    const path = `${mounted.environmentPath}/connectors/linear/unnamed-bot`;
    mounted.harness.cloudResponses.set(`PUT ${path}`, () => ({
      status: 200,
      text: JSON.stringify({ status: "saved" }),
    }));
    openMenu();
    fireEvent.click(entry(`${SETTING} · Reviewer`));
    expect(choices()).toEqual([
      ["Reviewer", "true"],
      ["Reviewer", "false"],
    ]);

    fireEvent.click(
      screen.getAllByRole("menuitemradio", { name: "Reviewer" })[1],
    );

    await waitFor(() =>
      expect(authnWritesSince(mounted.harness, mounted.start)).toMatchObject([
        { method: "PUT", path, body: { bot: keyOf(OTHER_REVIEWER) } },
      ]),
    );
    await settled(mounted.harness);
  });

  it("sends nothing for the bot that is chosen already", async () => {
    const mounted = await mountConnected("team", chosen(REVIEWER, true));
    openMenu();
    fireEvent.click(entry(`${SETTING} · Reviewer`));

    fireEvent.click(screen.getByRole("menuitemradio", { name: "Reviewer" }));

    expect(entry(`${SETTING} · Reviewer`)).toBeTruthy();
    await settled(mounted.harness);
    expect(authnWritesSince(mounted.harness, mounted.start)).toEqual([]);
  });

  it("sends nothing, and says the save failed, when the right to edit is lost after the press", async () => {
    const mounted = await mountConnected("team", chosen(REVIEWER, true));
    openMenu();
    fireEvent.click(entry(`${SETTING} · Reviewer`));

    fireEvent.click(screen.getByRole("menuitemradio", { name: "Builder" }));
    mounted.loseTheRight();

    expect(await screen.findByText(SAVE_FAILED)).toBeTruthy();
    await settled(mounted.harness);
    expect(authnWritesSince(mounted.harness, mounted.start)).toEqual([]);
  });

  it("keeps the old name and says so when the save is refused", async () => {
    const mounted = await mountConnected("team", chosen(REVIEWER, true));
    mounted.harness.cloudResponses.set(
      `PUT ${mounted.environmentPath}/connectors/linear/unnamed-bot`,
      () => ({
        status: 409,
        text: JSON.stringify({ code: "revision_conflict" }),
      }),
    );
    openMenu();
    fireEvent.click(entry(`${SETTING} · Reviewer`));

    fireEvent.click(screen.getByRole("menuitemradio", { name: "Builder" }));

    expect(await screen.findByText(SAVE_FAILED)).toBeTruthy();
    await settled(mounted.harness);
    // The open menu hides the rest of the page from role queries.
    fireEvent.keyDown(focused(), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitForOffer(() =>
      expect(menuOf(connectorNamed("Linear"))).toContain(
        `${SETTING} · Reviewer`,
      ),
    );
  });
});

describe("what ends a connection is called", () => {
  it("Disconnect for Linear in a Personal", async () => {
    await mountConnected("personal", { kind: "none", canChange: true });

    expect(menuOf(connectorNamed("Linear"))).toEqual(["Tools", "Disconnect"]);
  });

  it("Disconnect for another service in a team", async () => {
    mountHeldServiceRow({
      provider: "discord",
      status: "connected",
      teamsAddUrl: null,
      role: "editor",
    });

    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("Discord"))).toEqual(["Disconnect"]),
    );
  });
});
