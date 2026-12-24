import { vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { EnvironmentSidebarGroupTop } from "@/components/settings/environment/environment-sidebar-switcher";
import { EnvironmentsPage } from "@/components/settings/environments/environments-page";
import {
  useHostScope,
  usePersonalHostScope,
} from "@/components/settings/host-scope/use-host-scope";
import { SettingsPanelForSection } from "@/components/settings/settings-modal-content";
import {
  answerHostList,
  listNoPersonalEnvironment,
  registerSweepHarness,
  settle,
  sweepTree,
} from "./settings-cloud-sweep-support";

// Two computers of the account that are away, with no status of their own and
// not named by Personal's host list: neither has answered since the app opened.
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const away = (hostId: string, name: string) =>
    hostScopeOptionFixture({
      hostId,
      name,
      isLocalMachine: false,
      isActive: false,
      connectable: false,
      health: {
        state: "offline",
        label: "Offline",
        detail: null,
        tone: "idle",
      },
    });
  const options = hostOptionsFixture({
    hosts: [away("away-x", "Away X"), away("away-y", "Away Y")],
  });
  return { useHostOptions: () => options };
});
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (original) => ({
  ...(await original<typeof import("@/hooks/chats/use-cloud-chat-queries")>()),
  useCloudChatViewerId: () => "user-me",
}));

/** What the Hosts rail is given: the page's host scope. */
function HostsRail(): ReactNode {
  const scope = useHostScope();
  return createElement(
    "ul",
    { "aria-label": "Hosts" },
    scope.hosts.map((host) =>
      createElement("li", { key: host.hostId }, host.name),
    ),
  );
}

function Window(): ReactNode {
  return createElement(
    "div",
    null,
    createElement(EnvironmentSidebarGroupTop, {
      label: "Environment",
      globalScope: usePersonalHostScope(),
      mode: {
        kind: "modal",
        activeSection: "host",
        onSelect: () => undefined,
      },
      variant: "rail",
    }),
    createElement(EnvironmentsPage),
    createElement(HostsRail),
    createElement(SettingsPanelForSection, { section: "host" }),
  );
}

registerSweepHarness("phone");
afterEach(cleanup);

describe("Settings served by Traycer cloud, with no computer running Personal", () => {
  it("opens on the first away computer: the rail, the closed label, the offline notice and the open list", async () => {
    answerHostList(() => []);
    render(sweepTree(createElement(Window)));
    await settle();

    expect(
      within(screen.getByRole("list", { name: "Hosts" })).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(1);
    expect(screen.getByRole("list", { name: "Hosts" }).textContent).toBe(
      "Away X",
    );
    expect(
      screen.getByTestId("environment-picker-trigger").textContent,
    ).toContain("Away X");
    expect(
      screen.getByText(
        "Can't reach Away X. Everything here needs a connection.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("No hosts to show")).toBeNull();

    expect(screen.getByTestId("environments-row-personal")).toBeTruthy();
    expect(screen.getByTestId("environments-row-local-away-x")).toBeTruthy();
    expect(screen.getByTestId("environments-row-local-away-y")).toBeTruthy();
  });

  it("shows the failed line, and the rows once Try again re-reads the list", async () => {
    let failing = true;
    answerHostList(() => {
      if (failing) throw new Error("The host list could not be read.");
      return [];
    });
    render(sweepTree(createElement(Window)));
    await settle();
    // The window waits rather than open on Personal or on a computer.
    expect(
      screen
        .getByTestId("environment-picker-trigger")
        .getAttribute("aria-label"),
    ).toBe("Choose settings");

    expect(
      screen.getByTestId("environments-computers-failed").textContent,
    ).toContain("Couldn't load your hosts");
    expect(screen.queryByTestId("environments-row-local-away-x")).toBeNull();

    failing = false;
    await userEvent.click(screen.getByTestId("environments-computers-retry"));
    await settle();

    expect(screen.queryByTestId("environments-computers-failed")).toBeNull();
    expect(screen.getByTestId("environments-row-local-away-x")).toBeTruthy();
    expect(screen.getByTestId("environments-row-local-away-y")).toBeTruthy();
    expect(
      screen.getByTestId("environment-picker-trigger").textContent,
    ).toContain("Away X");
  });

  it("opens on the first away computer for an account that has never used Personal", async () => {
    listNoPersonalEnvironment();
    answerHostList(() => []);
    render(sweepTree(createElement(Window)));
    await settle();

    expect(
      screen.getByTestId("environment-picker-trigger").textContent,
    ).toContain("Away X");
    expect(screen.getByRole("list", { name: "Hosts" }).textContent).toBe(
      "Away X",
    );
    expect(screen.queryByText("Couldn't load your hosts")).toBeNull();
    expect(screen.queryByTestId("environments-computers-failed")).toBeNull();
  });
});
