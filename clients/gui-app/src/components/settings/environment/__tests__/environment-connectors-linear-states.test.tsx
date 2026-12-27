import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readDraftIdFromPath } from "@/lib/routes";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import { tabNavigationController } from "@/lib/tab-navigation";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  LINEAR_ADMIN_NEEDED,
  LINEAR_ASKED_MINE,
  LINEAR_ASKED_THEIRS,
  LINEAR_CONNECTED,
  LINEAR_NO_TEAMS,
  LINEAR_PERSON_ENDED,
  LINEAR_REVOKED,
  LINEAR_SIGN_IN_REFUSED,
  type LinearState,
} from "@traycer/protocol/environment/__fixtures__/linear-service-fixture";
import {
  mountLinearRow,
  prepareLinearPage,
  rowSays,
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

const LAPSED: LinearState = {
  ...LINEAR_ADMIN_NEEDED,
  wait: { expiresAt: "2001-01-01T00:00:00.000Z", mine: true },
};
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
    linear: LINEAR_ADMIN_NEEDED,
    viewer: "personal",
    line: BOTS_NEED,
    offers: ["Copy link for an admin", "Reconnect", "Disconnect"],
  },
  {
    state: "an admin is needed, tools on",
    linear: { ...LINEAR_ADMIN_NEEDED, ...WITH_TOOLS },
    viewer: "personal",
    line: BOTS_NEED,
    offers: ["Copy link for an admin", "Tools", "Reconnect", "Disconnect"],
  },
  {
    state: "an admin is needed",
    linear: LINEAR_ADMIN_NEEDED,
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
    linear: { ...LINEAR_ASKED_MINE, ...WITH_TOOLS },
    viewer: "personal",
    line: WAITING,
    offers: ["Copy link", "Cancel", "Tools", "Reconnect"],
  },
  {
    state: "my link waits",
    linear: LINEAR_ASKED_MINE,
    viewer: "team",
    line: WAITING,
    offers: ["Copy link", "Cancel"],
  },
  {
    state: "somebody else's link waits",
    linear: LINEAR_ASKED_THEIRS,
    viewer: "personal",
    line: WAITING,
    offers: ["Cancel", "Reconnect"],
  },
  {
    state: "somebody else's link waits",
    linear: LINEAR_ASKED_THEIRS,
    viewer: "team",
    line: WAITING,
    offers: ["Cancel"],
  },
  {
    state: "the person's approval ended",
    linear: LINEAR_PERSON_ENDED,
    viewer: "personal",
    line: AGAIN,
    offers: ["Reconnect", "Disconnect"],
  },
  {
    state: "the person's approval ended",
    linear: LINEAR_PERSON_ENDED,
    viewer: "team",
    line: AGAIN,
    offers: ["Reconnect", ENDS_TEAM],
  },
  {
    state: "the credential was revoked",
    linear: LINEAR_REVOKED,
    viewer: "personal",
    line: AGAIN,
    offers: ["Reconnect", "Disconnect"],
  },
  {
    state: "the credential was revoked",
    linear: LINEAR_REVOKED,
    viewer: "team",
    line: AGAIN,
    offers: ["Reconnect", ENDS_TEAM],
  },
  {
    state: "a sign-in was refused",
    linear: LINEAR_SIGN_IN_REFUSED,
    viewer: "personal",
    line: AGAIN,
    offers: ["Reconnect", "Disconnect"],
  },
  {
    state: "a sign-in was refused",
    linear: LINEAR_SIGN_IN_REFUSED,
    viewer: "team",
    line: AGAIN,
    offers: ["Reconnect", ENDS_TEAM],
  },
  {
    state: "no team can be read",
    linear: LINEAR_NO_TEAMS,
    viewer: "personal",
    line: NO_TEAMS_LINE,
    offers: ["Open Linear", "Tools", "Disconnect"],
  },
  {
    state: "no team can be read",
    linear: LINEAR_NO_TEAMS,
    viewer: "team",
    line: NO_TEAMS_LINE,
    offers: ["Open Linear", "Tools", ENDS_TEAM],
  },
  {
    state: "no bot can be asked",
    linear: LINEAR_CONNECTED,
    viewer: "personal",
    line: NO_BOTS,
    offers: ["New bot", "New bot", "Tools", "Disconnect"],
  },
  {
    state: "no bot can be asked",
    linear: LINEAR_CONNECTED,
    viewer: "team",
    line: NO_BOTS,
    offers: ["New bot", "New bot", "Tools", ENDS_TEAM],
  },
  // Who can't change connectors is offered nothing that writes.
  {
    state: "an admin is needed",
    linear: LINEAR_ADMIN_NEEDED,
    viewer: "team viewer",
    line: NEEDS,
    offers: [],
  },
  {
    state: "a link waits",
    linear: LINEAR_ASKED_MINE,
    viewer: "team viewer",
    line: WAITING,
    offers: [],
  },
  {
    state: "the credential was revoked",
    linear: LINEAR_REVOKED,
    viewer: "team viewer",
    line: AGAIN,
    offers: [],
  },
  {
    state: "no team can be read",
    linear: LINEAR_NO_TEAMS,
    viewer: "team viewer",
    line: NO_TEAMS_LINE,
    offers: ["Tools"],
  },
  {
    state: "no bot can be asked",
    linear: LINEAR_CONNECTED,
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

describe("Open Linear on Linear's row", () => {
  it.each(["personal", "team"] as const)(
    "%s: opens the workspace's page of apps",
    async (viewer) => {
      const mounted = await mountLinearRow(
        viewer,
        { state: LINEAR_NO_TEAMS, ...UNSET },
        NO_TEAMS_LINE,
      );
      const opened = vi.spyOn(mounted.harness.runnerHost, "openExternalLink");

      const button = rowButton(connectorNamed("Linear"), "Open Linear");
      if (button === undefined) throw new Error("The row has no Open Linear.");
      fireEvent.click(button);

      await waitFor(() =>
        expect(opened.mock.calls).toEqual([
          ["https://linear.app/acme/settings/applications"],
        ]),
      );
    },
  );
});

describe("New bot on Linear's row", () => {
  const prefilled: JsonContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "Add yourself to Linear, in Acme." }],
      },
    ],
  };
  const occupied: JsonContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "Keep this draft" }],
      },
    ],
  };

  afterEach(() => {
    setSystemTabModalApi(null);
    useNewConversationModalOpenStore.getState().close();
    useNewConversationModalStore.setState({ draftPatchesByEpicId: {} });
    useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
    useEpicCanvasStore.getState().closeTabsForEpics(["task-open"]);
  });

  it.each([
    { from: "the task that is open", taskOpen: true },
    {
      from: "the start page",
      taskOpen: false,
    },
  ] as const)("leaves Settings for $from", async ({ taskOpen }) => {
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
    const mounted = prepareLinearPage("team", {
      state: LINEAR_CONNECTED,
      ...UNSET,
    });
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
    if (tabId === null) {
      await vi.waitFor(() =>
        expect(readDraftIdFromPath(router.state.location.pathname)).not.toBe(
          null,
        ),
      );
      const draftId = readDraftIdFromPath(router.state.location.pathname);
      if (draftId === null)
        throw new Error("Starting a Linear bot did not open a draft.");
      const draft = useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === draftId);
      expect(draft?.content).toEqual(prefilled);
      expect(draft?.selection).toEqual({
        from: 1,
        to: "Add yourself to Linear, in Acme.".length + 1,
      });
    } else {
      await vi.waitFor(() =>
        expect(router.state.location.pathname).toBe(
          `/epics/task-open/${tabId}`,
        ),
      );
    }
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

  it.each([
    { state: "empty", existing: null, expected: prefilled },
    { state: "occupied", existing: occupied, expected: occupied },
  ])(
    "prefills Linear's $state modal without changing its routing",
    async ({ existing, expected }) => {
      const close = vi.fn();
      setSystemTabModalApi({
        ...systemTabModalApiFixture(() => undefined),
        close,
        active: { kind: "settings", section: "mcp-servers" },
      });
      const tabId = useEpicCanvasStore
        .getState()
        .openEpicTabInBackground("task-open", undefined);
      useEpicCanvasStore.getState().setActiveTab(tabId);
      const mounted = prepareLinearPage("team", {
        state: LINEAR_CONNECTED,
        ...UNSET,
      });
      const router = createRouter({
        routeTree: createRootRoute({ component: () => mounted.page }),
        history: createMemoryHistory({ initialEntries: ["/settings"] }),
      });
      await router.load();
      tabNavigationController.setHydrationReady(true, router.navigate, false);
      render(<RouterProvider router={router} />, {
        wrapper: mounted.harness.Wrapper,
      });
      await rowSays(NO_BOTS);
      if (existing !== null) {
        useNewConversationModalStore
          .getState()
          .setContent("task-open", existing);
        expect(
          useNewConversationModalStore.getState().draftPatchesByEpicId[
            "task-open"
          ]?.content,
        ).toEqual(existing);
      }

      const button = rowButton(connectorNamed("Linear"), "New bot");
      if (button === undefined) throw new Error("The row has no New bot.");
      fireEvent.click(button);

      await waitFor(() =>
        expect(
          useNewConversationModalStore.getState().draftPatchesByEpicId[
            "task-open"
          ]?.content,
        ).toEqual(expected),
      );
      if (existing === null)
        expect(
          useNewConversationModalStore.getState().draftPatchesByEpicId[
            "task-open"
          ]?.selection,
        ).toEqual({
          from: 1,
          to: "Add yourself to Linear, in Acme.".length + 1,
        });
      expect(close).toHaveBeenCalledTimes(1);
      expect(useNewConversationModalOpenStore.getState().request).toEqual({
        epicId: "task-open",
        tabId,
        placement: null,
        parentId: null,
        hostId: null,
      });
    },
  );
});
