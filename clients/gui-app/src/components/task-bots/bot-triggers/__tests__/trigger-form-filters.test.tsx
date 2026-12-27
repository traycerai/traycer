/**
 * The filters under a Sentry event: the levels' and the alert rules' menus.
 * Over a fake connector client (`bot-triggers-test-support.tsx`).
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConnectorBindingDetails,
  ConnectorBindingWrite,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  BASE,
  botComputer,
  choosePlace,
  createServer,
  deferred,
  endTriggersTest,
  isChecked,
  mount,
  only,
  openEdit,
  openService,
  saveButton,
  single,
  startTriggersTest,
  type Server,
} from "./bot-triggers-test-support";
import {
  MANAGE_URL,
  PROJECTS,
  SENTRY_FORM,
  answerRules,
  closeMenu,
  openFilter,
  rulesAnswer,
  rulesPage,
  sentryRow,
  type AlertRule,
} from "./sentry-trigger-test-support";

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => null,
}));

beforeEach(startTriggersTest);
afterEach(endTriggersTest);

const RULES: readonly AlertRule[] = [
  { key: "3", label: "Checkout error spike", sendsToTraycer: true },
  { key: "7", label: "Payment failures", sendsToTraycer: true },
  { key: "9", label: "Slow checkout", sendsToTraycer: true },
];
const ONE_OF_THREE: readonly AlertRule[] = [
  { key: "3", label: "Checkout error spike", sendsToTraycer: false },
  { key: "7", label: "Payment failures", sendsToTraycer: true },
  { key: "9", label: "Slow checkout", sendsToTraycer: false },
];
const NONE_OF_THREE: readonly AlertRule[] = ONE_OF_THREE.map((rule) => ({
  ...rule,
  sendsToTraycer: false,
}));

function alertRow(rules: readonly string[] | null) {
  return sentryRow("project:123", [
    {
      kind: "alert.triggered",
      parameters: rules === null ? {} : { rules: [...rules] },
    },
  ]);
}

function sentryServer(
  rules: readonly AlertRule[],
  bindings: ConnectorBindingDetails[],
): Server {
  return createServer({
    options: PROJECTS,
    bindings,
    intercept: answerRules(() => Promise.resolve(rulesAnswer(rules))),
  });
}

function item(name: string | RegExp): HTMLElement {
  return screen.getByRole("menuitemcheckbox", { name });
}

/** The triggers of the one write of `op`. */
async function sentTriggers(
  server: Server,
  op: "bindings.create" | "bindings.update",
): Promise<ConnectorBindingWrite["triggers"]> {
  await waitFor(() => {
    expect(only(server, op)).toHaveLength(1);
  });
  return single(only(server, op)).binding.triggers;
}

async function editAlert(user: UserEvent): Promise<void> {
  await openEdit(user, "Inbox");
}

describe("the rules of an alert", () => {
  it("sends saved rules back letter for letter when something else is edited", async () => {
    const server = sentryServer(RULES, [
      alertRow(["Checkout error spike", "id:7:Payment failures"]),
    ]);
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await openFilter(user, "Rule");
    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: "Slow checkout" }),
    );
    closeMenu();
    await user.click(screen.getByRole("checkbox", { name: "Issue resolved" }));

    await user.click(saveButton());

    expect(await sentTriggers(server, "bindings.update")).toStrictEqual([
      {
        kind: "alert.triggered",
        parameters: {
          rules: [
            "Checkout error spike",
            "id:7:Payment failures",
            "id:9:Slow checkout",
          ],
        },
      },
      { kind: "issue.resolved", parameters: {} },
    ]);
  });

  it("stores a ticked rule by its ID and name", async () => {
    const server = sentryServer(RULES, []);
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await openService("Sentry");
    await user.click(screen.getByRole("checkbox", { name: "Issue created" }));
    await user.click(screen.getByRole("checkbox", { name: "Alert triggered" }));
    await openFilter(user, "Rule");
    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: "Payment failures" }),
    );
    closeMenu();

    await user.click(saveButton());

    expect(await sentTriggers(server, "bindings.create")).toStrictEqual([
      {
        kind: "alert.triggered",
        parameters: { rules: ["id:7:Payment failures"] },
      },
    ]);
  });

  it("shows a rule saved by name as ticked, and unticking the last one removes the filter", async () => {
    const server = sentryServer(RULES, [alertRow(["Checkout error spike"])]);
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await openFilter(user, "Rule");
    const named = await screen.findByRole("menuitemcheckbox", {
      name: "Checkout error spike",
    });
    expect(isChecked(named)).toBe(true);

    await user.click(named);
    closeMenu();
    await user.click(saveButton());

    expect(await sentTriggers(server, "bindings.update")).toStrictEqual([
      { kind: "alert.triggered", parameters: {} },
    ]);
  });

  it("shows a rule saved by its ID alone under the listed name, and sends it back as saved", async () => {
    const server = sentryServer(RULES, [alertRow(["id:7"])]);
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await openFilter(user, "Rule");
    const byId = await screen.findByRole("menuitemcheckbox", {
      name: "Payment failures",
    });
    expect(isChecked(byId)).toBe(true);
    closeMenu();
    await user.click(screen.getByRole("checkbox", { name: "Issue resolved" }));

    await user.click(saveButton());

    expect(await sentTriggers(server, "bindings.update")).toStrictEqual([
      { kind: "alert.triggered", parameters: { rules: ["id:7"] } },
      { kind: "issue.resolved", parameters: {} },
    ]);
  });

  it("calls a rule saved by its ID alone by its number until the rules can be read", async () => {
    const list = deferred();
    const server = createServer({
      options: PROJECTS,
      bindings: [alertRow(["id:7"])],
      intercept: answerRules(async () => {
        await list.promise;
        return { kind: "unavailable" };
      }),
    });
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await screen.findByRole("button", { name: "Rule: Loading rules" });
    await openFilter(user, "Rule");
    expect(isChecked(item("Rule 7"))).toBe(true);

    list.resolve();
    await screen.findByText("Couldn't load rules", undefined, {
      timeout: 10_000,
    });
    expect(isChecked(item("Rule 7"))).toBe(true);
    closeMenu();
    expect(screen.getByRole("button", { name: "Rule: Rule 7" })).toBeTruthy();
  });

  it("cleans the names of the rules, and calls one without a name by its number", async () => {
    const server = sentryServer(
      [
        { key: "7", label: "" },
        { key: "8", label: "Pay\u202ement\nfailures" },
      ],
      [alertRow(["id:8:Pay\u202ement\nfailures"])],
    );
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await openFilter(user, "Rule");

    await screen.findByRole("menuitemcheckbox", { name: "Rule 7" });
    expect(isChecked(item("Pay ment failures"))).toBe(true);
  });

  it("calls a saved rule gone only once the whole list is read without it", async () => {
    const list = deferred();
    const server = createServer({
      options: PROJECTS,
      bindings: [alertRow(["id:99:Old rule"])],
      intercept: answerRules(async () => {
        await list.promise;
        return rulesAnswer(RULES);
      }),
    });
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await openFilter(user, "Rule");
    const menu = within(screen.getByRole("menu"));

    expect(menu.getByText("Loading rules")).toBeTruthy();
    expect(isChecked(item("Old rule"))).toBe(true);
    expect(menu.queryByText("Rule no longer in Sentry")).toBeNull();

    list.resolve();
    expect(await menu.findByText("Rule no longer in Sentry")).toBeTruthy();
    expect(isChecked(item(/^Old rule/))).toBe(true);
  });

  it.each<{
    readonly when: string;
    readonly rules: readonly AlertRule[];
    readonly summary: string;
  }>([
    {
      when: "one of three sends to Traycer",
      rules: ONE_OF_THREE,
      summary: "Any rule · 1 of 3",
    },
    { when: "all send", rules: RULES, summary: "Any rule" },
    {
      when: "the service says nothing about one",
      rules: [...ONE_OF_THREE.slice(0, 2), { key: "9", label: "Slow" }],
      summary: "Any rule",
    },
  ])("says $summary when $when", async ({ rules, summary }) => {
    const server = sentryServer(rules, [alertRow(null)]);
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await openFilter(user, "Rule");
    await screen.findByRole("menuitem", { name: "Refresh" });
    closeMenu();

    expect(
      screen.getByRole("button", { name: `Rule: ${summary}` }),
    ).toBeTruthy();
  });

  it("offers the way to add Traycer when no rule sends to it", async () => {
    const server = sentryServer(NONE_OF_THREE, [alertRow(null)]);
    const user = userEvent.setup();
    const open = vi
      .spyOn(botComputer().runtime.runnerHost, "openExternalLink")
      .mockResolvedValue(undefined);
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await screen.findByRole("button", {
      name: "Rule: No rule sends to Traycer",
    });

    await user.click(
      screen.getByRole("button", { name: "Add Traycer in Sentry" }),
    );

    expect(open).toHaveBeenCalledExactlyOnceWith(MANAGE_URL);
  });

  it("leaves out the choice of any rule while no rule sends to Traycer", async () => {
    const server = sentryServer(NONE_OF_THREE, [alertRow(null)]);
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await openFilter(user, "Rule");
    await screen.findByRole("menuitem", { name: "Refresh" });

    expect(screen.queryAllByRole("menuitemcheckbox")).toHaveLength(0);
  });

  it("reads the rules again when the person comes back from Sentry", async () => {
    let rules = NONE_OF_THREE;
    const server = createServer({
      options: PROJECTS,
      bindings: [alertRow(null)],
      intercept: answerRules(() => Promise.resolve(rulesAnswer(rules))),
    });
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await screen.findByRole("button", {
      name: "Rule: No rule sends to Traycer",
    });

    rules = ONE_OF_THREE;
    fireEvent.focus(window);

    expect(
      await screen.findByRole("button", { name: "Rule: Any rule · 1 of 3" }),
    ).toBeTruthy();
  });

  it("reads the rules again when the form opens again", async () => {
    let rules = NONE_OF_THREE;
    const server = createServer({
      options: PROJECTS,
      bindings: [alertRow(null)],
      intercept: answerRules(() => Promise.resolve(rulesAnswer(rules))),
    });
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await screen.findByRole("button", {
      name: "Rule: No rule sends to Traycer",
    });
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    rules = ONE_OF_THREE;
    await editAlert(user);

    expect(
      await screen.findByRole("button", { name: "Rule: Any rule · 1 of 3" }),
    ).toBeTruthy();
  });

  it("says no rule sends to Traycer where there is no rule at all", async () => {
    const server = sentryServer([], [alertRow(null)]);
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await screen.findByRole("button", {
      name: "Rule: No rule sends to Traycer",
    });
    await openFilter(user, "Rule");
    await screen.findByRole("menuitem", { name: "Refresh" });

    expect(screen.queryAllByRole("menuitemcheckbox")).toHaveLength(0);
  });

  it("reads the rules once more after a read that began before the person came back", async () => {
    const early = deferred();
    let reads = 0;
    const server = createServer({
      options: PROJECTS,
      bindings: [alertRow(null)],
      intercept: answerRules(async () => {
        reads += 1;
        if (reads > 1) return rulesAnswer(ONE_OF_THREE);
        await early.promise;
        return rulesAnswer(NONE_OF_THREE);
      }),
    });
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await waitFor(() => {
      expect(reads).toBe(1);
    });

    fireEvent.focus(window);
    fireEvent.focus(window);
    early.resolve();

    expect(
      await screen.findByRole("button", { name: "Rule: Any rule · 1 of 3" }),
    ).toBeTruthy();
    expect(reads).toBe(2);
  });

  it.each<{
    readonly when: string;
    readonly saved: readonly string[] | null;
    readonly held: number;
    readonly summary: string;
  }>([
    {
      when: "the first of several pages is read",
      saved: null,
      held: 0,
      summary: "Any rule · 1 of 3",
    },
    {
      when: "the trigger's own row reads a later page",
      saved: ["id:7:Payment failures"],
      held: 1,
      summary: "Payment failures",
    },
  ])(
    "reads every page once more after a return while $when",
    async ({ saved, held, summary }) => {
      const early = deferred();
      const pages: number[] = [];
      let rules = NONE_OF_THREE;
      async function readPage(page: number) {
        const last = page === rules.length - 1;
        const answer = rulesPage([rules[page]], last ? null : String(page + 1));
        pages.push(page);
        if (pages.length === held + 1) await early.promise;
        return answer;
      }
      const server = createServer({
        options: PROJECTS,
        bindings: [alertRow(saved)],
        intercept: (request) =>
          request.op === "options.list" && request.query.scopeKind === "alert"
            ? readPage(Number(request.query.cursor ?? "0"))
            : null,
      });
      const user = userEvent.setup();
      mount(server, { ...BASE, services: [SENTRY_FORM] });
      await editAlert(user);
      await waitFor(() => {
        expect(pages).toHaveLength(held + 1);
      });

      rules = ONE_OF_THREE;
      fireEvent.focus(window);
      early.resolve();

      await openFilter(user, "Rule");
      await screen.findByRole("menuitem", { name: "Refresh" });
      await waitFor(() => {
        expect(pages).toStrictEqual([0, 1, 2, 0, 1, 2]);
      });
      expect(
        await screen.findByRole("menuitem", {
          name: /^Slow checkout.*Not sent to Traycer/,
        }),
      ).toBeTruthy();
      closeMenu();
      expect(
        await screen.findByRole("button", { name: `Rule: ${summary}` }),
      ).toBeTruthy();
    },
  );

  it("reads no more once the form is closed", async () => {
    const early = deferred();
    let reads = 0;
    const server = createServer({
      options: PROJECTS,
      bindings: [alertRow(null)],
      intercept: answerRules(async () => {
        reads += 1;
        await early.promise;
        return rulesAnswer(RULES);
      }),
    });
    const user = userEvent.setup();
    const client = mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await waitFor(() => {
      expect(reads).toBe(1);
    });

    fireEvent.focus(window);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    early.resolve();
    await waitFor(() => {
      expect(client.isFetching()).toBe(0);
    });

    expect(reads).toBe(1);
  });

  it("keeps the rules in the open list while they are read again on return, also when that fails", async () => {
    const again = deferred();
    let held = false;
    const server = createServer({
      options: PROJECTS,
      bindings: [alertRow(null)],
      intercept: answerRules(async () => {
        if (!held) return rulesAnswer(ONE_OF_THREE);
        await again.promise;
        return { kind: "unavailable" };
      }),
    });
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await openFilter(user, "Rule");
    await screen.findByRole("menuitem", { name: "Refresh" });

    held = true;
    fireEvent.focus(window);
    expect(await screen.findByText("Loading rules")).toBeTruthy();
    expect(item("Payment failures")).toBeTruthy();

    again.resolve();
    expect(await screen.findByText("Couldn't load rules")).toBeTruthy();
    expect(item("Payment failures")).toBeTruthy();
  });

  it("keeps the list open when the person leaves the window, and still closes it on Escape", async () => {
    const user = userEvent.setup();
    mount(sentryServer(ONE_OF_THREE, [alertRow(null)]), {
      ...BASE,
      services: [SENTRY_FORM],
    });
    await editAlert(user);
    await openFilter(user, "Rule");
    await screen.findByRole("menuitem", { name: "Refresh" });

    fireEvent.blur(window);
    fireEvent.focus(window);

    expect(item("Payment failures")).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
  });

  it("offers only what is ticked once the service refuses the list", async () => {
    let refused = false;
    const server = createServer({
      options: PROJECTS,
      bindings: [alertRow(["id:3:Checkout error spike"])],
      intercept: answerRules(() =>
        Promise.resolve(refused ? { kind: "not_found" } : rulesAnswer(RULES)),
      ),
    });
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await openFilter(user, "Rule");
    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: "Payment failures" }),
    );
    await user.click(item("Payment failures"));

    refused = true;
    fireEvent.focus(window);

    expect(await screen.findByText("Couldn't load rules")).toBeTruthy();
    expect(isChecked(item("Checkout error spike"))).toBe(true);
    expect(screen.queryByText("Payment failures")).toBeNull();
  });

  it("keeps a ticked rule that takes the name of one unticked before", async () => {
    let rules = RULES;
    const server = createServer({
      options: PROJECTS,
      bindings: [alertRow(["Checkout error spike"])],
      intercept: answerRules(() => Promise.resolve(rulesAnswer(rules))),
    });
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await openFilter(user, "Rule");
    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: "Payment failures" }),
    );
    await user.click(item("Checkout error spike"));

    rules = [
      { key: "7", label: "Checkout error spike", sendsToTraycer: true },
      { key: "9", label: "Slow checkout", sendsToTraycer: true },
    ];
    fireEvent.focus(window);
    await waitFor(() => {
      expect(screen.queryByText("Payment failures")).toBeNull();
    });
    await user.click(item("Slow checkout"));
    closeMenu();
    await user.click(saveButton());

    expect(await sentTriggers(server, "bindings.update")).toStrictEqual([
      {
        kind: "alert.triggered",
        parameters: {
          rules: ["id:7:Payment failures", "id:9:Slow checkout"],
        },
      },
    ]);
  });

  it("marks a rule that isn't sent to Traycer and won't tick it", async () => {
    const server = sentryServer(ONE_OF_THREE, [alertRow(null)]);
    const user = userEvent.setup();
    const open = vi
      .spyOn(botComputer().runtime.runnerHost, "openExternalLink")
      .mockResolvedValue(undefined);
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await openFilter(user, "Rule");
    const unsent = await screen.findByRole("menuitem", {
      name: /^Slow checkout.*Not sent to Traycer/,
    });
    expect(
      screen.queryByRole("menuitemcheckbox", { name: /Slow checkout/ }),
    ).toBeNull();

    await user.click(unsent);

    expect(open).toHaveBeenCalledExactlyOnceWith(MANAGE_URL);
    expect(isChecked(item("Any rule"))).toBe(true);
    closeMenu();
    expect(saveButton().disabled).toBe(true);
  });

  it("keeps what is ticked while reading the rules again, also when that fails", async () => {
    const again = deferred();
    let held = false;
    const server = createServer({
      options: PROJECTS,
      bindings: [alertRow(["id:7:Payment failures"])],
      intercept: answerRules(async () => {
        if (!held) return rulesAnswer(ONE_OF_THREE);
        await again.promise;
        return { kind: "unavailable" };
      }),
    });
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await openFilter(user, "Rule");

    const refresh = await screen.findByRole("menuitem", { name: "Refresh" });
    held = true;
    await user.click(refresh);
    expect(await screen.findByText("Loading rules")).toBeTruthy();
    expect(isChecked(item("Payment failures"))).toBe(true);

    again.resolve();
    expect(await screen.findByText("Couldn't load rules")).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Try again" })).toBeTruthy();
    expect(isChecked(item("Payment failures"))).toBe(true);
  });

  it("still says how many rules send to Traycer after reading them again failed", async () => {
    let reads = 0;
    const server = createServer({
      options: PROJECTS,
      bindings: [alertRow(null)],
      intercept: answerRules(() => {
        reads += 1;
        return Promise.resolve(
          reads === 1 ? rulesAnswer(ONE_OF_THREE) : { kind: "unavailable" },
        );
      }),
    });
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await openFilter(user, "Rule");

    await user.click(await screen.findByRole("menuitem", { name: "Refresh" }));
    await screen.findByText("Couldn't load rules");
    closeMenu();

    expect(
      screen.getByRole("button", { name: "Rule: Any rule · 1 of 3" }),
    ).toBeTruthy();
  });
});

describe("the alerts of a trigger's project", () => {
  const INBOX = { key: "project:123", name: "Inbox" };
  const WEB = { key: "project:456", name: "Web" };

  /** What each tickable row of the open menu says. */
  function rows(): readonly (string | null)[] {
    return within(screen.getByRole("menu"))
      .getAllByRole("menuitemcheckbox")
      .map((row) => row.textContent);
  }

  async function openRules(user: UserEvent): Promise<void> {
    await openFilter(user, "Rule");
    await screen.findByRole("menuitem", { name: "Refresh" });
  }

  function onProject(scopeKey: string, rules: readonly string[] | null) {
    return sentryRow(scopeKey, [
      {
        kind: "alert.triggered",
        parameters: rules === null ? {} : { rules: [...rules] },
      },
    ]);
  }

  it("lists and counts the alerts that touch the chosen project", async () => {
    const names = ["Inbox errors", "Inbox spikes", "Org wide", "Web errors"];
    const server = sentryServer(
      [
        {
          key: "1",
          label: names[0],
          sendsToTraycer: true,
          projects: [INBOX],
        },
        {
          key: "2",
          label: names[1],
          sendsToTraycer: false,
          projects: [INBOX],
        },
        { key: "3", label: names[2], sendsToTraycer: false },
        { key: "4", label: names[3], sendsToTraycer: true, projects: [WEB] },
      ],
      [alertRow(null)],
    );
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);

    async function listedAs(summary: string): Promise<readonly string[]> {
      await openRules(user);
      const menu = within(screen.getByRole("menu"));
      const listed = names.filter((name) => menu.queryByText(name) !== null);
      closeMenu();
      expect(
        screen.getByRole("button", { name: `Rule: Any rule · ${summary}` }),
      ).toBeTruthy();
      return listed;
    }

    expect(await listedAs("1 of 3")).toEqual(names.slice(0, 3));
    await choosePlace(user, "sentry", "All projects");
    expect(await listedAs("2 of 4")).toEqual(names);
    await choosePlace(user, "sentry", "Web");
    expect(await listedAs("1 of 2")).toEqual(names.slice(2));
  });

  it("counts only the project's own alerts beside a ticked one of another project", async () => {
    const server = sentryServer(
      [
        {
          key: "1",
          label: "Inbox errors",
          sendsToTraycer: false,
          projects: [INBOX],
        },
        {
          key: "4",
          label: "Web errors",
          sendsToTraycer: true,
          projects: [WEB],
        },
      ],
      [onProject("project:123", ["id:4:Web errors"])],
    );
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await openRules(user);

    await user.click(item(/^Web errors/));

    expect(screen.queryByText("Any rule")).toBeNull();
    closeMenu();
    expect(
      screen.getByRole("button", { name: "Rule: No rule sends to Traycer" }),
    ).toBeTruthy();
  });

  it("keeps a ticked alert of another project listed, until it is taken off", async () => {
    const server = sentryServer(
      [
        { key: "1", label: "Inbox errors", projects: [INBOX] },
        { key: "4", label: "Web errors", projects: [WEB] },
      ],
      [onProject("project:123", ["id:1:Inbox errors", "id:4:Web errors"])],
    );
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await editAlert(user);
    await openRules(user);
    expect(isChecked(item("Web errors"))).toBe(true);
    expect(screen.queryByText("Rule no longer in Sentry")).toBeNull();

    await user.click(item("Web errors"));
    closeMenu();
    await user.click(saveButton());

    expect(await sentTriggers(server, "bindings.update")).toStrictEqual([
      {
        kind: "alert.triggered",
        parameters: { rules: ["id:1:Inbox errors"] },
      },
    ]);
  });

  it("names the projects only of listed alerts that share a name", async () => {
    const server = sentryServer(
      [
        { key: "1", label: "Errors", projects: [INBOX, WEB] },
        { key: "2", label: "Errors", projects: [WEB] },
        { key: "3", label: "Latency", projects: [INBOX] },
      ],
      [onProject("all", null)],
    );
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await openEdit(user, "All projects");
    await openRules(user);
    expect(rows()).toEqual([
      "Any rule",
      "ErrorsInbox, Web",
      "ErrorsWeb",
      "Latency",
    ]);
    closeMenu();

    await choosePlace(user, "sentry", "Inbox");
    await openRules(user);
    expect(rows()).toEqual(["Any rule", "Errors", "Latency"]);
    await user.click(item("Errors"));
    closeMenu();
    await user.click(saveButton());

    expect(await sentTriggers(server, "bindings.update")).toStrictEqual([
      { kind: "alert.triggered", parameters: { rules: ["id:1:Errors"] } },
    ]);
  });

  it("cleans the project names beside alerts that share a name, and calls an unnamed one by its number", async () => {
    const server = sentryServer(
      [
        {
          key: "1",
          label: "Errors",
          projects: [
            { key: "project:123", name: "In\u202ebox\napp" },
            { key: "project:456", name: "   " },
          ],
        },
        {
          key: "2",
          label: "Errors",
          projects: [{ key: "project:789", name: "\u202e \n" }],
        },
      ],
      [onProject("all", null)],
    );
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await openEdit(user, "All projects");
    await openRules(user);

    expect(rows()).toEqual([
      "Any rule",
      "ErrorsIn box app, Project 456",
      "ErrorsProject 789",
    ]);
  });

  it("takes an alert saved by name for the one of the trigger's project", async () => {
    const server = sentryServer(
      [
        { key: "1", label: "Checkout errors", projects: [INBOX] },
        { key: "2", label: "Checkout errors", projects: [WEB] },
      ],
      [onProject("project:456", ["Checkout errors"])],
    );
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await openEdit(user, "Web");
    await openRules(user);
    // The other project's alert of that name would be a second, ticked row.
    expect(rows()).toEqual(["Any rule", "Checkout errors"]);
    expect(isChecked(item("Checkout errors"))).toBe(true);
    closeMenu();
    await user.click(screen.getByRole("checkbox", { name: "Issue resolved" }));

    await user.click(saveButton());

    expect(await sentTriggers(server, "bindings.update")).toStrictEqual([
      { kind: "alert.triggered", parameters: { rules: ["Checkout errors"] } },
      { kind: "issue.resolved", parameters: {} },
    ]);
  });
});

describe("the levels of an issue event", () => {
  const LEVELS = ["Fatal", "Error", "Warning", "Info", "Debug"];

  function levelRow(levels: readonly string[]) {
    return sentryRow("project:123", [
      { kind: "issue.created", parameters: { levels: [...levels] } },
    ]);
  }

  it("stores the ticked ones in order, and nothing once all are ticked again", async () => {
    const server = sentryServer(RULES, []);
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await openService("Sentry");
    await openFilter(user, "Level");
    expect(LEVELS.every((level) => isChecked(item(level)))).toBe(true);

    await user.click(item("Error"));
    closeMenu();
    expect(
      screen.getByRole("button", {
        name: "Level: Fatal, Warning, Info, Debug",
      }),
    ).toBeTruthy();
    await openFilter(user, "Level");
    await user.click(item("Error"));
    closeMenu();
    expect(
      screen.getByRole("button", { name: "Level: All levels" }),
    ).toBeTruthy();
    await user.click(saveButton());

    expect(await sentTriggers(server, "bindings.create")).toStrictEqual([
      { kind: "issue.created", parameters: {} },
    ]);
  });

  it("keeps the last ticked level", async () => {
    const server = sentryServer(RULES, []);
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await openService("Sentry");
    await openFilter(user, "Level");

    for (const level of LEVELS) await user.click(item(level));
    expect(isChecked(item("Debug"))).toBe(true);
    closeMenu();
    await user.click(saveButton());

    expect(await sentTriggers(server, "bindings.create")).toStrictEqual([
      { kind: "issue.created", parameters: { levels: ["debug"] } },
    ]);
  });

  it("takes a level typed with a capital for the listed one, and any edit saves it so", async () => {
    const server = sentryServer(RULES, [levelRow(["Error", "FATAL", "error"])]);
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await openEdit(user, "Inbox");
    await openFilter(user, "Level");
    expect(
      screen.getAllByRole("menuitemcheckbox").map((row) => isChecked(row)),
    ).toEqual([true, true, false, false, false]);
    closeMenu();
    await user.click(screen.getByRole("checkbox", { name: "Issue resolved" }));

    await user.click(saveButton());

    expect(await sentTriggers(server, "bindings.update")).toStrictEqual([
      { kind: "issue.created", parameters: { levels: ["error", "fatal"] } },
      { kind: "issue.resolved", parameters: {} },
    ]);
  });

  it("keeps a stored level the app doesn't know through an edit", async () => {
    const server = sentryServer(RULES, [levelRow(["error", "critical"])]);
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM] });
    await openEdit(user, "Inbox");
    await openFilter(user, "Level");

    await user.click(item("Warning"));
    closeMenu();
    await user.click(saveButton());

    expect(await sentTriggers(server, "bindings.update")).toStrictEqual([
      {
        kind: "issue.created",
        parameters: { levels: ["error", "warning", "critical"] },
      },
    ]);
  });
});
