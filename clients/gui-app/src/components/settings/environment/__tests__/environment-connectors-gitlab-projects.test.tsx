import { oauthAuthnServer } from "./environment-mcp-servers-test-support";
import {
  json,
  requestsTo,
  servicesReads,
} from "./environment-connectors-github-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { QueryObserver } from "@tanstack/react-query";
import { botConnectorQueryKeys, isGitlabProjectCount } from "@/lib/query-keys";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import type {
  GitlabProjectChoicesResponse,
  GitlabProjectsInUse,
  GitlabProjectsResponse,
} from "@traycer/protocol/environment/gitlab-projects";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import {
  CONNECTOR_SERVICES_PATH,
  SELECTED_TOOLS_SERVER_ID,
  withHeldConnectorNotifications,
} from "./environment-connectors-support";
import {
  answerWith,
  catalogueEntryById,
  holdNext,
  mountEnvPage,
  requireSingleItem,
  rereadServices,
  rowActions,
  serverDeclaration,
  settled,
  slackServiceRow,
} from "./environment-connectors-plain-row-support";
import {
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";

const PROJECTS_PATH = `${CONNECTOR_SERVICES_PATH}/gitlab/projects`;
const CHOICES_PATH = `${PROJECTS_PATH}/choices`;
const COUNT_READ = `GET ${PROJECTS_PATH}`;
const CHOICES_READ = `GET ${CHOICES_PATH}`;
const SAVE = `POST ${PROJECTS_PATH}`;
const EVERY = "All projects, including new ones";
const NONE_IN_USE: GitlabProjectsInUse = { projectIds: [], bots: 0 };
const SIGN_IN_REQUIRED = json(409, { code: "connector_sign_in_required" });

function gitlabService(shape: {
  readonly tools: boolean;
  readonly events: boolean;
}): EnvironmentConnectorSummary {
  const row = slackServiceRow(
    shape.tools ? SELECTED_TOOLS_SERVER_ID : null,
    shape.events,
  );
  return {
    ...row,
    catalogueId: "gitlab",
    tools: shape.tools
      ? { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID }
      : { status: "disconnected", serverId: null },
    events: {
      status: shape.events ? "connected" : "disconnected",
      installs: (row.events?.installs ?? []).map((install) => ({
        ...install,
        provider: "gitlab",
      })),
    },
  };
}

/** The page over one GitLab, its count read answering `count`. */
function mountGitlab(
  shape: { readonly tools: boolean; readonly events: boolean },
  count: GitlabProjectsResponse,
): TeamPageHarness {
  const server = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    "gitlab",
    catalogueEntryById("gitlab").url,
    null,
  );
  const harness = mountEnvPage({
    servers: () => (shape.tools ? [server] : []),
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: shape.tools ? [oauthAuthnServer(server, "CONNECTED", true)] : [],
    }),
    services: () => ({ connectors: [gitlabService(shape)] }),
  });
  harness.cloudResponses.set(COUNT_READ, () => json(200, count));
  return harness;
}

const EVENTS_ONLY = { tools: false, events: true };

function openPage(harness: TeamPageHarness, role: "editor" | "viewer") {
  const page = (as: "editor" | "viewer") => (
    <ConfigurationSourceContext.Provider value={poolSource(as)}>
      <EnvironmentMcpServersPage />
    </ConfigurationSourceContext.Provider>
  );
  const view = render(page(role), { wrapper: harness.Wrapper });
  return { becomes: (next: "editor" | "viewer") => view.rerender(page(next)) };
}

/** Projects `1` to `count`, the ones in `selected` on. */
function choicesOf(
  count: number,
  selected: readonly number[],
): GitlabProjectChoicesResponse {
  return {
    handle: "first-handle",
    all: false,
    more: false,
    projects: Array.from({ length: count }, (_, index) => ({
      id: String(index + 1),
      name: `acme/app-${index + 1}`,
      selected: selected.includes(index + 1),
    })),
  };
}

/** The dialog, opened by an editor from a row that says "3 projects". */
async function openDialog(choices: GitlabProjectChoicesResponse) {
  const harness = mountGitlab(EVENTS_ONLY, { all: false, count: 3 });
  harness.cloudResponses.set(CHOICES_READ, () => json(200, choices));
  const page = openPage(harness, "editor");
  fireEvent.click(await screen.findByRole("button", { name: "3 projects" }));
  await screen.findByRole("checkbox", { name: EVERY });
  return { harness, page };
}

function dialog(): HTMLElement {
  return screen.getByRole("dialog", { name: "GitLab projects" });
}

function button(name: string): HTMLElement {
  return within(dialog()).getByRole("button", { name });
}

function tick(name: string): void {
  fireEvent.click(within(dialog()).getByRole("checkbox", { name }));
}

/** The names of the ticks that are on, the top one included. */
function ticked(): (string | undefined)[] {
  return within(dialog())
    .queryAllByRole("checkbox", { checked: true })
    .map((box) => box.closest("label")?.textContent);
}

function saves(harness: TeamPageHarness): unknown[] {
  return requestsTo(harness, "POST", PROJECTS_PATH).map(({ body }) => body);
}

describe("how many projects GitLab's row says are on", () => {
  it.each([
    { count: { all: false, count: 3 }, label: "3 projects" },
    { count: { all: false, count: 1 }, label: "1 project" },
    { count: { all: false, count: 0 }, label: "0 projects" },
    { count: { all: true, count: 3 }, label: "All projects" },
  ])("shows an editor a button saying $label", async ({ count, label }) => {
    openPage(mountGitlab(EVENTS_ONLY, count), "editor");

    // GitLab's row holds one count, so its button needs no words saying whose.
    expect(
      (await screen.findByRole("button", { name: label })).hasAttribute(
        "aria-describedby",
      ),
    ).toBe(false);
  });

  it("shows it beside a GitLab that has a tools server too", async () => {
    openPage(
      mountGitlab({ tools: true, events: true }, { all: false, count: 3 }),
      "editor",
    );

    await screen.findByRole("button", { name: "3 projects" });
    expect(rowActions(requireSingleItem("GitLab"))).toContain("3 projects");
  });

  it("shows a viewer plain text", async () => {
    openPage(mountGitlab(EVENTS_ONLY, { all: false, count: 3 }), "viewer");

    expect(await screen.findByText("3 projects")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "3 projects" })).toBeNull();
  });

  it.each([404, 500])(
    "leaves the row as it was when the read answers %s",
    async (status) => {
      const harness = mountGitlab(EVENTS_ONLY, { all: false, count: 3 });
      answerWith(harness, COUNT_READ, json(status, { code: "refused" }));
      openPage(harness, "editor");
      await waitFor(() =>
        expect(requestsTo(harness, "GET", PROJECTS_PATH)).toHaveLength(1),
      );
      await settled(harness);

      const row = requireSingleItem("GitLab");
      expect(within(row).queryByText(/project/u)).toBeNull();
      expect(
        within(row).getByRole("button", { name: "Disconnect" }),
      ).toBeTruthy();
    },
  );

  it("asks for no count while GitLab's events are not connected", async () => {
    const harness = mountGitlab(
      { tools: true, events: false },
      { all: false, count: 3 },
    );
    openPage(harness, "editor");
    await waitFor(() => requireSingleItem("GitLab"));
    await settled(harness);

    expect(requestsTo(harness, "GET", PROJECTS_PATH)).toEqual([]);
  });

  it("reads the count again with the connector list", async () => {
    const harness = mountGitlab(EVENTS_ONLY, { all: false, count: 3 });
    openPage(harness, "editor");
    await screen.findByRole("button", { name: "3 projects" });

    answerWith(harness, COUNT_READ, json(200, { all: false, count: 4 }));
    await rereadServices(harness);

    expect(
      await screen.findByRole("button", { name: "4 projects" }),
    ).toBeTruthy();
  });

  it("reads the count again when the GitLab project counts are asked for", async () => {
    const harness = mountGitlab(EVENTS_ONLY, { all: false, count: 3 });
    openPage(harness, "editor");
    await screen.findByRole("button", { name: "3 projects" });

    answerWith(harness, COUNT_READ, json(200, { all: false, count: 4 }));
    await act(() =>
      harness.queryClient.invalidateQueries({
        predicate: ({ queryKey }) => isGitlabProjectCount(queryKey),
      }),
    );

    expect(
      await screen.findByRole("button", { name: "4 projects" }),
    ).toBeTruthy();
  });
});

describe("the list of GitLab projects", () => {
  it("ticks the projects that are on", async () => {
    await openDialog(choicesOf(3, [2]));

    expect(ticked()).toEqual(["acme/app-2"]);
  });

  it("ticks everything while all projects are on, a project that is off now included", async () => {
    await openDialog({ ...choicesOf(2, [1]), all: true });

    expect(ticked()).toEqual([EVERY, "acme/app-1", "acme/app-2"]);
  });

  it("saves every project ticked by hand as those projects, not as all", async () => {
    const { harness } = await openDialog(choicesOf(2, [1, 2]));
    harness.cloudResponses.set(SAVE, () => json(200, { all: false, count: 2 }));
    expect(ticked()).toEqual(["acme/app-1", "acme/app-2"]);

    tick("acme/app-2");
    tick("acme/app-2");
    expect(ticked()).toEqual(["acme/app-1", "acme/app-2"]);
    fireEvent.click(button("Save"));

    await waitFor(() =>
      expect(saves(harness)).toEqual([
        {
          handle: "first-handle",
          projects: { mode: "picked", ids: ["1", "2"] },
          agreed: NONE_IN_USE,
        },
      ]),
    );
  });

  it("ticks and unticks every row with the top tick, which one unticked row turns off", async () => {
    const { harness } = await openDialog(choicesOf(2, [1]));
    harness.cloudResponses.set(SAVE, () => json(200, { all: true, count: 2 }));

    tick(EVERY);
    expect(ticked()).toEqual([EVERY, "acme/app-1", "acme/app-2"]);
    tick("acme/app-1");
    expect(ticked()).toEqual(["acme/app-2"]);
    tick(EVERY);
    tick(EVERY);
    expect(ticked()).toEqual([]);
    expect(button("Save")).toHaveProperty("disabled", true);

    tick(EVERY);
    fireEvent.click(button("Save"));
    await waitFor(() =>
      expect(saves(harness)).toEqual([
        {
          handle: "first-handle",
          projects: { mode: "all" },
          agreed: NONE_IN_USE,
        },
      ]),
    );
  });

  it("has no search with 10 projects", async () => {
    await openDialog(choicesOf(10, []));

    expect(within(dialog()).queryByRole("searchbox")).toBeNull();
  });

  it("searches the names from 11 projects on", async () => {
    await openDialog(choicesOf(11, []));

    fireEvent.change(within(dialog()).getByRole("searchbox"), {
      target: { value: " APP-1" },
    });

    expect(
      within(dialog())
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["acme/app-1", "acme/app-10", "acme/app-11"]);
  });

  it("says that more projects exist only while all are ticked", async () => {
    await openDialog({ ...choicesOf(2, []), all: true, more: true });
    const more =
      "Showing your 2 most recent projects. Keep all ticked to connect the rest.";
    expect(within(dialog()).getByText(more)).toBeTruthy();

    tick("acme/app-1");

    expect(within(dialog()).queryByText(more)).toBeNull();
  });

  it("does not say that more projects exist when the list is complete", async () => {
    await openDialog({ ...choicesOf(2, []), all: true });

    expect(within(dialog()).queryByText(/most recent/u)).toBeNull();
  });

  it("closes on the save's answer and shows its count without another read", async () => {
    const { harness } = await openDialog(choicesOf(2, [1, 2]));
    harness.cloudResponses.set(SAVE, () => json(200, { all: false, count: 1 }));
    const reads = requestsTo(harness, "GET", PROJECTS_PATH).length;

    tick("acme/app-2");
    fireEvent.click(button("Save"));

    const count = await screen.findByRole("button", { name: "1 project" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(count));
    await settled(harness);
    expect(requestsTo(harness, "GET", PROJECTS_PATH)).toHaveLength(reads);
  });

  it("sends one save for two presses and stays open and still until it is answered", async () => {
    const { harness } = await openDialog(choicesOf(2, [1]));
    harness.cloudResponses.set(SAVE, () => json(200, { all: false, count: 1 }));
    const held = holdNext(harness, SAVE);

    await withHeldConnectorNotifications(async () => {
      const save = button("Save");
      act(() => {
        fireEvent.click(save);
        fireEvent.click(save);
      });
      await held.asked();
    });

    for (const box of within(dialog()).getAllByRole("checkbox"))
      expect(box).toHaveProperty("disabled", true);
    expect(button("Save")).toHaveProperty("disabled", true);
    expect(
      within(button("Save")).getByTestId("muted-agent-spinner"),
    ).toBeTruthy();
    fireEvent.click(button("Cancel"));
    fireEvent.keyDown(dialog(), { key: "Escape" });
    expect(dialog()).toBeTruthy();

    held.release(null);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await settled(harness);
    expect(saves(harness)).toHaveLength(1);
  });

  it("closes when the person may no longer edit, and stays closed when they may again", async () => {
    const { page } = await openDialog(choicesOf(2, [1]));

    page.becomes("viewer");
    expect(screen.queryByRole("dialog")).toBeNull();

    page.becomes("editor");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "3 projects" })).toBeTruthy();
  });

  it("keeps a saved count when a count read from before the save answers after it", async () => {
    const { harness } = await openDialog(choicesOf(2, [1, 2]));
    harness.cloudResponses.set(SAVE, () => json(200, { all: false, count: 1 }));
    const held = holdNext(harness, COUNT_READ);
    act(() => {
      void harness.queryClient.invalidateQueries({
        queryKey: connectorServicesEnvironmentKey("env-a"),
      });
    });
    await held.asked();

    tick("acme/app-2");
    fireEvent.click(button("Save"));
    await screen.findByRole("button", { name: "1 project" });
    held.release(null);
    await settled(harness);

    expect(screen.getByRole("button", { name: "1 project" })).toBeTruthy();
  });
});

/** Three projects, all on, and a Save the server answers as still in use. */
async function openInUse(inUse: GitlabProjectsInUse) {
  const opened = await openDialog({
    ...choicesOf(3, []),
    projects: ["acme/web", "acme/api", "acme/docs"].map((name, index) => ({
      id: String(index + 1),
      name,
      selected: true,
    })),
  });
  opened.harness.cloudResponses.set(SAVE, () => json(200, { inUse }));
  return opened;
}

async function question(name: string): Promise<HTMLElement> {
  return screen.findByRole("dialog", { name });
}

function answer(asked: HTMLElement, name: string): HTMLElement {
  return within(asked).getByRole("button", { name });
}

const picked = (ids: readonly string[], agreed: GitlabProjectsInUse) => ({
  handle: "first-handle",
  projects: { mode: "picked", ids },
  agreed,
});

describe("saving without a GitLab project a bot still hears", () => {
  it.each([
    {
      unticked: ["acme/web"],
      inUse: { projectIds: ["1"], bots: 1 },
      title: "Remove acme/web?",
      effect: "1 bot stops hearing this project.",
      ids: ["2", "3"],
    },
    {
      unticked: ["acme/web"],
      inUse: { projectIds: ["1"], bots: 3 },
      title: "Remove acme/web?",
      effect: "3 bots stop hearing this project.",
      ids: ["2", "3"],
    },
    {
      unticked: ["acme/web", "acme/api"],
      inUse: { projectIds: ["1", "2"], bots: 3 },
      title: "Remove 2 projects?",
      effect: "3 bots stop hearing them.",
      ids: ["3"],
    },
    {
      unticked: ["acme/web", "acme/api"],
      inUse: { projectIds: ["1", "2"], bots: 1 },
      title: "Remove 2 projects?",
      effect: "1 bot stops hearing them.",
      ids: ["3"],
    },
  ])(
    "asks '$title $effect', and Remove sends those projects as agreed",
    async ({ unticked, inUse, title, effect, ids }) => {
      const { harness } = await openInUse(inUse);
      unticked.forEach(tick);

      fireEvent.click(button("Save"));
      const asked = await question(title);

      expect(within(asked).getByText(effect)).toBeTruthy();
      expect(saves(harness)).toEqual([picked(ids, NONE_IN_USE)]);

      harness.cloudResponses.set(SAVE, () =>
        json(200, { all: false, count: ids.length }),
      );
      fireEvent.click(answer(asked, "Remove"));

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(saves(harness)).toEqual([
        picked(ids, NONE_IN_USE),
        picked(ids, inUse),
      ]);
    },
  );

  it.each([
    {
      way: "Cancel",
      leave: (asked: HTMLElement) => fireEvent.click(answer(asked, "Cancel")),
    },
    {
      way: "Escape",
      leave: (asked: HTMLElement) =>
        fireEvent.keyDown(asked, { key: "Escape" }),
    },
  ])(
    "leaves the list as it was after $way, and sends nothing more",
    async ({ leave }) => {
      const { harness } = await openInUse({ projectIds: ["1"], bots: 1 });
      tick("acme/web");
      tick("acme/docs");

      fireEvent.click(button("Save"));
      const asked = await question("Remove acme/web?");
      // The question takes Escape only once its layer's effects have run.
      await act(async () => {});
      leave(asked);

      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: "Remove acme/web?" }),
        ).toBeNull(),
      );
      await waitFor(() => expect(document.activeElement).toBe(button("Save")));
      await settled(harness);
      expect(ticked()).toEqual(["acme/api"]);
      expect(screen.getByText("3 projects")).toBeTruthy();
      expect(saves(harness)).toEqual([picked(["2"], NONE_IN_USE)]);
    },
  );

  it("asks again with the new names when Remove is answered as in use", async () => {
    const { harness } = await openInUse({ projectIds: ["1"], bots: 1 });
    tick("acme/web");
    tick("acme/api");
    fireEvent.click(button("Save"));
    const first = await question("Remove acme/web?");

    harness.cloudResponses.set(SAVE, () =>
      json(200, { inUse: { projectIds: ["1", "2"], bots: 2 } }),
    );
    fireEvent.click(answer(first, "Remove"));
    const second = await question("Remove 2 projects?");
    expect(within(second).getByText("2 bots stop hearing them.")).toBeTruthy();

    harness.cloudResponses.set(SAVE, () => json(200, { all: false, count: 1 }));
    fireEvent.click(answer(second, "Remove"));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(saves(harness)).toEqual([
      picked(["3"], NONE_IN_USE),
      picked(["3"], { projectIds: ["1"], bots: 1 }),
      picked(["3"], { projectIds: ["1", "2"], bots: 2 }),
    ]);
  });

  it("asks again when one more bot hears the same project, and Remove sends that number", async () => {
    const { harness } = await openInUse({ projectIds: ["1"], bots: 1 });
    tick("acme/web");
    fireEvent.click(button("Save"));
    const first = await question("Remove acme/web?");

    const more = { projectIds: ["1"], bots: 2 };
    harness.cloudResponses.set(SAVE, () => json(200, { inUse: more }));
    fireEvent.click(answer(first, "Remove"));
    expect(
      await screen.findByText("2 bots stop hearing this project."),
    ).toBeTruthy();

    harness.cloudResponses.set(SAVE, () => json(200, { all: false, count: 2 }));
    fireEvent.click(answer(await question("Remove acme/web?"), "Remove"));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(saves(harness)).toEqual([
      picked(["2", "3"], NONE_IN_USE),
      picked(["2", "3"], { projectIds: ["1"], bots: 1 }),
      picked(["2", "3"], more),
    ]);
  });

  it("keeps the second press of a double press on Cancel from the Save behind it", async () => {
    const { harness } = await openInUse({ projectIds: ["1"], bots: 1 });
    tick("acme/web");
    fireEvent.click(button("Save"));
    const asked = await question("Remove acme/web?");

    fireEvent.click(answer(asked, "Cancel"), { detail: 1 });
    fireEvent.click(button("Save"), { detail: 2 });
    await settled(harness);

    expect(saves(harness)).toHaveLength(1);
  });

  it("does not take the second press of a double press on Save as the answer", async () => {
    const { harness } = await openInUse({ projectIds: ["1"], bots: 1 });
    tick("acme/web");

    fireEvent.click(button("Save"), { detail: 1 });
    const asked = await question("Remove acme/web?");
    fireEvent.click(answer(asked, "Remove"), { detail: 2 });
    await settled(harness);

    expect(saves(harness)).toEqual([picked(["2", "3"], NONE_IN_USE)]);
    expect(await question("Remove acme/web?")).toBeTruthy();
  });
});

/** A read a bot's open window holds, and how often it was asked for. */
function watchRead(harness: TeamPageHarness, queryKey: readonly unknown[]) {
  const queryFn = vi.fn(() => null);
  const stop = new QueryObserver(harness.queryClient, {
    queryKey,
    queryFn,
    staleTime: Infinity,
  }).subscribe(() => {});
  return { queryFn, stop };
}

describe("the bots' GitLab reads after a save of the list", () => {
  it("are asked again once the list is saved, and not while the save asks first", async () => {
    const { harness } = await openInUse({ projectIds: ["1"], bots: 1 });
    const scope = { client: {}, signIn: null };
    const bot = { taskId: "task", botOwnerKey: "owner", botChatId: "chat" };
    const options = (provider: string) =>
      botConnectorQueryKeys.options(scope, bot, {
        provider,
        installKey: "install",
        scopeKind: "project",
      });
    const reads = [
      botConnectorQueryKeys.mentions(scope, bot),
      options("gitlab"),
      options("sentry"),
    ].map((key) => watchRead(harness, key));
    const asked = () => reads.map((read) => read.queryFn.mock.calls.length);
    await settled(harness);
    expect(asked()).toEqual([1, 1, 1]);

    tick("acme/web");
    fireEvent.click(button("Save"));
    const shown = await question("Remove acme/web?");
    await settled(harness);
    expect(asked()).toEqual([1, 1, 1]);

    harness.cloudResponses.set(SAVE, () => json(200, { all: false, count: 2 }));
    fireEvent.click(answer(shown, "Remove"));

    await waitFor(() => expect(asked()).toEqual([2, 2, 1]));
    for (const read of reads) read.stop();
  });
});

describe("a GitLab project list that cannot be read or saved", () => {
  it("offers Retry for a list that could not be read, and shows it then", async () => {
    const harness = mountGitlab(EVENTS_ONLY, { all: false, count: 3 });
    harness.cloudResponses.set(CHOICES_READ, () =>
      json(200, choicesOf(1, [1])),
    );
    const restore = answerWith(
      harness,
      CHOICES_READ,
      json(503, { code: "connector_gitlab_projects_unavailable" }),
    );
    openPage(harness, "editor");
    fireEvent.click(await screen.findByRole("button", { name: "3 projects" }));
    expect(
      await screen.findByText("Couldn't load your projects."),
    ).toBeTruthy();

    restore();
    fireEvent.click(button("Retry"));

    expect(
      await screen.findByRole("checkbox", { name: "acme/app-1" }),
    ).toBeTruthy();
  });

  it("keeps the ticks and the row's count when a save and the count read after it fail", async () => {
    const { harness } = await openDialog(choicesOf(3, [1]));
    harness.cloudResponses.set(SAVE, () => json(500, { code: "server_error" }));
    answerWith(harness, COUNT_READ, json(500, { code: "server_error" }));

    tick("acme/app-3");
    fireEvent.click(button("Save"));

    expect(await screen.findByText("Couldn't save. Try again.")).toBeTruthy();
    await settled(harness);
    expect(ticked()).toEqual(["acme/app-1", "acme/app-3"]);
    expect(screen.getByText("3 projects")).toBeTruthy();
  });

  it("says that a save failed, and takes the next one, before the count is read again", async () => {
    const { harness } = await openDialog(choicesOf(1, [1]));
    harness.cloudResponses.set(SAVE, () => json(500, { code: "server_error" }));
    const held = holdNext(harness, COUNT_READ);

    fireEvent.click(button("Save"));
    await held.asked();

    expect(await screen.findByText("Couldn't save. Try again.")).toBeTruthy();
    fireEvent.click(button("Save"));
    await waitFor(() => expect(saves(harness)).toHaveLength(2));
    held.release(null);
  });

  it("stays open when the connector list is read again and the count is not", async () => {
    const { harness } = await openDialog(choicesOf(1, [1]));
    answerWith(harness, COUNT_READ, json(503, { code: "server_error" }));

    await rereadServices(harness);
    await settled(harness);

    expect(ticked()).toEqual(["acme/app-1"]);
  });

  it("shows the new ticks after a conflict that answers the same handle", async () => {
    const { harness } = await openDialog(choicesOf(2, [1]));
    harness.cloudResponses.set(SAVE, () =>
      json(409, { code: "revision_conflict" }),
    );
    answerWith(harness, CHOICES_READ, json(200, choicesOf(2, [2])));

    fireEvent.click(button("Save"));

    await waitFor(() => expect(ticked()).toEqual(["acme/app-2"]));
  });

  it("shows the changed projects after a conflict, and saves them only once a tick changes", async () => {
    const { harness } = await openDialog(choicesOf(3, [1, 2]));
    harness.cloudResponses.set(SAVE, () =>
      json(409, { code: "revision_conflict" }),
    );
    answerWith(
      harness,
      CHOICES_READ,
      json(200, { ...choicesOf(3, [2]), handle: "second-handle" }),
    );

    tick("acme/app-2");
    fireEvent.click(button("Save"));

    expect(
      await screen.findByText(
        "The projects changed. Check them and save again.",
      ),
    ).toBeTruthy();
    await waitFor(() => expect(ticked()).toEqual(["acme/app-2"]));
    await settled(harness);
    expect(button("Save")).toHaveProperty("disabled", true);

    tick("acme/app-3");
    fireEvent.click(button("Save"));
    await waitFor(() =>
      expect(saves(harness).at(-1)).toEqual({
        handle: "second-handle",
        projects: { mode: "picked", ids: ["2", "3"] },
        agreed: NONE_IN_USE,
      }),
    );
  });

  it("asks for a new Connect when the list needs one, and reads the connectors again", async () => {
    const harness = mountGitlab(EVENTS_ONLY, { all: false, count: 3 });
    harness.cloudResponses.set(CHOICES_READ, () => SIGN_IN_REQUIRED);
    openPage(harness, "editor");
    const open = await screen.findByRole("button", { name: "3 projects" });
    await settled(harness);
    const reads = servicesReads(harness);
    fireEvent.click(open);

    expect(await screen.findByText("Connect GitLab again.")).toBeTruthy();
    expect(
      within(dialog()).queryByRole("button", { name: "Retry" }),
    ).toBeNull();
    await waitFor(() => expect(servicesReads(harness)).toBe(reads + 1));
  });

  it("asks for a new Connect when the save needs one, and reads the connectors again", async () => {
    const { harness } = await openDialog(choicesOf(1, [1]));
    harness.cloudResponses.set(SAVE, () => SIGN_IN_REQUIRED);
    await settled(harness);
    const reads = servicesReads(harness);

    fireEvent.click(button("Save"));

    expect(await screen.findByText("Connect GitLab again.")).toBeTruthy();
    expect(servicesReads(harness)).toBe(reads + 1);
  });
});
