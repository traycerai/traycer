import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HOME,
  computer,
  computers,
  laptop,
  on,
  queryClient,
} from "./skill-installed-test-support";
import {
  SkillStoreShell,
  mountSkillsPage,
  openPageTab,
  unmountSkillsPage,
} from "./skill-store-test-support";

// Installed lists the computers below; the rest of the module is as it is.
vi.mock("@/components/settings/host-scope/use-host-scope", async (original) => {
  const { useHostScopeForComputers } =
    await import("./skill-installed-test-support");
  const actual = await original<Record<string, unknown>>();
  return { ...actual, useHostScopeFor: useHostScopeForComputers };
});

beforeEach(() => {
  computers.list = [];
});

afterEach(() => {
  unmountSkillsPage();
  queryClient.clear();
});

/** A computer beside the laptop, with one skill of its own. */
function another(hostId: string, name: string): void {
  computer(hostId, name, {
    providers: [on("codex", [])],
    foldersOf: () => ({ codex: [`${HOME}/.codex/skills/${hostId}`] }),
  });
}

describe("the keyboard after Back to on Installed", () => {
  it.each<{
    readonly studio: string;
    readonly status: "vanished" | "unreachable";
    readonly others: readonly string[];
    readonly lands: "the computer's picker" | "the Installed tab";
  }>([
    {
      studio: "is gone",
      status: "vanished",
      others: ["tower"],
      lands: "the computer's picker",
    },
    {
      studio: "is gone and only one computer is left",
      status: "vanished",
      others: [],
      lands: "the Installed tab",
    },
    {
      studio: "is out of reach",
      status: "unreachable",
      others: [],
      lands: "the computer's picker",
    },
  ])("is on $lands where the computer $studio", async (row) => {
    laptop();
    another("studio", "Studio");
    for (const hostId of row.others) another(hostId, hostId);
    mountSkillsPage(new SkillStoreShell(), "team", "admin");
    const user = userEvent.setup();
    await openPageTab("Installed");
    await user.click(await screen.findByTestId("settings-host-switcher"));
    await user.click(await screen.findByRole("option", { name: /Studio/ }));
    await screen.findByText("studio");

    // What becomes of Studio while another tab is open.
    await openPageTab("Shared");
    const [first, studio] = computers.list;
    const listed = computers.list.map(({ host }) => host);
    const left =
      row.status === "vanished"
        ? listed.filter((host) => host !== studio.host)
        : listed;
    first.scope = { ...first.scope, hosts: left };
    studio.scope = {
      status: row.status,
      client: null,
      activeHost: first.host,
      isViewingActive: false,
      hosts: left,
      ...(row.status === "vanished"
        ? { host: null, hostId: "studio", vanishedHostId: "studio" }
        : {}),
    };
    await openPageTab("Installed");

    await user.click(await screen.findByTestId("host-scope-return-to-active"));

    await waitFor(() => {
      expect(document.activeElement).toBe(
        row.lands === "the Installed tab"
          ? screen.getByRole("tab", { name: /^Installed/ })
          : screen.getByTestId("settings-host-switcher"),
      );
    });
    expect(screen.queryByTestId("host-scope-return-to-active")).toBeNull();
  });
});

describe("the keyboard after Retry on Installed", () => {
  it("is on the Installed tab once the read has worked, which takes Retry away", async () => {
    let codex: readonly string[] | Error = new Error("unreadable");
    computer("laptop", "Laptop", {
      providers: [on("claude-code", []), on("codex", [])],
      foldersOf: () => ({
        "claude-code": [`${HOME}/.claude/skills/review`],
        codex,
      }),
    });
    mountSkillsPage(new SkillStoreShell(), "team", "admin");
    const user = userEvent.setup();
    await openPageTab("Installed");
    const retry = await screen.findByRole("button", { name: "Retry" });

    codex = [`${HOME}/.codex/skills/deploy`];
    retry.focus();
    await user.keyboard("{Enter}");
    await screen.findByText("deploy");

    expect(retry.isConnected).toBe(false);
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: /^Installed/ }),
    );
  });
});
