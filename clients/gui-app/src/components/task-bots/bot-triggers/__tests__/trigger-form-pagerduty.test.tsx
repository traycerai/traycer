/**
 * PagerDuty's trigger form: several services, and one urgency and priority
 * filter for all of a trigger's events. Over a fake connector client
 * (`bot-triggers-test-support.tsx`).
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BASE,
  cancelForm,
  controlDisabled,
  deferred,
  endTriggersTest,
  isChecked,
  mount,
  only,
  openEdit,
  placeControl,
  saveButton,
  showServices,
  startTriggersTest,
  type Server,
} from "./bot-triggers-test-support";
import {
  PAGERDUTY,
  PRIORITIES,
  openServices,
  pagerDutyRow,
  pagerDutyServer,
  readPagerDutyServer,
  sentWrite,
  tick,
  type CountsQuery,
} from "./pagerduty-trigger-test-support";

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => null,
}));

beforeEach(startTriggersTest);
afterEach(endTriggersTest);

const EVENED = "Urgency and priority now apply to every event";
const HIGH = { urgencies: ["high"] };

function mountPagerDuty(server: Server): void {
  mount(server, { ...BASE, services: [PAGERDUTY] });
}

function serviceNames(): string | null {
  return placeControl("pagerduty").textContent;
}

function service(name: string): HTMLElement {
  return screen.getByRole("option", { name });
}

function checkbox(name: string): HTMLElement {
  return screen.getByRole("checkbox", { name });
}

describe("adding a trigger", () => {
  it("leaves a disconnected PagerDuty out of Add by hand", async () => {
    mount(pagerDutyServer({}), {
      ...BASE,
      services: [
        ...BASE.services,
        { ...PAGERDUTY, connected: false, installKey: null, accountName: null },
      ],
    });
    const list = within(await showServices());
    expect(list.queryByText("PagerDuty")).toBeNull();
  });

  it("asks which service and adds one incident trigger for the chosen service", async () => {
    const server = pagerDutyServer({});
    mountPagerDuty(server);
    const user = userEvent.setup();
    const list = within(await showServices());

    await user.click(list.getByRole("button", { name: /^PagerDuty/ }));

    expect(await screen.findByText("Which service?")).toBeDefined();
    expect(screen.getByRole("button", { name: "Back" })).toBeDefined();
    const options = screen.getAllByRole("option");
    expect(document.activeElement).toBe(screen.getByRole("listbox"));
    expect(
      screen.queryByRole("combobox", { name: "Search services" }),
    ).toBeNull();
    expect(options.map((option) => option.textContent)).toEqual([
      "checkout-api",
      "payments",
      "search",
      "All services",
    ]);
    expect(
      options.every((option) => option.getAttribute("aria-checked") !== "true"),
    ).toBe(true);

    await user.click(screen.getByRole("option", { name: "checkout-api" }));

    expect(await sentWrite(server, "bindings.create")).toStrictEqual({
      scopeKey: "all",
      triggers: [
        { kind: "incident.triggered", parameters: { serviceIds: ["PCHECK"] } },
      ],
    });
    expect(screen.queryByText("All services · Incident triggered")).toBeNull();
    expect(screen.getByText("High and low urgency")).toBeDefined();
    expect(screen.queryByRole("list", { name: "Services" })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add by hand" }),
    );
    expect(only(server, "bindings.create")).toHaveLength(1);
  });

  it("adds all services in one press, and disables every option while saving", async () => {
    const gate = deferred();
    const server = pagerDutyServer({ bindingCreateGate: gate.promise });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await user.click(
      within(await showServices()).getByRole("button", { name: /^PagerDuty/ }),
    );
    const all = await screen.findByRole("option", { name: "All services" });

    await user.dblClick(all);

    expect(await sentWrite(server, "bindings.create")).toStrictEqual({
      scopeKey: "all",
      triggers: [{ kind: "incident.triggered", parameters: {} }],
    });
    expect(
      screen
        .getAllByRole("option")
        .every((option) => option.getAttribute("aria-disabled") === "true"),
    ).toBe(true);
    gate.resolve();
    await screen.findByText("All services · Incident triggered");
    expect(only(server, "bindings.create")).toHaveLength(1);
  });

  it("recognizes the service by the sent id when the add answer is lost", async () => {
    const server = pagerDutyServer({ bindingCreateAnswerLost: true });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await user.click(
      within(await showServices()).getByRole("button", { name: /^PagerDuty/ }),
    );

    await user.click(screen.getByRole("option", { name: "checkout-api" }));

    expect(await sentWrite(server, "bindings.create")).toStrictEqual({
      scopeKey: "all",
      triggers: [
        { kind: "incident.triggered", parameters: { serviceIds: ["PCHECK"] } },
      ],
    });
    expect(await screen.findByRole("button", { name: /^Edit / })).toBeDefined();
    expect(screen.queryByText("Couldn't save")).toBeNull();
    expect(only(server, "bindings.create")).toHaveLength(1);
  });

  it("returns to Services from Back without adding anything", async () => {
    const server = pagerDutyServer({});
    const user = userEvent.setup();
    mountPagerDuty(server);
    await user.click(
      within(await showServices()).getByRole("button", { name: /^PagerDuty/ }),
    );

    await user.click(screen.getByRole("button", { name: "Back" }));

    expect(screen.getByRole("list", { name: "Services" })).toBeDefined();
    expect(only(server, "bindings.create")).toHaveLength(0);
  });

  it("adds the only fully read service directly without opening a picker", async () => {
    const server = pagerDutyServer({
      options: [{ key: "service:PCHECK", label: "checkout-api" }],
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await user.click(
      within(await showServices()).getByRole("button", { name: /^PagerDuty/ }),
    );

    expect(await sentWrite(server, "bindings.create")).toStrictEqual({
      scopeKey: "all",
      triggers: [
        { kind: "incident.triggered", parameters: { serviceIds: ["PCHECK"] } },
      ],
    });
    expect(screen.queryByText("Which service?")).toBeNull();
  });

  it("keeps the picker when the only service is on a later page", async () => {
    const server = pagerDutyServer({
      options: [{ key: "service:PCHECK", label: "checkout-api" }],
      optionsCursor: "next",
      laterOptions: [{ key: "service:PPAY", label: "payments" }],
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await user.click(
      within(await showServices()).getByRole("button", { name: /^PagerDuty/ }),
    );

    expect(await screen.findByText("Which service?")).toBeDefined();
    await screen.findByRole("option", { name: "payments" });
    expect(only(server, "bindings.create")).toHaveLength(0);
  });

  it("ignores a cached single service and lets a bot watching All add one service", async () => {
    const server = pagerDutyServer({
      options: [{ key: "service:PCHECK", label: "checkout-api" }],
      bindings: [
        pagerDutyRow("p1", "all", [
          { kind: "incident.triggered", parameters: {} },
        ]),
      ],
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await openEdit(user, "All services");
    await openServices(user);
    await user.keyboard("{Escape}");
    await cancelForm(user);
    const read = deferred();
    server.state.options = [
      { key: "service:PCHECK", label: "checkout-api" },
      { key: "service:PPAY", label: "payments" },
    ];
    server.state.optionsHold = read.promise;
    await user.click(
      within(await showServices()).getByRole("button", { name: /^PagerDuty/ }),
    );

    expect(await screen.findByText("Loading services")).toBeDefined();
    expect(only(server, "bindings.create")).toHaveLength(0);
    read.resolve();
    expect(
      await screen.findByRole("option", { name: "payments" }),
    ).toBeDefined();
    expect(only(server, "bindings.create")).toHaveLength(0);

    await user.click(screen.getByRole("option", { name: "payments" }));
    expect(await sentWrite(server, "bindings.create")).toStrictEqual({
      scopeKey: "all",
      triggers: [
        { kind: "incident.triggered", parameters: { serviceIds: ["PPAY"] } },
      ],
    });
  });

  it("keeps All services last and reachable when a search has no matches", async () => {
    const options = Array.from({ length: 10 }, (_, index) => ({
      key: `service:S${index}`,
      label: `service ${index}`,
    }));
    const server = pagerDutyServer({ options });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await user.click(
      within(await showServices()).getByRole("button", { name: /^PagerDuty/ }),
    );
    const search = await screen.findByRole("combobox", {
      name: "Search services",
    });
    await user.type(search, "service 1");
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual(["service 1", "All services"]);
    expect(only(server, "bindings.create")).toHaveLength(0);
    await user.clear(search);
    await user.type(search, "not here");

    expect(screen.getByText("No services match “not here”")).toBeDefined();
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option", { name: "All services" })).toBeDefined();
    expect(screen.getByRole("option").textContent).toBe("All services");
    await user.keyboard("{Enter}");
    expect(only(server, "bindings.create")).toHaveLength(0);
    await user.keyboard("{ArrowDown}{Enter}");

    expect(await sentWrite(server, "bindings.create")).toStrictEqual({
      scopeKey: "all",
      triggers: [{ kind: "incident.triggered", parameters: {} }],
    });
  });

  it("does not select All when a held page adds the search match", async () => {
    const page = deferred();
    const unrelated = Array.from({ length: 10 }, (_, index) => ({
      key: `service:S${index}`,
      label: `unrelated ${index}`,
    }));
    const server = pagerDutyServer({
      options: unrelated,
      optionsCursor: "next",
      laterOptions: [{ key: "service:PCHECK", label: "checkout" }],
      optionsHolds: [page.promise],
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await user.click(
      within(await showServices()).getByRole("button", { name: /^PagerDuty/ }),
    );
    const search = await screen.findByRole("combobox", {
      name: "Search services",
    });
    await screen.findByRole("option", { name: "unrelated 9" });
    await user.type(search, "checkout");
    await user.keyboard("{Enter}");
    expect(only(server, "bindings.create")).toHaveLength(0);

    page.resolve();
    const checkout = await screen.findByRole("option", { name: "checkout" });
    await user.keyboard("{Enter}");
    expect(only(server, "bindings.create")).toHaveLength(0);
    await user.click(checkout);

    expect(await sentWrite(server, "bindings.create")).toStrictEqual({
      scopeKey: "all",
      triggers: [
        { kind: "incident.triggered", parameters: { serviceIds: ["PCHECK"] } },
      ],
    });
  });

  it("returns to Services when Back is pressed during the services read", async () => {
    const gate = deferred();
    const server = pagerDutyServer({ optionsHold: gate.promise });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await user.click(
      within(await showServices()).getByRole("button", { name: /^PagerDuty/ }),
    );
    expect(await screen.findByText("Loading services")).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Back" }));
    gate.resolve();

    expect(await screen.findByRole("list", { name: "Services" })).toBeDefined();
    expect(only(server, "bindings.create")).toHaveLength(0);
  });

  it("keeps All services available after a failed services read and retries", async () => {
    const server = pagerDutyServer({
      optionsFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await user.click(
      within(await showServices()).getByRole("button", { name: /^PagerDuty/ }),
    );

    expect(await screen.findByText("Couldn't load services")).toBeDefined();
    const all = screen.getByRole("option", { name: "All services" });
    expect(all.getAttribute("aria-disabled")).not.toBe("true");
    server.state.options = [{ key: "service:PCHECK", label: "checkout-api" }];
    server.state.optionsFailure = null;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("option", { name: "checkout-api" });
    await user.click(screen.getByRole("option", { name: "All services" }));

    expect(await sentWrite(server, "bindings.create")).toStrictEqual({
      scopeKey: "all",
      triggers: [{ kind: "incident.triggered", parameters: {} }],
    });
  });

  it("opens the form when the server refuses, with what it would have added", async () => {
    const server = pagerDutyServer({ writeFailure: { kind: "unavailable" } });
    mountPagerDuty(server);

    fireEvent.click(
      within(await showServices()).getByRole("button", {
        name: /^PagerDuty/,
      }),
    );

    expect(await screen.findByText("Which service?")).toBeDefined();
    fireEvent.click(screen.getByRole("option", { name: "checkout-api" }));

    expect(await screen.findByText("Couldn't save")).toBeDefined();
    expect(isChecked(checkbox("Incident triggered"))).toBe(true);
    await waitFor(() => expect(serviceNames()).toBe("checkout-api"));
  });

  it("opens the form without a write when the bot has that trigger already", async () => {
    const server = pagerDutyServer({
      bindings: [
        pagerDutyRow("p1", "all", [
          { kind: "incident.triggered", parameters: {} },
        ]),
      ],
    });
    mountPagerDuty(server);

    fireEvent.click(
      within(await showServices()).getByRole("button", {
        name: /^PagerDuty/,
      }),
    );

    expect(await screen.findByText("Which service?")).toBeDefined();
    fireEvent.click(screen.getByRole("option", { name: "All services" }));

    expect(await screen.findByRole("group", { name: /^New / })).toBeDefined();
    expect(screen.queryByText("Couldn't save")).toBeNull();
    expect(only(server, "bindings.create")).toHaveLength(0);
  });
});

describe("the way out of the form", () => {
  it("is back to the list, with no Remove beside it, and saves nothing", async () => {
    const server = pagerDutyServer({
      bindings: [
        pagerDutyRow("p1", "all", [
          { kind: "incident.triggered", parameters: {} },
        ]),
      ],
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    const form = within(await openEdit(user, "All services"));
    expect(form.queryByRole("button", { name: /^Remove/ })).toBeNull();
    await tick(user, "Incident resolved");

    await user.click(form.getByRole("button", { name: "Event triggers" }));

    expect(screen.queryByRole("group", { name: /^Edit / })).toBeNull();
    expect(screen.getByText("All services · Incident triggered")).toBeDefined();
    expect(only(server, "bindings.update")).toHaveLength(0);
  });
});

describe("the services", () => {
  it("stores the chosen ones by ID on every ticked event", async () => {
    const server = pagerDutyServer({
      bindings: [
        pagerDutyRow("p1", "service:PCHECK", [
          { kind: "incident.triggered", parameters: HIGH },
          { kind: "incident.resolved", parameters: HIGH },
        ]),
      ],
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await openEdit(user, "checkout-api");
    await openServices(user);

    await user.click(screen.getByRole("option", { name: "payments" }));

    expect(serviceNames()).toBe("checkout-api, payments");
    await user.keyboard("{Escape}");
    await user.click(saveButton());
    const parameters = { ...HIGH, serviceIds: ["PCHECK", "PPAY"] };
    expect(await sentWrite(server, "bindings.update")).toStrictEqual({
      scopeKey: "all",
      triggers: [
        { kind: "incident.triggered", parameters },
        { kind: "incident.resolved", parameters },
      ],
    });
  });

  it("says so at 64, and takes no more", async () => {
    const many = Array.from({ length: 66 }, (_, index) => ({
      key: `service:S${index}`,
      label: `service ${index}`,
    }));
    const server = pagerDutyServer({
      options: many,
      bindings: [
        pagerDutyRow("p1", "all", [
          {
            kind: "incident.triggered",
            parameters: {
              serviceIds: many.slice(0, 63).map(({ key }) => key.slice(8)),
            },
          },
        ]),
      ],
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await user.click(await screen.findByRole("button", { name: /^Edit / }));
    await openServices(user);
    expect(screen.queryByText("64 services at most")).toBeNull();

    fireEvent.click(screen.getByRole("option", { name: "service 63" }));

    expect(screen.getByText("64 services at most")).toBeDefined();
    const next = screen.getByRole("option", { name: "service 64" });
    expect(next.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(next);
    await user.keyboard("{Escape}");
    await user.click(saveButton());
    const [trigger] = (await sentWrite(server, "bindings.update")).triggers;
    expect(trigger.parameters.serviceIds).toHaveLength(64);
  });

  it("holds Save while two events together have more than 64", async () => {
    const many = Array.from({ length: 66 }, (_, index) => ({
      key: `service:S${index}`,
      label: `service ${index}`,
    }));
    const ids = many.map(({ key }) => key.slice(8));
    const server = pagerDutyServer({
      options: many,
      bindings: [
        pagerDutyRow("p1", "all", [
          {
            kind: "incident.triggered",
            parameters: { serviceIds: ids.slice(0, 64) },
          },
          {
            kind: "incident.resolved",
            parameters: { serviceIds: ids.slice(1, 65) },
          },
        ]),
      ],
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await user.click(await screen.findByRole("button", { name: /^Edit / }));
    expect(screen.getByText("64 services at most")).toBeDefined();
    expect(saveButton()).toHaveProperty("disabled", true);
    await openServices(user);

    fireEvent.click(screen.getByRole("option", { name: "service 0" }));
    await user.keyboard("{Escape}");

    expect(screen.queryByText("64 services at most")).toBeNull();
    await user.click(saveButton());
    const { triggers } = await sentWrite(server, "bindings.update");
    expect(triggers.map(({ parameters }) => parameters.serviceIds)).toEqual([
      ids.slice(1, 65),
      ids.slice(1, 65),
    ]);
  });

  it("are counted without the row for all of them", async () => {
    const server = pagerDutyServer({
      bindings: [
        pagerDutyRow("p1", "all", [
          { kind: "incident.triggered", parameters: {} },
        ]),
      ],
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await openEdit(user, "All services");

    await openServices(user);

    expect(screen.getByPlaceholderText("Search 3 services")).toBeDefined();
    expect(screen.getAllByRole("option")).toHaveLength(4);
  });

  it("says so when the account has none", async () => {
    const server = pagerDutyServer({
      options: [{ key: "all", label: "All services" }],
      bindings: [
        pagerDutyRow("p1", "all", [
          { kind: "incident.triggered", parameters: {} },
        ]),
      ],
    });
    mountPagerDuty(server);
    await openEdit(userEvent.setup(), "All services");

    expect(await screen.findByText(/^No services available/)).toBeDefined();
  });

  it("names one PagerDuty no longer has, and lets a person untick it", async () => {
    const server = pagerDutyServer({
      bindings: [
        pagerDutyRow("p1", "all", [
          {
            kind: "incident.triggered",
            parameters: { serviceIds: ["PPAY", "PGONE"] },
          },
        ]),
      ],
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await openEdit(user, "2 services");
    expect(
      screen.getByText("A chosen service is no longer in PagerDuty"),
    ).toBeDefined();
    await openServices(user);

    await user.click(screen.getByRole("option", { name: "1 service" }));

    expect(serviceNames()).toBe("payments");
    expect(screen.queryByText(/no longer in PagerDuty/)).toBeNull();
  });

  it.each([
    {
      held: "its place",
      row: pagerDutyRow("p1", "service:PPAY", [
        { kind: "incident.triggered", parameters: {} },
      ]),
    },
    {
      held: "a list",
      row: pagerDutyRow("p1", "all", [
        { kind: "incident.triggered", parameters: { serviceIds: ["PPAY"] } },
      ]),
    },
  ])(
    "ask for a pick once the last one, held as $held, is unticked",
    async ({ row }) => {
      const server = pagerDutyServer({ bindings: [row] });
      const user = userEvent.setup();
      mountPagerDuty(server);
      await openEdit(user, "payments");
      await openServices(user);

      await user.click(service("payments"));

      expect(serviceNames()).toBe("Choose services");
      expect(isChecked(service("All services"))).toBe(false);
      await user.keyboard("{Escape}");
      expect(controlDisabled(saveButton())).toBe(true);

      // An event ticked meanwhile doesn't open the trigger up either.
      await tick(user, "Incident resolved");
      expect(serviceNames()).toBe("Choose services");
      expect(controlDisabled(saveButton())).toBe(true);

      await openServices(user);
      await user.click(service("All services"));
      await user.keyboard("{Escape}");
      expect(serviceNames()).toBe("All services");
      await user.click(saveButton());
      expect(await sentWrite(server, "bindings.update")).toStrictEqual({
        scopeKey: "all",
        triggers: [
          { kind: "incident.triggered", parameters: {} },
          { kind: "incident.resolved", parameters: {} },
        ],
      });
    },
  );

  it("take back the last one, which leaves the trigger as it was", async () => {
    const server = pagerDutyServer({
      bindings: [
        pagerDutyRow("p1", "all", [
          {
            kind: "incident.triggered",
            parameters: { serviceIds: ["PPAY"] },
          },
        ]),
      ],
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await openEdit(user, "payments");
    await openServices(user);

    await user.click(service("payments"));
    await user.click(service("payments"));

    expect(serviceNames()).toBe("payments");
    await user.keyboard("{Escape}");
    expect(controlDisabled(saveButton())).toBe(true);
    await tick(user, "Low");
    expect(controlDisabled(saveButton())).toBe(false);
  });

  it("hold a new trigger too while none is ticked", async () => {
    const server = pagerDutyServer({ writeFailure: { kind: "unavailable" } });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await user.click(
      within(await showServices()).getByRole("button", {
        name: /^PagerDuty/,
      }),
    );
    await user.click(screen.getByRole("option", { name: "All services" }));
    await screen.findByText("Couldn't save");
    await openServices(user);
    await user.click(service("payments"));
    expect(serviceNames()).toBe("payments");

    await user.click(service("payments"));
    await user.keyboard("{Escape}");

    expect(serviceNames()).toBe("Choose services");
    expect(controlDisabled(saveButton())).toBe(true);
  });

  it("are all of them where an empty list is stored", async () => {
    const server = pagerDutyServer({
      bindings: [
        pagerDutyRow("p1", "all", [
          { kind: "incident.triggered", parameters: { serviceIds: [] } },
        ]),
      ],
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await openEdit(user, "All services");

    expect(serviceNames()).toBe("All services");
    expect(controlDisabled(saveButton())).toBe(true);
    await tick(user, "Incident resolved");
    await user.click(saveButton());

    expect((await sentWrite(server, "bindings.update")).triggers).toStrictEqual(
      [
        { kind: "incident.triggered", parameters: {} },
        { kind: "incident.resolved", parameters: {} },
      ],
    );
  });

  it("holds Save while they can't be read, and offers another try", async () => {
    const server = pagerDutyServer({
      optionsFailure: { kind: "unavailable" },
      bindings: [
        pagerDutyRow("p1", "all", [
          { kind: "incident.triggered", parameters: {} },
        ]),
      ],
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await openEdit(user, "All services");
    await tick(user, "Incident resolved");
    expect(
      await screen.findByText("Couldn't load services from PagerDuty"),
    ).toBeDefined();
    expect(controlDisabled(saveButton())).toBe(true);

    server.state.optionsFailure = null;
    await user.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(controlDisabled(saveButton())).toBe(false));
  });
});

describe("the shared filters", () => {
  it("writes one urgency list to every event, and keeps the last tick", async () => {
    const server = pagerDutyServer({
      bindings: [
        pagerDutyRow("p1", "all", [
          { kind: "incident.triggered", parameters: {} },
        ]),
      ],
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await openEdit(user, "All services");
    const urgency = within(screen.getByRole("group", { name: "Urgency" }));
    expect(urgency.getAllByRole("checkbox")).toHaveLength(2);

    await tick(user, "Low");
    await tick(user, "High");
    await tick(user, "Incident resolved");

    expect(isChecked(checkbox("High"))).toBe(true);
    await user.click(saveButton());
    expect((await sentWrite(server, "bindings.update")).triggers).toStrictEqual(
      [
        { kind: "incident.triggered", parameters: HIGH },
        { kind: "incident.resolved", parameters: HIGH },
      ],
    );
  });

  it("shows what an old trigger with different filters becomes, and saves it", async () => {
    const server = pagerDutyServer({
      bindings: [
        pagerDutyRow("p1", "all", [
          { kind: "incident.triggered", parameters: HIGH },
          { kind: "incident.resolved", parameters: { urgencies: ["low"] } },
        ]),
      ],
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    expect(
      await screen.findByText("Incident triggered: High urgency"),
    ).toBeDefined();
    expect(screen.getByText("Incident resolved: Low urgency")).toBeDefined();
    await openEdit(user, "All services");

    expect(screen.getByText(EVENED)).toBeDefined();
    expect(isChecked(checkbox("High"))).toBe(true);
    expect(isChecked(checkbox("Low"))).toBe(true);
    await user.click(saveButton());

    expect((await sentWrite(server, "bindings.update")).triggers).toStrictEqual(
      [
        { kind: "incident.triggered", parameters: {} },
        { kind: "incident.resolved", parameters: {} },
      ],
    );
  });

  it.each([
    {
      differ: "services",
      urgencies: {},
      line: "Services now apply to every event",
    },
    {
      differ: "services and urgency",
      urgencies: HIGH,
      line: "Services, urgency and priority now apply to every event",
    },
  ])(
    "combines and names what differed: $differ",
    async ({ urgencies, line }) => {
      const server = pagerDutyServer({
        bindings: [
          pagerDutyRow("p1", "all", [
            {
              kind: "incident.triggered",
              parameters: { serviceIds: ["PCHECK"], ...urgencies },
            },
            {
              kind: "incident.resolved",
              parameters: { serviceIds: ["PPAY"] },
            },
          ]),
        ],
      });
      const user = userEvent.setup();
      mountPagerDuty(server);
      await openEdit(user, "checkout-api, payments");

      expect(screen.getByText(line)).toBeDefined();
      expect(serviceNames()).toBe("checkout-api, payments");
      expect(only(server, "bindings.update")).toHaveLength(0);
      await user.click(saveButton());

      const parameters = { serviceIds: ["PCHECK", "PPAY"] };
      expect(
        (await sentWrite(server, "bindings.update")).triggers,
      ).toStrictEqual([
        { kind: "incident.triggered", parameters },
        { kind: "incident.resolved", parameters },
      ]);
    },
  );

  it("leaves an old trigger as it was on Cancel", async () => {
    const server = pagerDutyServer({
      bindings: [
        pagerDutyRow("p1", "all", [
          { kind: "incident.triggered", parameters: HIGH },
          { kind: "incident.resolved", parameters: {} },
        ]),
      ],
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await openEdit(user, "All services");

    await cancelForm(user);

    expect(screen.getByText("Incident triggered: High urgency")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(only(server, "bindings.update")).toHaveLength(0);
  });

  it("hides priority until one is stored, and then only offers to clear it", async () => {
    const server = pagerDutyServer({
      bindings: [
        pagerDutyRow("p1", "all", [
          {
            kind: "incident.triggered",
            parameters: { priorityIds: ["PRIO1", "none"] },
          },
        ]),
      ],
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await openEdit(user, "All services");
    const group = screen.getByRole("group", { name: "Priority" });
    expect(within(group).getByText("A priority filter is on")).toBeDefined();

    await user.click(within(group).getByRole("button", { name: "Clear" }));

    expect(screen.queryByRole("group", { name: "Priority" })).toBeNull();
    await user.click(saveButton());
    expect((await sentWrite(server, "bindings.update")).triggers).toStrictEqual(
      [{ kind: "incident.triggered", parameters: {} }],
    );
  });
});

describe("the priorities, once PagerDuty names them", () => {
  it("are ticked by name, and the row says which are kept", async () => {
    const server = readPagerDutyServer(
      {
        bindings: [
          pagerDutyRow("p1", "all", [
            { kind: "incident.triggered", parameters: HIGH },
          ]),
        ],
      },
      { priorities: PRIORITIES, week: null },
    );
    const user = userEvent.setup();
    mountPagerDuty(server);
    await openEdit(user, "All services");
    await screen.findByRole("group", { name: "Priority" });

    await tick(user, "P2");
    await tick(user, "P3");
    await user.click(saveButton());

    const parameters = { ...HIGH, priorityIds: ["PRIO1", "none"] };
    expect((await sentWrite(server, "bindings.update")).triggers).toStrictEqual(
      [{ kind: "incident.triggered", parameters }],
    );
    expect(
      await screen.findByText("High urgency · P1 and no priority"),
    ).toBeDefined();
  });

  it("keep a stored one that PagerDuty no longer has", async () => {
    const server = readPagerDutyServer(
      {
        bindings: [
          pagerDutyRow("p1", "all", [
            {
              kind: "incident.triggered",
              parameters: { priorityIds: ["PRIO1", "PGONE"] },
            },
          ]),
        ],
      },
      { priorities: PRIORITIES, week: null },
    );
    const user = userEvent.setup();
    mountPagerDuty(server);
    expect(
      await screen.findByText("High and low urgency · Priority filter"),
    ).toBeDefined();
    await openEdit(user, "All services");
    expect(isChecked(checkbox("Priority PGONE"))).toBe(true);

    await tick(user, "P2");
    await user.click(saveButton());

    const [trigger] = (await sentWrite(server, "bindings.update")).triggers;
    expect(trigger.parameters.priorityIds).toStrictEqual([
      "PRIO1",
      "PRIO2",
      "PGONE",
    ]);
  });
});

describe("last week's incidents", () => {
  const STORED = {
    bindings: [
      pagerDutyRow("p1", "all", [
        {
          kind: "incident.triggered",
          parameters: { serviceIds: ["PPAY"], priorityIds: ["PRIO1"] },
        },
      ]),
    ],
  };

  it("are counted under the trigger's filters", async () => {
    const asked: CountsQuery[] = [];
    const server = readPagerDutyServer(STORED, {
      priorities: PRIORITIES,
      week: (query) => {
        asked.push(query);
        return { week: null, byLevel: { high: 4, low: 27 }, open: null };
      },
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await openEdit(user, "payments");
    expect(
      await screen.findByText("Last 7 days: 31 incidents, 4 high"),
    ).toBeDefined();

    await tick(user, "Low");

    expect(screen.getByText("Last 7 days: 4 incidents")).toBeDefined();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      scopeKeys: ["all"],
      want: "levels",
      serviceIds: ["PPAY"],
      priorityIds: ["PRIO1"],
    });
  });

  it("are gone as soon as the filters change, until the new number is read", async () => {
    const server = readPagerDutyServer(STORED, {
      priorities: PRIORITIES,
      week: ({ priorityIds }) => ({
        week: null,
        byLevel: { high: priorityIds?.length ?? 0, low: 0 },
        open: null,
      }),
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await openEdit(user, "payments");
    await screen.findByText("Last 7 days: 1 incident, 1 high");

    await tick(user, "P2");

    expect(screen.queryByText(/^Last 7 days/)).toBeNull();
    expect(
      await screen.findByText("Last 7 days: 2 incidents, 2 high"),
    ).toBeDefined();
  });

  it.each([
    [
      "or more where that is all that was found",
      { week: null, byLevel: { high: 3, low: 9 }, open: null },
      ["byLevel" as const],
      "Last 7 days: 12 or more incidents, 3 or more high",
    ],
    [
      "none as none",
      { week: null, byLevel: { high: 0, low: 0 }, open: null },
      undefined,
      "Last 7 days: 0 incidents",
    ],
  ])("say %s", async (_case, counts, orMore, text) => {
    const server = readPagerDutyServer(STORED, {
      priorities: PRIORITIES,
      week: () => ({ ...counts, orMore }),
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await openEdit(user, "payments");

    expect(await screen.findByText(text)).toBeDefined();
  });

  it.each([
    ["PagerDuty didn't say", null, undefined],
    ["one half is unknown", { high: 4, low: null }, undefined],
    [
      "none was found in part of them",
      { high: 0, low: 0 },
      ["byLevel" as const],
    ],
  ])("are not shown when %s", async (_case, byLevel, orMore) => {
    const server = readPagerDutyServer(STORED, {
      priorities: PRIORITIES,
      week: () => ({ week: null, byLevel, open: null, orMore }),
    });
    const user = userEvent.setup();
    mountPagerDuty(server);
    await openEdit(user, "payments");

    await waitFor(() => {
      expect(only(server, "counts.list")).toHaveLength(1);
    });
    await screen.findByRole("group", { name: "Priority" });
    expect(screen.queryByText(/Last 7 days/)).toBeNull();
  });
});

describe("two triggers a bot made with different filters", () => {
  it("are two rows, each with its own services and urgency", async () => {
    const server = pagerDutyServer({
      bindings: [
        pagerDutyRow("p1", "all", [
          {
            kind: "incident.triggered",
            parameters: { ...HIGH, serviceIds: ["PCHECK"] },
          },
        ]),
        pagerDutyRow("p2", "all", [
          {
            kind: "incident.triggered",
            parameters: { serviceIds: ["PSEARCH"] },
          },
        ]),
      ],
    });
    mountPagerDuty(server);

    const last =
      "Edit PagerDuty, search · Incident triggered, High and low urgency";
    await screen.findByRole("button", { name: last });
    expect(
      screen
        .getAllByRole("button", { name: /^Edit / })
        .map((button) => button.getAttribute("aria-label")),
    ).toStrictEqual([
      "Edit PagerDuty, checkout-api · Incident triggered, High urgency",
      last,
    ]);
    expect(screen.getByText("High urgency")).toBeDefined();
    expect(screen.getByText("High and low urgency")).toBeDefined();
  });
});
