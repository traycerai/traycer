import {
  json,
  requestsTo,
  servicesReads,
} from "./environment-connectors-github-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import {
  CONNECTOR_SERVICES_PATH,
  withHeldConnectorNotifications,
} from "./environment-connectors-support";
import {
  connectorNamed,
  offeredBy,
  standingOf,
} from "./connector-list-test-support";
import {
  answerWith,
  holdNext,
  rereadServices,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  CHOICES_READ,
  CONNECTED,
  EVERY,
  LEFT_PATH,
  NONE_IN_USE,
  ONLY,
  PROJECTS_PATH,
  PROJECTS_READ,
  SAVE,
  SIGN_IN_REQUIRED,
  box,
  button,
  changeButton,
  choicesOf,
  dialog,
  gitlabService,
  mountGitlab,
  openDialog,
  openPage,
  picked,
  projectsAnswer,
  radio,
  saves,
  startOutage,
  tick,
  ticked,
} from "./environment-connectors-gitlab-projects-support";

const SERVICES_READ = `GET ${CONNECTOR_SERVICES_PATH}`;

/** What a save answers: one project on. */
const ONE_ON = projectsAnswer({ count: 1, names: ["acme/app-1"], picked: 1 });

describe("saving GitLab's projects", () => {
  it("sends the ticked projects as 'Only these'", async () => {
    const { harness } = await openDialog(choicesOf(2, [1, 2]));
    harness.cloudResponses.set(SAVE, () => json(200, ONE_ON));
    tick("acme/app-2");

    fireEvent.click(button("Save 1 project"));

    await waitFor(() =>
      expect(saves(harness)).toEqual([picked(["1"], [], NONE_IN_USE)]),
    );
  });

  it("sends all projects, not the ticked ones, once that is chosen", async () => {
    const { harness } = await openDialog(choicesOf(2, [1, 2]));
    harness.cloudResponses.set(SAVE, () => json(200, ONE_ON));
    fireEvent.click(radio(EVERY));

    fireEvent.click(button("Save"));

    await waitFor(() =>
      expect(saves(harness)).toEqual([
        {
          handle: "f".repeat(43),
          projects: { mode: "all" },
          agreed: NONE_IN_USE,
          knowsStopsNew: true,
        },
      ]),
    );
  });

  it("closes on the answer, shows it without another read and returns to Change", async () => {
    const { harness } = await openDialog(choicesOf(2, [1, 2]));
    harness.cloudResponses.set(SAVE, () => json(200, ONE_ON));
    const reads = requestsTo(harness, "GET", PROJECTS_PATH).length;

    tick("acme/app-2");
    fireEvent.click(button("Save 1 project"));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("acme/app-1")).toBeTruthy();
    const change = await changeButton();
    await waitFor(() => expect(document.activeElement).toBe(change));
    await settled(harness);
    expect(requestsTo(harness, "GET", PROJECTS_PATH)).toHaveLength(reads);
  });

  it("sends one save for two presses and stays open and still until it is answered", async () => {
    const { harness } = await openDialog(choicesOf(2, [1]));
    harness.cloudResponses.set(SAVE, () => json(200, ONE_ON));
    const held = holdNext(harness, SAVE);

    await withHeldConnectorNotifications(async () => {
      const save = button("Save 1 project");
      act(() => {
        fireEvent.click(save);
        fireEvent.click(save);
      });
      await held.asked();
    });

    for (const control of [
      radio(EVERY),
      radio(ONLY),
      box("acme/app-1"),
      box("acme/app-2"),
      button("Save 1 project"),
      button("Cancel"),
    ])
      expect(control.hasAttribute("disabled")).toBe(true);
    expect(
      within(button("Save 1 project")).getByTestId("muted-agent-spinner"),
    ).toBeTruthy();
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
    expect(await changeButton()).toBeTruthy();
  });

  it("keeps the saved line when a read sent before the save answers after it", async () => {
    const { harness } = await openDialog(choicesOf(2, [1, 2]));
    harness.cloudResponses.set(SAVE, () => json(200, ONE_ON));
    const held = holdNext(harness, PROJECTS_READ);
    act(() => {
      void harness.queryClient.invalidateQueries({
        queryKey: connectorServicesEnvironmentKey("env-a"),
      });
    });
    await held.asked();

    tick("acme/app-2");
    fireEvent.click(button("Save 1 project"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    held.release(null);
    await settled(harness);

    expect(screen.getByText("acme/app-1")).toBeTruthy();
  });
});

describe("a GitLab project list that cannot be read or saved", () => {
  it("keeps the window, GitLab's row and its line when an outage hits the opening, and Retry shows the list", async () => {
    const harness = mountGitlab(CONNECTED, projectsAnswer({}));
    harness.cloudResponses.set(CHOICES_READ, () =>
      json(200, choicesOf(1, [1])),
    );
    openPage(harness, "editor");
    const open = await changeButton();
    const outage = await startOutage(harness, CHOICES_READ);
    const row = connectorNamed("GitLab");

    fireEvent.click(open);
    await outage.over();

    expect(
      within(dialog()).getByText("Couldn’t load your projects."),
    ).toBeTruthy();
    expect(row.isConnected).toBe(true);
    expect(standingOf(row)).toBe("Connected · sam-acme");
    expect(screen.getByText("acme/web, acme/api")).toBeTruthy();

    outage.end();
    fireEvent.click(button("Retry"));

    expect(
      await screen.findByRole("checkbox", { name: "acme/app-1" }),
    ).toBeTruthy();
  });

  it("keeps the window, the ticks and the row when an outage hits a save, and saves the same ticks after it", async () => {
    const harness = mountGitlab(CONNECTED, projectsAnswer({}));
    harness.cloudResponses.set(CHOICES_READ, () =>
      json(200, choicesOf(3, [1])),
    );
    harness.cloudResponses.set(SAVE, () => json(200, ONE_ON));
    openPage(harness, "editor");
    const open = await changeButton();
    const row = connectorNamed("GitLab");
    fireEvent.click(open);
    await screen.findByRole("radio", { name: ONLY });
    tick("acme/app-3");
    const outage = await startOutage(harness, SAVE);

    fireEvent.click(button("Save 2 projects"));
    await outage.over();

    expect(
      within(dialog()).getByText("Couldn’t save. Try again."),
    ).toBeTruthy();
    expect(ticked()).toEqual(["acme/app-1", "acme/app-3"]);
    expect(row.isConnected).toBe(true);
    expect(standingOf(row)).toBe("Connected · sam-acme");
    expect(screen.getByText("acme/web, acme/api")).toBeTruthy();

    outage.end();
    fireEvent.click(button("Save 2 projects"));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const sent = picked(["1", "3"], [], NONE_IN_USE);
    expect(saves(harness)).toEqual([sent, sent]);
  });

  it("says that a save failed, and takes the next one, before the projects are read again", async () => {
    const { harness } = await openDialog(choicesOf(1, [1]));
    harness.cloudResponses.set(SAVE, () => json(500, { code: "server_error" }));
    const held = holdNext(harness, PROJECTS_READ);

    fireEvent.click(button("Save 1 project"));
    await held.asked();

    expect(await screen.findByText("Couldn’t save. Try again.")).toBeTruthy();
    fireEvent.click(button("Save 1 project"));
    await waitFor(() => expect(saves(harness)).toHaveLength(2));
    held.release(null);
  });

  it("stays open when the connector list is read again and the projects are not", async () => {
    const { harness } = await openDialog(choicesOf(1, [1]));
    answerWith(harness, PROJECTS_READ, json(503, { code: "server_error" }));

    await rereadServices(harness);
    await settled(harness);

    expect(ticked()).toEqual(["acme/app-1"]);
  });

  it("asks for a new Connect when the list needs one, and reads the connectors again", async () => {
    const harness = mountGitlab(CONNECTED, projectsAnswer({}));
    harness.cloudResponses.set(CHOICES_READ, () => SIGN_IN_REQUIRED);
    openPage(harness, "editor");
    const open = await changeButton();
    await settled(harness);
    const reads = servicesReads(harness);
    fireEvent.click(open);

    expect(await screen.findByText("Connect GitLab again.")).toBeTruthy();
    expect(
      within(dialog()).queryByRole("button", { name: "Retry" }),
    ).toBeNull();
    await waitFor(() => expect(servicesReads(harness)).toBe(reads + 1));
  });

  it("offers Reconnect at once when Change finds that GitLab ended the access", async () => {
    const harness = mountGitlab(CONNECTED, projectsAnswer({}));
    openPage(harness, "editor");
    const open = await changeButton();
    await settled(harness);
    harness.cloudResponses.set(CHOICES_READ, () => SIGN_IN_REQUIRED);
    harness.cloudResponses.set(SERVICES_READ, () =>
      json(200, { connectors: [gitlabService({ ...CONNECTED, ended: true })] }),
    );

    fireEvent.click(open);

    await waitFor(() =>
      expect(standingOf(connectorNamed("GitLab"))).toBe(
        "GitLab ended the access · sam-acme",
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(offeredBy(connectorNamed("GitLab"))).toContain("Reconnect");
  });

  it("asks for a new Connect when the save needs one, and reads the connectors again", async () => {
    const { harness } = await openDialog(choicesOf(1, [1]));
    harness.cloudResponses.set(SAVE, () => SIGN_IN_REQUIRED);
    await settled(harness);
    const reads = servicesReads(harness);

    fireEvent.click(button("Save 1 project"));

    expect(await screen.findByText("Connect GitLab again.")).toBeTruthy();
    await waitFor(() => expect(servicesReads(harness)).toBe(reads + 1));
  });

  it.each(["save", "list read", "left-out read"])(
    "reads the connectors again when the %s finds GitLab disconnected elsewhere",
    async (request) => {
      const harness = mountGitlab(
        CONNECTED,
        projectsAnswer({ left: { total: 1240, connected: 1000 } }),
      );
      harness.cloudResponses.set(CHOICES_READ, () =>
        json(200, choicesOf(1, [1])),
      );
      openPage(harness, "editor");
      const open = await changeButton();
      await settled(harness);
      expect(standingOf(connectorNamed("GitLab"))).toBe("Connected · sam-acme");

      const gone = () => json(404, { code: "connector_install_not_found" });
      const disconnect = () => {
        harness.cloudResponses.set(SERVICES_READ, () =>
          json(200, {
            connectors: [
              gitlabService({ tools: true, events: false, ended: false }),
            ],
          }),
        );
        harness.cloudResponses.set(PROJECTS_READ, gone);
        harness.cloudResponses.set(CHOICES_READ, gone);
        harness.cloudResponses.set(SAVE, gone);
        harness.cloudResponses.set(`GET ${LEFT_PATH}`, gone);
      };
      if (request !== "save") disconnect();
      fireEvent.click(
        request === "left-out read"
          ? screen.getByRole("button", {
              name: "Show: 240 projects not connected",
            })
          : open,
      );
      if (request === "save") {
        await screen.findByRole("radio", { name: ONLY });
        disconnect();
        fireEvent.click(button("Save 1 project"));
      }

      await waitFor(() =>
        expect(standingOf(connectorNamed("GitLab"))).toBe("Setup not finished"),
      );
    },
  );
});
