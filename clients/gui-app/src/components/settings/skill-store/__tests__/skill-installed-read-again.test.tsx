import "../../../../../__tests__/test-browser-apis";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { READ_AGAIN_MS } from "../use-read-again";
import {
  HOME,
  computer,
  computers,
  on,
  type Folders,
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

const visibility = vi.spyOn(document, "visibilityState", "get");

beforeEach(() => {
  computers.list = [];
  visibility.mockReturnValue("visible");
  // The rounds and returns alone: what a read waits for is not on a clock.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
});

afterEach(() => {
  unmountSkillsPage();
  vi.useRealTimers();
  visibility.mockReset();
});

const REVIEW = `${HOME}/.claude/skills/review`;
const DEPLOY = `${HOME}/.codex/skills/deploy`;

/** Opens the tab; `reads` says of how many providers the skills are being read. */
async function openInstalled(): Promise<{
  readonly user: UserEvent;
  readonly reads: () => number;
}> {
  const { harness } = mountSkillsPage(new SkillStoreShell(), "team", "admin");
  await openPageTab("Installed");
  return {
    user: userEvent.setup(),
    reads: () =>
      harness.queryClient.isFetching({
        predicate: ({ queryKey }) => queryKey.at(-1) === "global-skills",
      }),
  };
}

async function oneRound(): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(READ_AGAIN_MS));
}

function showWindow(shown: boolean): void {
  visibility.mockReturnValue(shown ? "visible" : "hidden");
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

function focusWindow(): void {
  fireEvent(window, new Event("focus"));
}

/** How often the skills of each provider were asked for. */
function asked(
  messenger: MockHostMessenger<HostRpcRegistry>,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { params } of messenger.calls) {
    const words = JSON.stringify(params);
    for (const providerId of ["claude-code", "codex"])
      if (words.includes(`"${providerId}"`))
        counts[providerId] = (counts[providerId] ?? 0) + 1;
  }
  return counts;
}

describe("Installed while it stands open", () => {
  it("brings a skill put into a folder since, and leaves what is on screen as it is", async () => {
    let codex = [DEPLOY];
    computer("laptop", "Laptop", {
      providers: [on("claude-code", []), on("codex", [])],
      foldersOf: () => ({ "claude-code": [REVIEW], codex }),
    });
    const { user } = await openInstalled();
    await screen.findByText("deploy");
    const search = screen.getByRole("searchbox", {
      name: "Search installed skills",
    });
    await user.type(search, "e");
    const row = screen.getByText("review").closest("[role=row]");

    codex = [DEPLOY, `${HOME}/.codex/skills/release-notes`];
    await oneRound();

    await screen.findByText("release-notes");
    expect(screen.queryByText("Reading installed skills")).toBeNull();
    expect(screen.getByText("review").closest("[role=row]")).toBe(row);
    expect(search).toHaveProperty("value", "e");
    expect(document.activeElement).toBe(search);
  });

  it.each([
    { what: "had skills", before: [DEPLOY] },
    { what: "never answered", before: null },
  ])(
    "leaves the line still while it reads again what failed of a provider that $what, and takes it away once that works",
    async ({ before }) => {
      let codex: Promise<Folders> = Promise.resolve({
        codex: before ?? new Error("unreadable"),
      });
      computer("laptop", "Laptop", {
        providers: [on("claude-code", []), on("codex", [])],
        foldersOf: (_account, providerId) =>
          providerId === "codex" ? codex : { "claude-code": [REVIEW] },
      });
      const { reads } = await openInstalled();
      await screen.findByText("review");
      if (before !== null) {
        codex = Promise.resolve({ codex: new Error("unreadable") });
        await oneRound();
      }
      const line = await screen.findByText(
        /Couldn't read the skills of Codex\./,
      );
      const box = line.closest("[aria-busy]");
      const said = box?.outerHTML;
      // The rows of the last good read stay under it.
      expect(screen.queryByText("deploy") === null).toBe(before === null);

      const read = Promise.withResolvers<Folders>();
      codex = read.promise;
      await oneRound();
      await waitFor(() => expect(reads()).toBe(1));
      expect(screen.getByText(/Couldn't read the skills of Codex\./)).toBe(
        line,
      );
      expect(box?.outerHTML).toBe(said);

      read.resolve({ codex: [DEPLOY] });
      await waitFor(() => expect(line.isConnected).toBe(false));
      expect(screen.getByText("deploy")).toBeTruthy();
    },
  );

  it("reads the providers again too once those could not be read", async () => {
    let providers: ProviderCliState[] | Error = new Error("unreadable");
    computer("laptop", "Laptop", {
      providers: () => {
        if (providers instanceof Error) throw providers;
        return providers;
      },
      foldersOf: () => ({ codex: [DEPLOY] }),
    });
    await openInstalled();
    await screen.findByText(/Couldn't read the skills on /);

    providers = [on("codex", [])];
    await oneRound();

    expect(await screen.findByText("deploy")).toBeTruthy();
    expect(screen.queryByText(/Couldn't read/)).toBeNull();
  });

  it("starts no round beside one that is still under way, nor beside a Retry", async () => {
    let codex: Promise<Folders> = Promise.resolve({
      codex: new Error("unreadable"),
    });
    const messenger = computer("laptop", "Laptop", {
      providers: [on("claude-code", []), on("codex", [])],
      foldersOf: (_account, providerId) =>
        providerId === "codex" ? codex : { "claude-code": [REVIEW] },
    });
    const { user, reads } = await openInstalled();
    const retry = await screen.findByRole("button", { name: "Retry" });
    const first = asked(messenger);

    let read = Promise.withResolvers<Folders>();
    codex = read.promise;
    await oneRound();
    await oneRound();
    await oneRound();
    expect(asked(messenger)).toEqual({
      "claude-code": first["claude-code"] + 1,
      codex: first.codex + 1,
    });
    read.resolve({ codex: new Error("unreadable") });
    await waitFor(() => expect(reads()).toBe(0));

    read = Promise.withResolvers<Folders>();
    codex = read.promise;
    await user.click(retry);
    await oneRound();
    expect(asked(messenger)).toEqual({
      "claude-code": first["claude-code"] + 1,
      codex: first.codex + 2,
    });
  });

  it("rests while the window can't be seen, and reads at once when it can", async () => {
    let codex = [DEPLOY];
    const messenger = computer("laptop", "Laptop", {
      providers: [on("codex", [])],
      foldersOf: () => ({ codex }),
    });
    await openInstalled();
    await screen.findByText("deploy");
    const first = asked(messenger);

    showWindow(false);
    await oneRound();
    await oneRound();
    expect(asked(messenger)).toEqual(first);

    codex = [DEPLOY, `${HOME}/.codex/skills/lint`];
    showWindow(true);
    expect(await screen.findByText("lint")).toBeTruthy();
  });

  it("reads at once when the window gains focus, though it was in view all along", async () => {
    let codex = [DEPLOY];
    computer("laptop", "Laptop", {
      providers: [on("codex", [])],
      foldersOf: () => ({ codex }),
    });
    await openInstalled();
    await screen.findByText("deploy");

    codex = [DEPLOY, `${HOME}/.codex/skills/lint`];
    focusWindow();
    expect(await screen.findByText("lint")).toBeTruthy();
  });

  it("reads once for a window that comes into view and gains focus together, and once more for the next return", async () => {
    let read = Promise.withResolvers<Folders>();
    let codex: Promise<Folders> = Promise.resolve({ codex: [DEPLOY] });
    const messenger = computer("laptop", "Laptop", {
      providers: [on("codex", [])],
      foldersOf: () => codex,
    });
    const { reads } = await openInstalled();
    await screen.findByText("deploy");
    const first = asked(messenger);

    showWindow(false);
    codex = read.promise;
    showWindow(true);
    await waitFor(() => expect(reads()).toBe(1));
    focusWindow();
    read.resolve({ codex: [DEPLOY, `${HOME}/.codex/skills/lint`] });
    await screen.findByText("lint");
    expect(reads()).toBe(0);
    expect(asked(messenger)).toEqual({ codex: first.codex + 1 });

    read = Promise.withResolvers<Folders>();
    codex = read.promise;
    vi.setSystemTime(Date.now() + 5_000);
    focusWindow();
    await waitFor(() =>
      expect(asked(messenger)).toEqual({ codex: first.codex + 2 }),
    );
  });

  it("reads once more after a round that was under way as the window came back", async () => {
    let codex: Promise<Folders> = Promise.resolve({ codex: [DEPLOY] });
    const messenger = computer("laptop", "Laptop", {
      providers: [on("codex", [])],
      foldersOf: () => codex,
    });
    const { reads } = await openInstalled();
    await screen.findByText("deploy");
    const first = asked(messenger);

    // It looked into the folder before "lint" was there.
    const before = Promise.withResolvers<Folders>();
    codex = before.promise;
    await oneRound();
    await waitFor(() => expect(reads()).toBe(1));
    codex = Promise.resolve({ codex: [DEPLOY, `${HOME}/.codex/skills/lint`] });
    focusWindow();
    before.resolve({ codex: [DEPLOY] });

    expect(await screen.findByText("lint")).toBeTruthy();
    expect(asked(messenger)).toEqual({ codex: first.codex + 2 });
  });

  it("reads no more after a round if the person who came back has hidden the window again", async () => {
    let codex: Promise<Folders> = Promise.resolve({ codex: [DEPLOY] });
    const messenger = computer("laptop", "Laptop", {
      providers: [on("codex", [])],
      foldersOf: () => codex,
    });
    const { reads } = await openInstalled();
    await screen.findByText("deploy");
    const first = asked(messenger);

    const before = Promise.withResolvers<Folders>();
    codex = before.promise;
    await oneRound();
    await waitFor(() => expect(reads()).toBe(1));
    focusWindow();
    showWindow(false);
    before.resolve({ codex: [DEPLOY, `${HOME}/.codex/skills/lint`] });
    await screen.findByText("lint");
    await oneRound();
    expect(asked(messenger)).toEqual({ codex: first.codex + 1 });
  });

  it("rests while the computer can't be reached", async () => {
    const messenger = computer("laptop", "Laptop", {
      providers: [on("codex", [])],
      foldersOf: () => ({ codex: [DEPLOY] }),
    });
    const { user } = await openInstalled();
    await screen.findByText("deploy");
    const [laptop] = computers.list;
    laptop.scope = { ...laptop.scope, status: "unreachable" };
    // The page takes note of it as it is drawn anew.
    await user.type(
      screen.getByRole("searchbox", { name: "Search installed skills" }),
      "d",
    );
    await screen.findByTestId("host-scope-unreachable");
    const first = asked(messenger);

    await oneRound();
    expect(asked(messenger)).toEqual(first);
  });

  it("asks a computer nothing more once another one or another tab is open", async () => {
    const laptop = computer("laptop", "Laptop", {
      providers: [on("codex", [])],
      foldersOf: () => ({ codex: [DEPLOY] }),
    });
    const studio = computer("studio", "Studio", {
      providers: [on("codex", [])],
      foldersOf: () => ({ codex: [`${HOME}/.codex/skills/lint`] }),
    });
    const { user } = await openInstalled();
    await screen.findByText("deploy");
    await user.click(screen.getByTestId("settings-host-switcher"));
    await user.click(await screen.findByRole("option", { name: /Studio/ }));
    await screen.findByText("lint");
    const left = asked(laptop);
    const first = asked(studio);

    await oneRound();
    await waitFor(() =>
      expect(asked(studio)).toEqual({ codex: first.codex + 1 }),
    );
    expect(asked(laptop)).toEqual(left);

    await openPageTab("Shared");
    await oneRound();
    expect(asked(studio)).toEqual({ codex: first.codex + 1 });
  });
});
