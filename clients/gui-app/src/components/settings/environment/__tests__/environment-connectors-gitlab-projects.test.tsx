import { json, requestsTo } from "./environment-connectors-github-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isGitlabProjectCount } from "@/lib/query-keys";
import {
  answerWith,
  holdNext,
  rereadServices,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  CONNECTED,
  PROJECTS_PATH,
  PROJECTS_READ,
  SIGN_IN_REQUIRED,
  changeButton,
  lineReading,
  mountGitlab,
  openPage,
  projectsAnswer,
  startOutage,
} from "./environment-connectors-gitlab-projects-support";
import {
  connectorNamed,
  offeredBy,
  standingOf,
} from "./connector-list-test-support";
import type { TeamPageHarness } from "./team-configuration-test-support";

const REFUSED = { id: "7", name: "acme/docs", reason: "role" as const };
const STOPPED = { id: "8", name: "acme/old" };
const TROUBLED = projectsAnswer({
  refused: [REFUSED],
  stopped: [STOPPED],
  left: { total: 1240, connected: 1000 },
});
const REFUSED_LINE =
  "Couldn’t connect acme/docs. sam-acme isn’t a Maintainer there";
const STOPPED_LINE = "acme/old stopped sending";

describe("what GitLab's Projects line says is connected", () => {
  it.each([
    {
      answer: projectsAnswer({ all: true }),
      line: "All projects sam-acme maintains",
    },
    {
      answer: projectsAnswer({ picked: 3, count: 3 }),
      line: "acme/web, acme/api +1",
    },
    {
      answer: projectsAnswer({ names: ["acme (group)"], picked: 1 }),
      line: "acme (group)",
    },
    {
      answer: projectsAnswer({ progress: { done: 40, total: 112 } }),
      line: "Connecting 40 of 112",
    },
    {
      answer: projectsAnswer({ left: { total: 1240, connected: 1000 } }),
      line: "1,000 of 1,240 projects connected",
    },
    {
      answer: projectsAnswer({ all: true, count: 0, names: [], picked: 0 }),
      line: "No projects yet. sam-acme isn’t a Maintainer of any",
    },
    // A server from before the names only counts.
    { answer: { all: false, count: 3 }, line: "3 projects" },
  ])("reads '$line', with Change for an editor", async ({ answer, line }) => {
    openPage(mountGitlab(CONNECTED, answer), "editor");

    const change = await changeButton();

    expect(change.closest("li")?.textContent).toBe(`Projects${line}Change`);
  });

  it("keeps the line and Change while GitLab's tools are not connected", async () => {
    openPage(
      mountGitlab(
        { tools: false, events: true, ended: false },
        projectsAnswer({}),
      ),
      "editor",
    );

    const change = await changeButton();

    expect(change.closest("li")?.textContent).toBe(
      "Projectsacme/web, acme/apiChange",
    );
  });

  it.each([404, 500])(
    "leaves the row without the line when the read answers %s",
    async (status) => {
      const harness = mountGitlab(CONNECTED, projectsAnswer({}));
      answerWith(harness, PROJECTS_READ, json(status, { code: "refused" }));
      openPage(harness, "editor");
      await waitFor(() =>
        expect(requestsTo(harness, "GET", PROJECTS_PATH)).toHaveLength(1),
      );
      await settled(harness);

      const row = connectorNamed("GitLab");
      expect(within(row).queryByText("Projects")).toBeNull();
      expect(offeredBy(row)).toContain("Disconnect for Acme");
    },
  );

  it("asks for no projects while GitLab's events are not connected", async () => {
    const harness = mountGitlab(
      { tools: true, events: false, ended: false },
      projectsAnswer({}),
    );
    openPage(harness, "editor");
    await waitFor(() => connectorNamed("GitLab"));
    await settled(harness);

    expect(requestsTo(harness, "GET", PROJECTS_PATH)).toEqual([]);
  });

  it.each([
    {
      when: "the connector list is read again",
      reread: rereadServices,
    },
    {
      when: "the GitLab project counts are asked for",
      reread: (harness: TeamPageHarness) =>
        act(() =>
          harness.queryClient.invalidateQueries({
            predicate: ({ queryKey }) => isGitlabProjectCount(queryKey),
          }),
        ),
    },
  ])("reads the projects again when $when", async ({ reread }) => {
    const harness = mountGitlab(CONNECTED, projectsAnswer({}));
    openPage(harness, "editor");
    await changeButton();

    answerWith(
      harness,
      PROJECTS_READ,
      json(200, projectsAnswer({ names: ["acme/new"], picked: 1 })),
    );
    await reread(harness);

    expect(await screen.findByText("acme/new")).toBeTruthy();
  });
});

describe("GitLab's projects while they are being connected", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("are read again every 2 seconds until none is left to connect", async () => {
    // Only the interval is faked, so the page still loads on its own.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const connecting = (done: number) =>
      json(200, projectsAnswer({ progress: { done, total: 112 } }));
    const harness = mountGitlab(CONNECTED, projectsAnswer({}));
    const reads = () => requestsTo(harness, "GET", PROJECTS_PATH).length;
    harness.cloudResponses.set(PROJECTS_READ, () => connecting(40));
    openPage(harness, "editor");
    await screen.findByText("Connecting 40 of 112");

    harness.cloudResponses.set(PROJECTS_READ, () => connecting(80));
    await act(() => vi.advanceTimersByTimeAsync(1_999));
    expect(reads()).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    await screen.findByText("Connecting 80 of 112");

    harness.cloudResponses.set(PROJECTS_READ, () =>
      json(200, projectsAnswer({ all: true })),
    );
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await screen.findByText("All projects sam-acme maintains");
    await act(() => vi.advanceTimersByTimeAsync(10_000));

    expect(reads()).toBe(3);
  });
});

describe("the lines about GitLab projects that are not connected", () => {
  it("offers an editor what each line can do", async () => {
    openPage(mountGitlab(CONNECTED, TROUBLED), "editor");
    await changeButton();

    const offered = (line: string) =>
      within(lineReading(line))
        .getAllByRole("button")
        .map((each) => each.getAttribute("aria-label"));
    expect(offered(REFUSED_LINE)).toEqual([
      "Try again: acme/docs",
      "Remove: acme/docs",
    ]);
    expect(offered(STOPPED_LINE)).toEqual(["Try again: acme/old"]);
    expect(offered("240 projects not connected")).toEqual([
      "Show: 240 projects not connected",
    ]);
  });

  it.each([
    {
      reason: "gone" as const,
      account: "sam-acme",
    },
    { reason: "failed" as const, account: "sam-acme" },
    // Without an account there is nobody to name.
    { reason: "role" as const, account: undefined },
  ])(
    "says only that it couldn't connect a project refused as $reason",
    async ({ reason, account }) => {
      openPage(
        mountGitlab(
          CONNECTED,
          projectsAnswer({ account, refused: [{ ...REFUSED, reason }] }),
        ),
        "editor",
      );

      expect(
        await screen.findByText("Couldn’t connect acme/docs"),
      ).toBeTruthy();
    },
  );

  it.each([
    {
      who: "a viewer",
      shape: CONNECTED,
      role: "viewer" as const,
    },
    {
      who: "anyone once GitLab ended the access",
      shape: { tools: true, events: true, ended: true },
      role: "editor" as const,
    },
  ])("shows $who only what is connected", async ({ shape, role }) => {
    const harness = mountGitlab(shape, TROUBLED);
    openPage(harness, role);

    const connected = await screen.findByText(
      "1,000 of 1,240 projects connected",
    );
    await settled(harness);

    const list = connected.closest("ul");
    expect(list?.textContent).toBe("Projects1,000 of 1,240 projects connected");
    expect(list?.querySelectorAll("button")).toHaveLength(0);
  });

  it.each([
    { press: "Try again: acme/docs", route: "retry", id: "7" },
    { press: "Remove: acme/docs", route: "drop", id: "7" },
    { press: "Try again: acme/old", route: "retry", id: "8" },
  ])(
    "sends $route for project $id on '$press', and shows the answer",
    async ({ press: label, route, id }) => {
      const harness = mountGitlab(CONNECTED, TROUBLED);
      harness.cloudResponses.set(`POST ${PROJECTS_PATH}/${route}`, () =>
        json(200, projectsAnswer({})),
      );
      openPage(harness, "editor");

      fireEvent.click(await screen.findByRole("button", { name: label }));

      await waitFor(() => expect(screen.queryByText(REFUSED_LINE)).toBeNull());
      expect(
        requestsTo(harness, "POST", `${PROJECTS_PATH}/${route}`).map(
          ({ body }) => body,
        ),
      ).toEqual([{ id }]);
    },
  );

  it("takes no press while GitLab's tools are being turned on", async () => {
    const harness = mountGitlab({ ...CONNECTED, tools: "off" }, TROUBLED);
    const turnOn = "PUT /api/v3/environments/env-a/items/mcp_server";
    harness.cloudResponses.set(turnOn, () =>
      json(200, { item: null, replayed: false, revision: 1 }),
    );
    const held = holdNext(harness, turnOn);
    openPage(harness, "editor");
    const change = await changeButton();
    expect(change).toHaveProperty("disabled", false);

    fireEvent.click(
      await screen.findByRole("button", { name: "Turn on GitLab" }),
    );
    await held.asked();

    for (const button of [
      change,
      screen.getByRole("button", { name: "Try again: acme/docs" }),
    ])
      expect(button).toHaveProperty("disabled", true);
    held.release(null);
    await waitFor(() => expect(change).toHaveProperty("disabled", false));
  });

  it("takes one press at a time, showing which one is on its way", async () => {
    const harness = mountGitlab(CONNECTED, TROUBLED);
    harness.cloudResponses.set(`POST ${PROJECTS_PATH}/retry`, () =>
      json(200, projectsAnswer({})),
    );
    const held = holdNext(harness, `POST ${PROJECTS_PATH}/retry`);
    openPage(harness, "editor");
    const retry = await screen.findByRole("button", {
      name: "Try again: acme/docs",
    });

    act(() => {
      fireEvent.click(retry);
      fireEvent.click(retry);
    });
    await held.asked();

    for (const name of [
      "Try again: acme/docs",
      "Remove: acme/docs",
      "Try again: acme/old",
    ])
      expect(screen.getByRole("button", { name })).toHaveProperty(
        "disabled",
        true,
      );
    expect(within(retry).getByTestId("muted-agent-spinner")).toBeTruthy();
    held.release(null);
    await settled(harness);
    expect(requestsTo(harness, "POST", `${PROJECTS_PATH}/retry`)).toHaveLength(
      1,
    );
  });

  it.each([
    {
      when: "the server fails",
      answer: json(500, { code: "server_error" }),
      line: "Couldn’t save. Try again.",
    },
    {
      when: "GitLab needs a new Connect",
      answer: SIGN_IN_REQUIRED,
      line: "Connect GitLab again.",
    },
  ])("says '$line' when $when", async ({ answer, line }) => {
    const harness = mountGitlab(CONNECTED, TROUBLED);
    harness.cloudResponses.set(`POST ${PROJECTS_PATH}/drop`, () => answer);
    openPage(harness, "editor");

    fireEvent.click(
      await screen.findByRole("button", { name: "Remove: acme/docs" }),
    );

    expect(await screen.findByText(line)).toBeTruthy();
  });

  it.each([
    { press: "Try again: acme/docs", route: "retry" },
    { press: "Remove: acme/docs", route: "drop" },
  ])(
    "keeps the lines and GitLab's row when an outage hits '$press'",
    async ({ press: label, route }) => {
      const harness = mountGitlab(CONNECTED, TROUBLED);
      harness.cloudResponses.set(`POST ${PROJECTS_PATH}/${route}`, () =>
        json(200, projectsAnswer({})),
      );
      openPage(harness, "editor");
      const pressed = await screen.findByRole("button", { name: label });
      const outage = await startOutage(
        harness,
        `POST ${PROJECTS_PATH}/${route}`,
      );
      const standing = standingOf(connectorNamed("GitLab"));

      fireEvent.click(pressed);
      await outage.over();

      expect(screen.getByText("Couldn’t save. Try again.")).toBeTruthy();
      expect(screen.getByText(REFUSED_LINE)).toBeTruthy();
      expect(screen.getByText(STOPPED_LINE)).toBeTruthy();
      expect(screen.getByText("240 projects not connected")).toBeTruthy();
      expect(standingOf(connectorNamed("GitLab"))).toBe(standing);
    },
  );
});
