/**
 * The Setup tab in Settings when its reads fail: what it keeps on screen, when
 * it says so, and what reading again does.
 */
import {
  installSandboxSetupHooks,
  state,
  versionId,
  approvedSettings,
  approvedVersionRead,
  appClientOnFakeTime,
  settle,
  requestSeconds,
  proposalBuild,
  renderSettings,
  scriptEditor,
  scriptText,
  editorView,
  typeScript,
  saveButton,
} from "./sandbox-setup-boundary-test-support";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { focusManager } from "@tanstack/react-query";

installSandboxSetupHooks();

const savedSettings = {
  ...approvedSettings,
  approved: { ...approvedSettings.approved, script: "npm ci" },
  history: [
    {
      versionId,
      approvalNumber: 3,
      approvedAt: approvedSettings.approved.approvedAt,
      approver: approvedSettings.approved.approver,
      repositories: approvedSettings.approved.repositories,
    },
  ],
};

const builtBuild = proposalBuild({
  versionId,
  os: "linux",
  turnOnCount: 4,
  state: "built",
  failureKind: null,
});

const scriptBox = () => screen.getByRole("region", { name: "Setup script" });
const refreshLine = () => within(scriptBox()).queryByRole("status");
const tryAgain = () =>
  within(scriptBox()).getByRole<HTMLButtonElement>("button", {
    name: /Try again/,
  });
const buildReads = () => state.buildListCalls.length;
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** The tab on the app's own query defaults, with every first read answered. */
async function renderTab(): Promise<void> {
  state.accountResponses.set("settings", { status: 200, body: savedSettings });
  state.accountResponses.set("version", {
    status: 200,
    body: approvedVersionRead(),
  });
  const client = appClientOnFakeTime();
  onTestFinished(() => client.clear());
  renderSettings(client);
  await settle();
}

/**
 * Builds reads have failed for 130 s. The automatic read has backed off to one
 * a minute, and the next is due about 15 s from here.
 */
async function renderStaleTab(): Promise<void> {
  state.builds = [builtBuild];
  await renderTab();
  state.buildsReply = "no-response";
  await advance(130_000);
}

describe("sandbox setup Settings when a read cannot be refreshed", () => {
  it("says nothing for two minutes of failed builds reads, then says how old the answer is until a read answers", async () => {
    state.builds = [builtBuild];
    await renderTab();
    state.buildsReply = "no-response";
    const readsBefore = buildReads();

    await advance(110_000);

    expect(buildReads()).toBeGreaterThan(readsBefore + 1);
    expect(refreshLine()).toBeNull();
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    const repositories = screen.getByRole("region", { name: "Repositories" });
    expect(within(repositories).getAllByRole("listitem")).toHaveLength(
      savedSettings.approved.repositories.length,
    );
    expect(
      within(repositories).getByRole<HTMLButtonElement>("button", {
        name: "Add repository",
      }).disabled,
    ).toBe(false);
    const editor = scriptEditor("Linux");
    expect(editorView(editor).state.readOnly).toBe(false);
    typeScript(editor, "npm ci && npm test");
    expect(saveButton().disabled).toBe(false);

    await advance(20_000);

    expect(refreshLine()?.textContent).toContain(
      "Couldn’t refresh. This is from 2m ago.",
    );
    expect(tryAgain().disabled).toBe(false);
    expect(scriptText(editor)).toBe("npm ci && npm test");

    state.buildsReply = "ok";
    await advance(60_000);

    expect(refreshLine()).toBeNull();
  });

  it("reads at once on Try again, busy until that read fails, and can be pressed again", async () => {
    await renderStaleTab();
    const before = buildReads();

    fireEvent.click(tryAgain());
    await advance(0);

    expect(buildReads()).toBe(before + 1);
    expect(tryAgain().disabled).toBe(true);

    await advance(2_000);

    expect(refreshLine()?.textContent).toContain("Still couldn’t refresh.");
    expect(tryAgain().disabled).toBe(false);
    const afterFirst = buildReads();
    fireEvent.click(tryAgain());
    await advance(0);
    expect(buildReads()).toBe(afterFirst + 1);
  });

  it("leaves Try again pressable while an automatic read runs, and a press sends its own", async () => {
    await renderStaleTab();
    state.buildsReply = "hung";
    const waiting = buildReads();
    await advance(16_000);
    expect(buildReads()).toBe(waiting + 1);
    expect(tryAgain().disabled).toBe(false);

    fireEvent.click(tryAgain());
    await advance(0);

    expect(buildReads()).toBe(waiting + 2);
    expect(tryAgain().disabled).toBe(true);
  });

  it("waits no longer for the next automatic read after a failed Try again", async () => {
    await renderStaleTab();
    const before = buildReads();

    fireEvent.click(tryAgain());

    // The press and its retry, then an automatic read 5 s after it failed.
    expect(await requestSeconds(buildReads, before, 10)).toEqual([0, 1, 6, 7]);
  });

  it("shows the same line under History", async () => {
    await renderStaleTab();
    const line = refreshLine()?.textContent;
    expect(line).toContain("Couldn’t refresh.");

    fireEvent.click(
      within(scriptBox()).getByRole("button", { name: "History" }),
    );

    expect(
      within(scriptBox()).getByRole("button", { name: "Back to script" }),
    ).toBeTruthy();
    expect(refreshLine()?.textContent).toBe(line);
  });

  it.each([400, 500])(
    "says it only on the system whose settings now fail with %i",
    async (status) => {
      state.accountResponses.set("windows-settings", {
        status: 200,
        body: savedSettings,
      });
      await renderTab();
      state.accountResponses.set("windows-settings", {
        status,
        body: { statusCode: status },
      });

      await advance(130_000);

      expect(refreshLine()).toBeNull();
      fireEvent.mouseDown(screen.getByRole("tab", { name: "Windows" }));
      expect(refreshLine()?.textContent).toContain(
        "Couldn’t refresh. This is from 2m ago.",
      );
      fireEvent.mouseDown(screen.getByRole("tab", { name: "Linux" }));
      expect(refreshLine()).toBeNull();
    },
  );

  it("says nothing after a single failed read, however old the answer gets", async () => {
    state.builds = [builtBuild];
    await renderTab();
    state.buildsReply = "no-response";
    const readsBefore = buildReads();
    await advance(7_000);
    expect(buildReads()).toBe(readsBefore + 2);

    // The person is away: the interval reads nothing while unfocused.
    act(() => focusManager.setFocused(false));
    await advance(130_000);

    expect(buildReads()).toBe(readsBefore + 2);
    expect(refreshLine()).toBeNull();
  });
});

describe("sandbox setup Settings when a read never loaded", () => {
  it("holds nothing back for an unread builds list, which History's Builds retries", async () => {
    state.buildsReply = "no-response";
    await renderTab();
    await advance(2_000);

    expect(screen.queryByText("Could not load setup.")).toBeNull();
    expect(scriptText(scriptEditor("Linux"))).toBe("npm ci");
    expect(
      within(screen.getByRole("region", { name: "Repositories" })).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(savedSettings.approved.repositories.length);

    fireEvent.click(
      within(scriptBox()).getByRole("button", { name: "History" }),
    );
    expect(
      within(scriptBox()).getByRole("button", { name: /by Owner/ }),
    ).toBeTruthy();
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    fireEvent.mouseDown(
      within(scriptBox()).getByRole("tab", { name: /^Builds/ }),
    );
    expect(within(scriptBox()).getByText("Could not load setup.")).toBeTruthy();

    state.buildsReply = "ok";
    state.builds = [builtBuild];
    fireEvent.click(within(scriptBox()).getByRole("button", { name: "Retry" }));
    await settle();

    expect(
      within(scriptBox()).getByRole("button", { name: /^Log from / }),
    ).toBeTruthy();
    expect(screen.queryByText("Could not load setup.")).toBeNull();
  });

  it.each([400, 500])(
    "keeps the tab of a system whose settings never loaded after a %i, with its Retry",
    async (status) => {
      state.accountResponses.set("windows-settings", {
        status,
        body: { statusCode: status },
      });
      await renderTab();
      await advance(2_000);

      expect(scriptText(scriptEditor("Linux"))).toBe("npm ci");
      expect(screen.queryByText("Could not load setup.")).toBeNull();
      fireEvent.mouseDown(screen.getByRole("tab", { name: "Windows" }));
      expect(
        within(scriptBox()).getByText("Could not load setup."),
      ).toBeTruthy();

      state.accountResponses.set("windows-settings", {
        status: 200,
        body: {
          ...savedSettings,
          approved: {
            ...savedSettings.approved,
            script: "choco install nodejs",
          },
        },
      });
      fireEvent.click(
        within(scriptBox()).getByRole("button", { name: "Retry" }),
      );
      await settle();

      expect(scriptText(scriptEditor("Windows"))).toBe("choco install nodejs");
      fireEvent.mouseDown(screen.getByRole("tab", { name: "Linux" }));
      expect(scriptText(scriptEditor("Linux"))).toBe("npm ci");
    },
  );
});
