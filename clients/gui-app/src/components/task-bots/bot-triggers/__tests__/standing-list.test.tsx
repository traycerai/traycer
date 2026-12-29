/**
 * The "Without asking" list: what a bot may do without asking, Ask again and
 * Undo, alone and at the end of the Triggers section.
 */
import {
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import { userEvent } from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConnectorStandingRow } from "@traycer/protocol/environment/connector-bot-settings";
import {
  BASE,
  BOT,
  cancelForm,
  createServer,
  endTriggersTest,
  FakeClient,
  MAIN_ONLY,
  openEdit,
  renderTriggers,
  startTriggersTest,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { StandingList } from "@/components/task-bots/bot-triggers/standing-list";
import {
  press,
  RESOLVE,
  retryReadsAtOnce,
  rowFor,
  SET_UP,
  settle,
  StandingClient,
  StandingServer,
  standingWrapper,
} from "@/hooks/bot-triggers/__tests__/standing-test-support";
import { useBotStanding } from "@/hooks/bot-triggers/use-bot-standing";
import { createAppQueryClient } from "@/lib/query-client";

const ASSIGN = { provider: "sentry", action: "tool:assign" } as const;
const COMMENT = { provider: "sentry", action: "tool:comment" } as const;
const RESOLVE_LABEL = "Resolve issues in Sentry";

const SET_UP_ROW: ConnectorStandingRow = { ...rowFor(SET_UP), allowedBy: null };
const RESOLVE_ROW: ConnectorStandingRow = {
  ...rowFor(RESOLVE),
  allowedBy: "user-sam",
};
const ASSIGN_ROW: ConnectorStandingRow = {
  ...rowFor(ASSIGN),
  allowedBy: "user-lee",
};

const SET_UP_TEXT = "Set up in SentryAlwaysAsk again";
const RESOLVE_TEXT = `${RESOLVE_LABEL}Always · Sam RiveraAsk again`;
const ASSIGN_TEXT = "tool:assign in sentryAlways · Lee WongAsk again";

let server: StandingServer;
let client: StandingClient;
let queryClient: QueryClient;

beforeEach(() => {
  startTriggersTest();
  server = new StandingServer();
  server.rows = [SET_UP_ROW, RESOLVE_ROW, ASSIGN_ROW];
  client = new StandingClient(server);
  queryClient = createAppQueryClient();
});

afterEach(() => {
  endTriggersTest();
  queryClient.clear();
});

function mountList(disabled: boolean) {
  return render(<StandingList bot={BOT} disabled={disabled} />, {
    wrapper: standingWrapper(queryClient, client),
  });
}

/** The text of each row, top to bottom. */
function rows(): Array<string | null> {
  return screen.getAllByRole("listitem").map((row) => row.textContent);
}

function button(name: string): HTMLElement {
  return screen.getByRole("button", { name });
}

function row(label: string): HTMLElement {
  const found = screen
    .getAllByRole("listitem")
    .find((item) => within(item).queryByText(label) !== null);
  if (found === undefined) throw new Error(`no row ${label}`);
  return found;
}

/** The list mounted and drawn. */
async function drawList() {
  mountList(false);
  await screen.findByRole("heading", { name: "Without asking" });
  return userEvent.setup();
}

/** Another surface of the same bot, over the same client. */
async function otherSurface() {
  const { result } = renderHook(() => useBotStanding(BOT), {
    wrapper: standingWrapper(queryClient, client),
  });
  await waitFor(() => expect(result.current.status).toBe("ready"));
  return result;
}

/** Shows what the list's own read has come to, where the list draws nothing. */
function ReadStatus(): ReactNode {
  return <p data-testid="read">{useBotStanding(BOT).status}</p>;
}

function mountListBesideStatus(): void {
  render(
    <>
      <ReadStatus />
      <StandingList bot={BOT} disabled={false} />
    </>,
    { wrapper: standingWrapper(queryClient, client) },
  );
}

async function readIs(status: string): Promise<void> {
  await waitFor(() =>
    expect(screen.getByTestId("read").textContent).toBe(status),
  );
}

/** The whole Triggers section, whose server also has the list's rows. */
function drawSection(): void {
  cleanup();
  const triggers = createServer({ bindings: [MAIN_ONLY] });
  const session = new FakeClient((request) => {
    if (
      request.op === "standing.list" ||
      request.op === "standing.allow" ||
      request.op === "standing.remove"
    ) {
      return server.answer(request);
    }
    const origin = triggers.client.signIn();
    if (origin === null) throw new Error("expected a sign-in");
    return triggers.client.send(request, origin);
  });
  renderTriggers(triggers, { ...BASE, client: session });
}

describe("Without asking", () => {
  it("draws the server's rows in its order, naming who allowed each when known", async () => {
    await drawList();

    expect(rows()).toEqual([SET_UP_TEXT, RESOLVE_TEXT, ASSIGN_TEXT]);
    expect(button(`Ask again: ${RESOLVE_LABEL}`)).toBeTruthy();
    expect(button("Ask again: Set up in Sentry")).toBeTruthy();
  });

  it("takes back the exact Jira project and connection shown in Triggers", async () => {
    const action = `public:12345:${"a".repeat(64)}`;
    const label = "Post for customers in Support on help.atlassian.net";
    const other: ConnectorStandingRow = {
      provider: "jira",
      action: `public:12345:${"b".repeat(64)}`,
      label: "Post for customers in Support on another.atlassian.net",
      allowedBy: null,
    };
    server.rows = [{ ...other, action, label }, other];
    drawSection();
    const list = await screen.findByRole("region", { name: "Without asking" });
    const user = userEvent.setup();
    await user.click(
      within(list).getByRole("button", { name: `Ask again: ${label}` }),
    );
    await within(list).findByText("Asks first");
    expect(server.rows).toEqual([other]);
  });

  it("says only Always when the task doesn't name who allowed it", async () => {
    server.rows = [{ ...RESOLVE_ROW, allowedBy: "user-gone" }];
    await drawList();

    expect(rows()).toEqual([`${RESOLVE_LABEL}AlwaysAsk again`]);
  });

  it("draws nothing while the first read is under way", async () => {
    const read = server.hold("standing.list");
    mountListBesideStatus();
    await settle(read.arrived.promise);

    await readIs("loading");
    expect(screen.queryByRole("region")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();

    read.gate.resolve();
    await readIs("ready");
  });

  it("draws nothing on a server without the list", async () => {
    server.fail("standing.list", { kind: "not_found" }, false);
    mountListBesideStatus();

    await readIs("unsupported");
    expect(screen.queryByRole("region")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("draws nothing for an empty list", async () => {
    server.rows = [];
    mountListBesideStatus();

    await readIs("ready");
    expect(screen.queryByRole("region")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("keeps a row ended here in its place, and Undo allows it again", async () => {
    const user = await drawList();

    await user.click(button(`Ask again: ${RESOLVE_LABEL}`));
    await screen.findByRole("button", { name: `Undo: ${RESOLVE_LABEL}` });

    expect(rows()).toEqual([
      SET_UP_TEXT,
      `${RESOLVE_LABEL}Asks firstUndo`,
      ASSIGN_TEXT,
    ]);
    expect(server.writes()).toEqual(["standing.remove resolve"]);

    await user.click(button(`Undo: ${RESOLVE_LABEL}`));
    await screen.findByRole("button", { name: `Ask again: ${RESOLVE_LABEL}` });

    // The name is the one the server answered the Undo with.
    expect(rows()).toEqual([
      SET_UP_TEXT,
      `${RESOLVE_LABEL}Always · Priya ShahAsk again`,
      ASSIGN_TEXT,
    ]);
    expect(server.writes()).toEqual([
      "standing.remove resolve",
      "standing.allow resolve",
    ]);
  });

  it("is busy and unchanged until the server answers, and sends one press", async () => {
    const user = await drawList();
    const held = server.hold("standing.remove");

    await user.click(button(`Ask again: ${RESOLVE_LABEL}`));
    await settle(held.arrived.promise);
    const pressed = button(`Ask again: ${RESOLVE_LABEL}`);
    await waitFor(() => expect(pressed.getAttribute("aria-busy")).toBe("true"));
    await user.click(pressed);

    // The busy button adds its spinner after its label.
    expect(row(RESOLVE_LABEL).textContent).toContain(RESOLVE_TEXT);
    held.gate.resolve();
    await waitFor(() =>
      expect(button(`Undo: ${RESOLVE_LABEL}`).getAttribute("aria-busy")).toBe(
        "false",
      ),
    );
    expect(server.writes()).toEqual(["standing.remove resolve"]);
  });

  it("leaves the keyboard focus on the row's button", async () => {
    const user = await drawList();
    const pressed = button(`Ask again: ${RESOLVE_LABEL}`);
    pressed.focus();

    await user.keyboard("{Enter}");
    const undo = await screen.findByRole("button", {
      name: `Undo: ${RESOLVE_LABEL}`,
    });

    expect(document.activeElement).toBe(undo);
  });

  it("says a refused Ask again wasn't saved until the next press", async () => {
    const user = await drawList();
    server.fail("standing.remove", { kind: "forbidden" }, false);

    await user.click(button(`Ask again: ${RESOLVE_LABEL}`));
    await within(row(RESOLVE_LABEL)).findByRole("alert");
    expect(row(RESOLVE_LABEL).textContent).toBe(
      `${RESOLVE_LABEL}Always · Sam RiveraCouldn't saveAsk again`,
    );

    const held = server.hold("standing.remove");
    await user.click(button(`Ask again: ${RESOLVE_LABEL}`));
    await settle(held.arrived.promise);
    expect(screen.queryByText("Couldn't save")).toBeNull();

    held.gate.resolve();
    await screen.findByRole("button", { name: `Undo: ${RESOLVE_LABEL}` });
    expect(row(RESOLVE_LABEL).textContent).toBe(
      `${RESOLVE_LABEL}Asks firstUndo`,
    );
  });

  it("says a refused Undo wasn't saved until the next press", async () => {
    const user = await drawList();
    await user.click(button(`Ask again: ${RESOLVE_LABEL}`));
    await screen.findByRole("button", { name: `Undo: ${RESOLVE_LABEL}` });
    server.fail("standing.allow", { kind: "forbidden" }, false);

    await user.click(button(`Undo: ${RESOLVE_LABEL}`));
    await within(row(RESOLVE_LABEL)).findByRole("alert");
    expect(row(RESOLVE_LABEL).textContent).toBe(
      `${RESOLVE_LABEL}Asks firstCouldn't saveUndo`,
    );

    const held = server.hold("standing.allow");
    await user.click(button(`Undo: ${RESOLVE_LABEL}`));
    await settle(held.arrived.promise);
    expect(screen.queryByText("Couldn't save")).toBeNull();

    held.gate.resolve();
    await screen.findByRole("button", { name: `Ask again: ${RESOLVE_LABEL}` });
    expect(row(RESOLVE_LABEL).textContent).toBe(
      `${RESOLVE_LABEL}Always · Priya ShahAsk again`,
    );
  });

  it("shows a lost Ask again as done once the list is read again", async () => {
    const user = await drawList();
    server.fail("standing.remove", { kind: "unavailable" }, true);
    const reread = server.hold("standing.list");

    await user.click(button(`Ask again: ${RESOLVE_LABEL}`));
    // The press has failed here, and the list has not answered yet.
    await within(row(RESOLVE_LABEL)).findByRole("alert");
    reread.gate.resolve();
    await screen.findByRole("button", { name: `Undo: ${RESOLVE_LABEL}` });

    expect(row(RESOLVE_LABEL).textContent).toBe(
      `${RESOLVE_LABEL}Asks firstUndo`,
    );
  });

  it("drops a row ended from another surface rather than offering Undo", async () => {
    const user = await drawList();
    const other = await otherSurface();
    await user.click(button("Ask again: Set up in Sentry"));
    await screen.findByRole("button", { name: "Undo: Set up in Sentry" });

    await settle(press(() => other.current.askAgain(RESOLVE)));

    await waitFor(() =>
      expect(rows()).toEqual(["Set up in SentryAsks firstUndo", ASSIGN_TEXT]),
    );
  });

  it("adds a row allowed from another surface at the end", async () => {
    const user = await drawList();
    const other = await otherSurface();
    await user.click(button(`Ask again: ${RESOLVE_LABEL}`));
    await screen.findByRole("button", { name: `Undo: ${RESOLVE_LABEL}` });

    await settle(press(() => other.current.allow(COMMENT)));

    await waitFor(() =>
      expect(rows()).toEqual([
        SET_UP_TEXT,
        `${RESOLVE_LABEL}Asks firstUndo`,
        ASSIGN_TEXT,
        "tool:comment in sentryAlways · Priya ShahAsk again",
      ]),
    );
  });

  it("says a failed read couldn't load, and Try again reads the list", async () => {
    retryReadsAtOnce(queryClient);
    // The first read and both of its retries.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      server.fail("standing.list", { kind: "unavailable" }, false);
    }
    const user = await drawList();

    expect(screen.getByRole("alert").textContent).toBe("Couldn't load");
    expect(screen.queryByRole("list")).toBeNull();
    await user.click(button("Try again"));
    await screen.findByRole("list");

    expect(rows()).toEqual([SET_UP_TEXT, RESOLVE_TEXT, ASSIGN_TEXT]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("disables every row's button when disabled", async () => {
    mountList(true);
    await screen.findByRole("list");

    expect(
      screen
        .getAllByRole<HTMLButtonElement>("button")
        .map((item) => item.disabled),
    ).toEqual([true, true, true]);
  });

  it("comes after the triggers in the Triggers section", async () => {
    drawSection();

    const triggers = await screen.findByRole("list", {
      name: "Event triggers",
    });
    const list = await screen.findByRole("region", { name: "Without asking" });

    expect(triggers.compareDocumentPosition(list)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("gives its place to an open trigger form, and keeps Undo for after it", async () => {
    drawSection();
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", {
        name: `Ask again: ${RESOLVE_LABEL}`,
      }),
    );
    const undo = { name: `Undo: ${RESOLVE_LABEL}` };
    await screen.findByRole("button", undo);

    await openEdit(user, "Repo One");
    expect(screen.queryByRole("region", { name: "Without asking" })).toBeNull();

    await cancelForm(user);
    expect(screen.getByRole("button", undo)).toBeTruthy();
  });
});
