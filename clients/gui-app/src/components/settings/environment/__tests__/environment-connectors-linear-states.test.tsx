import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import { tabNavigationController } from "@/lib/tab-navigation";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import {
  ADMIN_NEEDED,
  CONNECTED,
  LATER,
  mountLinearRow,
  prepareLinearPage,
  rowSays,
  type LinearState,
  type Viewer,
} from "./environment-connectors-linear-support";
import {
  connectorNamed,
  connectorsNamed,
  listedConnectors,
  offeredBy,
  rowButton,
  waitForOffer,
} from "./connector-list-test-support";

interface Case {
  readonly state: string;
  readonly linear: LinearState;
  readonly viewer: Viewer;
  readonly line: string;
  readonly offers: readonly string[];
}

const WAITING_MINE: LinearState = {
  ...ADMIN_NEEDED,
  wait: { expiresAt: LATER, mine: true },
};
const WAITING_THEIRS: LinearState = {
  ...ADMIN_NEEDED,
  wait: { expiresAt: LATER, mine: false },
};
const LAPSED: LinearState = {
  ...ADMIN_NEEDED,
  wait: { expiresAt: "2001-01-01T00:00:00.000Z", mine: true },
};
const PERSON_ENDED: LinearState = {
  ...ADMIN_NEEDED,
  status: "connected",
  reason: "linear_person_ended",
};
const REVOKED: LinearState = {
  ...ADMIN_NEEDED,
  status: "disconnected",
  reason: "credential_revoked",
};
const REFUSED: LinearState = { ...REVOKED, reason: "sign_in_refused" };
const NO_TEAMS: LinearState = { ...CONNECTED, reason: "linear_no_teams" };
const WITH_TOOLS = { tools: true } as const;

const BOTS_NEED = "Bots need a Linear admin · Acme";
const NEEDS = "Needs a Linear admin · Acme";
const WAITING = "Waiting for a Linear admin · Acme";
const AGAIN = "Needs approval again · Acme";
const NO_TEAMS_LINE = "Connected · Acme · No Linear teams yet";
const NO_BOTS = "Connected · Acme · No bots yet";
const ENDS_TEAM = "Disconnect for Acme";

const CASES: readonly Case[] = [
  {
    state: "an admin is needed",
    linear: ADMIN_NEEDED,
    viewer: "personal",
    line: BOTS_NEED,
    offers: ["Copy link for an admin", "Disconnect"],
  },
  {
    state: "an admin is needed, tools on",
    linear: { ...ADMIN_NEEDED, ...WITH_TOOLS },
    viewer: "personal",
    line: BOTS_NEED,
    offers: ["Copy link for an admin", "Tools", "Disconnect"],
  },
  {
    state: "an admin is needed",
    linear: ADMIN_NEEDED,
    viewer: "team",
    line: NEEDS,
    offers: ["Copy link for an admin", "Cancel"],
  },
  {
    state: "the copied link's time is over",
    linear: LAPSED,
    viewer: "team",
    line: NEEDS,
    offers: ["Copy link for an admin", "Cancel"],
  },
  {
    state: "my link waits, tools on",
    linear: { ...WAITING_MINE, ...WITH_TOOLS },
    viewer: "personal",
    line: WAITING,
    offers: ["Copy link", "Cancel", "Tools"],
  },
  {
    state: "my link waits",
    linear: WAITING_MINE,
    viewer: "team",
    line: WAITING,
    offers: ["Copy link", "Cancel"],
  },
  {
    state: "somebody else's link waits",
    linear: WAITING_THEIRS,
    viewer: "personal",
    line: WAITING,
    offers: ["Cancel"],
  },
  {
    state: "somebody else's link waits",
    linear: WAITING_THEIRS,
    viewer: "team",
    line: WAITING,
    offers: ["Cancel"],
  },
  {
    state: "the person's approval ended",
    linear: PERSON_ENDED,
    viewer: "personal",
    line: AGAIN,
    offers: ["Reconnect", "Disconnect"],
  },
  {
    state: "the credential was revoked",
    linear: REVOKED,
    viewer: "personal",
    line: AGAIN,
    offers: ["Reconnect", "Disconnect"],
  },
  {
    state: "the credential was revoked",
    linear: REVOKED,
    viewer: "team",
    line: AGAIN,
    offers: ["Reconnect", ENDS_TEAM],
  },
  {
    state: "a sign-in was refused",
    linear: REFUSED,
    viewer: "personal",
    line: AGAIN,
    offers: ["Reconnect", "Disconnect"],
  },
  {
    state: "a sign-in was refused",
    linear: REFUSED,
    viewer: "team",
    line: AGAIN,
    offers: ["Reconnect", ENDS_TEAM],
  },
  {
    state: "no team can be read",
    linear: NO_TEAMS,
    viewer: "personal",
    line: NO_TEAMS_LINE,
    offers: ["Open Linear", "Tools", "Disconnect"],
  },
  {
    state: "no team can be read",
    linear: NO_TEAMS,
    viewer: "team",
    line: NO_TEAMS_LINE,
    offers: ["Open Linear", "Tools", ENDS_TEAM],
  },
  {
    state: "no bot can be asked",
    linear: CONNECTED,
    viewer: "personal",
    line: NO_BOTS,
    offers: ["New bot", "Tools", "Disconnect"],
  },
  {
    state: "no bot can be asked",
    linear: CONNECTED,
    viewer: "team",
    line: NO_BOTS,
    offers: ["New bot", "Tools", ENDS_TEAM],
  },
  // Who can't change connectors is offered nothing that writes.
  {
    state: "an admin is needed",
    linear: ADMIN_NEEDED,
    viewer: "team viewer",
    line: NEEDS,
    offers: [],
  },
  {
    state: "a link waits",
    linear: WAITING_MINE,
    viewer: "team viewer",
    line: WAITING,
    offers: [],
  },
  {
    state: "the credential was revoked",
    linear: REVOKED,
    viewer: "team viewer",
    line: AGAIN,
    offers: [],
  },
  {
    state: "no team can be read",
    linear: NO_TEAMS,
    viewer: "team viewer",
    line: NO_TEAMS_LINE,
    offers: ["Tools"],
  },
  {
    state: "no bot can be asked",
    linear: CONNECTED,
    viewer: "team viewer",
    line: NO_BOTS,
    offers: ["Tools"],
  },
];

const UNSET = { bots: [], unnamed: { kind: "none", canChange: true } } as const;

describe("Linear's row in each state", () => {
  it.each(CASES)(
    "$viewer, $state: says so, offers its own, and is found by its workspace",
    async ({ linear, viewer, line, offers }) => {
      await mountLinearRow(viewer, { state: linear, ...UNSET }, line);

      await waitForOffer(() =>
        expect(offeredBy(connectorNamed("Linear"))).toEqual(offers),
      );
      expect(listedConnectors().rows).toEqual(["Linear"]);
      expect(listedConnectors().tiles).not.toContain("Linear");

      const search = screen.getByRole("searchbox", {
        name: "Search connectors",
      });
      fireEvent.change(search, { target: { value: "no such thing" } });
      expect(connectorsNamed("Linear")).toHaveLength(0);
      fireEvent.change(search, { target: { value: "acme" } });
      expect(connectorsNamed("Linear")).toHaveLength(1);
    },
  );
});

describe("New bot on Linear's row", () => {
  afterEach(() => {
    setSystemTabModalApi(null);
    useNewConversationModalOpenStore.getState().close();
    useEpicCanvasStore.getState().closeTabsForEpics(["task-open"]);
  });

  it.each([
    { from: "the task that is open", taskOpen: true, home: "hidden" },
    { from: "Home, with no task open", taskOpen: false, home: "shown" },
    {
      from: "the start page, with no Home tab",
      taskOpen: false,
      home: "hidden",
    },
  ] as const)("leaves Settings for $from", async ({ taskOpen, home }) => {
    useLayoutStore.getState().setRegionValues("homeTab", { shown: home });
    const close = vi.fn();
    setSystemTabModalApi({
      ...systemTabModalApiFixture(() => undefined),
      close,
      active: { kind: "settings", section: "mcp-servers" },
    });
    const tabId = taskOpen
      ? useEpicCanvasStore
          .getState()
          .openEpicTabInBackground("task-open", undefined)
      : null;
    if (tabId !== null) useEpicCanvasStore.getState().setActiveTab(tabId);
    const mounted = prepareLinearPage("team", { state: CONNECTED, ...UNSET });
    const router = createRouter({
      routeTree: createRootRoute({ component: () => mounted.page }),
      history: createMemoryHistory({ initialEntries: ["/settings"] }),
    });
    await router.load();
    // The app marks this once its window's tabs are back.
    tabNavigationController.setHydrationReady(true, router.navigate, false);
    render(<RouterProvider router={router} />, {
      wrapper: mounted.harness.Wrapper,
    });
    await rowSays(NO_BOTS);

    const button = rowButton(connectorNamed("Linear"), "New bot");
    if (button === undefined) throw new Error("The row has no New bot.");
    fireEvent.click(button);

    expect(close).toHaveBeenCalledTimes(1);
    const landing = home === "shown" ? "/home" : "/";
    await vi.waitFor(() =>
      expect(router.state.location.pathname).toBe(
        tabId === null ? landing : `/epics/task-open/${tabId}`,
      ),
    );
    expect(useNewConversationModalOpenStore.getState().request).toEqual(
      tabId === null
        ? null
        : {
            epicId: "task-open",
            tabId,
            placement: null,
            parentId: null,
            hostId: null,
          },
    );
  });
});
