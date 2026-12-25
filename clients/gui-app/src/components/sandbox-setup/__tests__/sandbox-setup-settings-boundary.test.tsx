/**
 * What Settings draws of a sandbox setup, all but its repositories.
 */
import {
  installSandboxSetupHooks,
  state,
  versionId,
  settings,
  approvedSettings,
  isWindowsRequest,
  notifyCallListeners,
  makeCloud,
  makeAuth,
  queryClient,
  settingsTree,
  renderSettings,
  type PlatformLabel,
  scriptEditor,
  editorView,
  scriptText,
  typeScript,
  saveButton,
  openMenu,
  closeMenu,
  menuItems,
  notifyInline,
  refetchAndRender,
  callsReach,
  cacheReaches,
  renderStampedProposal,
  openSavedSetup,
  failedSavedSetup,
  contentProposal,
  proposalBuild,
  approvedVersionRead,
  appClientOnFakeTime,
  settle,
  failedPollAndRetry,
  requestSeconds,
  runClockUntil,
  failVersionPollsUntilShown,
} from "./sandbox-setup-boundary-test-support";
import {
  environmentId,
  SettingsPage,
} from "./sandbox-setup-settings-page-test-support";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
  queryOptions,
} from "@tanstack/react-query";
import {
  type SandboxSetupBuild,
  type SandboxSetupBuildLogPage,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { sandboxSetupProposalStamp } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import { createAppQueryClient } from "@/lib/query-client";
import { formatCredits } from "@/lib/sandboxes/sandbox-pricing";

function selectOs(label: PlatformLabel): void {
  fireEvent.mouseDown(screen.getByRole("tab", { name: label }), { button: 0 });
}

function imageStatus(): string {
  return screen.getByTestId("sandbox-setup-image-status").textContent;
}

function buildRows(): HTMLElement[] {
  return within(screen.getByRole("region", { name: "Builds" })).getAllByRole(
    "listitem",
  );
}

function buildRow(text: string): HTMLElement {
  const row = within(screen.getByRole("region", { name: "Builds" }))
    .getByText(text)
    .closest("li");
  if (row === null) throw new Error("Build row is missing");
  return row;
}

function openBuildMenu(row: HTMLElement): HTMLElement {
  return openMenu(
    within(row).getByRole("button", { name: /^Actions for the / }),
  );
}

function buildMenuItems(row: HTMLElement): string[] {
  const menu = openBuildMenu(row);
  const items = menuItems(menu);
  closeMenu(menu);
  return items;
}

function openScriptMenu(label: PlatformLabel): HTMLElement {
  return openMenu(
    screen.getByRole("button", { name: `More for the ${label} script` }),
  );
}

/** Opens the log of the one build listed, once its row is. */
async function openOnlyBuildLog(): Promise<void> {
  const menu = openMenu(
    await screen.findByRole("button", { name: /^Actions for the / }),
  );
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Open log" }));
}

function setupBuild(input: {
  readonly buildId: string;
  readonly versionId: string;
  readonly os: SandboxSetupBuild["os"];
  readonly buildNumber: number;
  readonly approvalNumber: number;
}): Exclude<SandboxSetupBuild, { state: "failed" }> {
  return {
    buildId: input.buildId,
    versionId: input.versionId,
    buildNumber: input.buildNumber,
    reason: "rebuild",
    os: input.os,
    turnOnCount: 4,
    approvalNumber: input.approvalNumber,
    state: "built",
    startedAt: 1_795_824_000_000,
    endedAt: 1_795_824_000_000,
    imageCreatedAt: 1_795_824_000_000,
    failedStep: null,
    failureKind: null,
    costMillicredits: 0,
    payer: null,
    stage: null,
  };
}

installSandboxSetupHooks();

describe("sandbox setup Settings boundary", () => {
  it("opens a replaced row's log at the end and reaches the start by scrolling", async () => {
    const build = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "failed",
      failureKind: "replaced",
    });
    state.builds = [build];
    state.logPages.set(null, {
      text: "end\n",
      before: "older/page",
      detail: "Recorded failure detail",
    });
    state.logPages.set("older/page", {
      text: "start\n",
      before: null,
      detail: null,
    });
    renderSettings(queryClient());

    expect(await screen.findByText("Replaced")).toBeTruthy();
    const menu = openBuildMenu(buildRow("Replaced"));
    expect(menuItems(menu)).toEqual(["Open log"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Open log" }));
    expect(await screen.findByText("end")).toBeTruthy();
    expect(screen.getByText("Recorded failure detail")).toBeTruthy();
    const scroll = screen.getByRole("region", { name: "Open log" });
    scroll.focus();
    expect(document.activeElement).toBe(scroll);
    fireEvent.keyDown(scroll, { key: "PageUp" });
    expect(await within(scroll).findByText("start")).toBeTruthy();
    expect(scroll.textContent).toContain("start\nend\n");
    fireEvent.keyDown(scroll, { key: "PageUp" });
    expect(state.logReads).toEqual([
      { environmentId, buildId: build.buildId, before: null },
      { environmentId, buildId: build.buildId, before: "older/page" },
    ]);
  });

  it("keeps a refreshed tail over an old chain read and drops its cursor", async () => {
    const build = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "failed",
      failureKind: "replaced",
    });
    state.builds = [build];
    state.logPages.set(null, {
      text: "initial tail\n",
      before: null,
      detail: null,
    });
    const client = queryClient();
    renderSettings(client);
    expect(await screen.findByText("Replaced")).toBeTruthy();
    await openOnlyBuildLog();
    expect(await screen.findByText("initial tail")).toBeTruthy();

    const logQuery = client
      .getQueryCache()
      .findAll()
      .find((query) => query.queryKey[0] === "sandbox-setup-build-log");
    if (logQuery === undefined)
      throw new Error("Build log query was not cached");
    client.setQueryData(logQuery.queryKey, {
      pages: [
        {
          text: "old chain page\n",
          before: "older-chain-page",
          detail: null,
          index: 1,
        },
      ],
      pageParams: [{ index: 1, before: "old-chain-cursor" }],
    });
    expect(await screen.findByText("old chain page")).toBeTruthy();

    const tailPage = Promise.withResolvers<SandboxSetupBuildLogPage>();
    const oldPage = Promise.withResolvers<SandboxSetupBuildLogPage>();
    const oldPageReadFinished = Promise.withResolvers<void>();
    const tailReadStarted = Promise.withResolvers<void>();
    const oldReadStarted = Promise.withResolvers<void>();
    state.logReadGates.set(null, () => {
      tailReadStarted.resolve();
      return tailPage.promise.then((value) => ({ kind: "ok", value }));
    });
    state.logReadGates.set("old-chain-cursor", () => {
      oldReadStarted.resolve();
      return oldPage.promise.then((value) => {
        oldPageReadFinished.resolve();
        return { kind: "ok", value };
      });
    });

    const scroll = screen.getByRole("region", { name: "Open log" });
    fireEvent.scroll(scroll, { target: { scrollTop: 1 } });
    await tailReadStarted.promise;
    const oldChainRefetch = client.refetchQueries({
      queryKey: logQuery.queryKey,
      exact: true,
    });
    await oldReadStarted.promise;
    const cursorWrites = vi.spyOn(Map.prototype, "set");
    onTestFinished(() => cursorWrites.mockRestore());

    tailPage.resolve({ text: "fresh tail page\n", before: null, detail: null });
    await waitFor(() =>
      expect(client.getQueryData(logQuery.queryKey)).toEqual({
        pages: [
          {
            text: "fresh tail page\n",
            before: null,
            detail: null,
            index: 0,
          },
        ],
        pageParams: [{ index: 0, before: null }],
      }),
    );

    await act(async () => {
      oldPage.resolve({
        text: "late old page\n",
        before: "late-old-cursor",
        detail: null,
      });
      await oldPage.promise;
      await oldPageReadFinished.promise;
    });
    await oldChainRefetch;
    expect(client.getQueryData(logQuery.queryKey)).toEqual({
      pages: [
        {
          text: "fresh tail page\n",
          before: null,
          detail: null,
          index: 0,
        },
      ],
      pageParams: [{ index: 0, before: null }],
    });
    expect(
      cursorWrites.mock.calls.some(
        ([key, value]) => key === 1 && value === "old-chain-cursor",
      ),
    ).toBe(false);
  });

  it("keeps an 8 MiB log line bounded while Open log can still reach its start", async () => {
    // The server page is two 256 KiB pieces. An 8,700,001-byte line is many
    // of those pages. The view keeps four. jsdom does not lay the pane out, so
    // the region reports the height a real overflow pane has for this line.
    const pieceBytes = 256 * 1024;
    const pageBytes = pieceBytes * 2;
    const lineBytes = 8_700_001;
    const startMark = "LINE-START-";
    const endMark = "-LINE-END";
    const line =
      startMark +
      "x".repeat(lineBytes - startMark.length - endMark.length) +
      endMark;
    const chunks: string[] = [];
    for (let offset = 0; offset < line.length; offset += pageBytes) {
      chunks.push(line.slice(offset, offset + pageBytes));
    }
    const newest = chunks.length - 1;
    const pages = chunks.map((text, index) => ({
      text,
      key: index === newest ? null : `log-page-${index}`,
      before: index === 0 ? null : `log-page-${index - 1}`,
    }));
    for (const page of pages.toReversed()) {
      state.logPages.set(page.key, {
        text: page.text,
        before: page.before,
        detail: null,
      });
    }
    const build = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "failed",
      failureKind: "script",
    });
    state.builds = [build];
    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.getAttribute("aria-label") === "Open log" ? 4_000 : 0;
      });
    try {
      renderSettings(queryClient());

      await openOnlyBuildLog();
      const scroll = await screen.findByRole("region", { name: "Open log" });
      const bounded = (): void => {
        expect(
          scroll.querySelectorAll("[data-log-page]").length,
        ).toBeLessThanOrEqual(4);
        expect(scroll.textContent.length).toBeLessThan(lineBytes);
      };
      await waitFor(() => {
        expect(scroll.textContent.includes(endMark)).toBe(true);
      });
      bounded();
      expect(scroll.textContent.includes(startMark)).toBe(false);
      // The pane opens at the end. Older text loads from the top, then PageUp.
      expect(scroll.scrollTop).toBeGreaterThan(0);
      scroll.focus();
      const shownPages = (): string =>
        Array.from(scroll.querySelectorAll("[data-log-page]"), (page) =>
          page.getAttribute("data-log-page"),
        ).join(",");
      let steps = 0;
      while (!scroll.textContent.includes(startMark)) {
        steps += 1;
        if (steps > chunks.length) {
          throw new Error(
            `Open log did not reach the start of the line (pages ${shownPages()})`,
          );
        }
        const shown = shownPages();
        if (scroll.scrollTop > 0) {
          scroll.scrollTop = 0;
          fireEvent.scroll(scroll);
        } else {
          fireEvent.keyDown(scroll, { key: "PageUp" });
        }
        await waitFor(() => {
          expect(shownPages()).not.toBe(shown);
        });
        bounded();
      }
      expect(scroll.textContent.includes(startMark)).toBe(true);
      bounded();
    } finally {
      scrollHeight.mockRestore();
    }
  });

  it("uses closed failure kinds for Fix and Replaced in mixed history", async () => {
    state.fixOpenerAvailable = true;
    const failures = ["script", "platform", "stopped", "replaced"] as const;
    const failed = failures.map((failureKind, index) =>
      proposalBuild({
        versionId:
          index === 0
            ? versionId
            : `55555555-5555-4555-8555-55555555555${index}`,
        os: "linux",
        turnOnCount: 4,
        state: "failed",
        failureKind,
      }),
    );
    const previous = proposalBuild({
      versionId: "55555555-5555-4555-8555-555555555559",
      os: "linux",
      turnOnCount: 4,
      state: "built",
      failureKind: null,
    });
    state.builds = [...failed, previous];
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...approvedSettings,
        history: state.builds.map((build, index) => ({
          ...approvedSettings.approved,
          versionId: build.versionId,
          approver: {
            ...approvedSettings.approved.approver,
            displayName: `approver-${index}`,
          },
        })),
      },
    });
    renderSettings(queryClient());
    await screen.findByRole("region", { name: "Builds" });
    for (const [index, build] of state.builds.entries()) {
      const row = buildRow(`Linux · by approver-${index}`);
      const items = buildMenuItems(row);
      expect(items).toContain("Open log");
      expect(items.includes("Fix with an agent")).toBe(
        build.failureKind === "script",
      );
      expect(within(row).queryByText("Replaced") !== null).toBe(
        build.failureKind === "replaced",
      );
    }
  });

  it("shows five builds, then five more for each press of Show older until none are left", async () => {
    // Listed oldest first, so the order on screen is the list's own.
    state.builds = Array.from({ length: 12 }, (_, index) => ({
      ...proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "built",
        failureKind: null,
      }),
      buildId: `build-${index}`,
      endedAt: index + 1,
      costMillicredits: (index + 1) * 1000,
    }));
    renderSettings(queryClient());
    const builds = within(
      await screen.findByRole("region", { name: "Builds" }),
    );
    const rowMenus = () =>
      builds.getAllByRole("button", { name: /^Actions for the / });
    expect(rowMenus()).toHaveLength(5);

    fireEvent.click(builds.getByRole("button", { name: "Show older" }));
    expect(
      builds.getAllByText(/ credits$/).map((cost) => cost.textContent),
    ).toEqual(
      [12, 11, 10, 9, 8, 7, 6, 5, 4, 3].map(
        (credits) => `${formatCredits(credits * 1000)} credits`,
      ),
    );

    fireEvent.click(builds.getByRole("button", { name: "Show older" }));
    expect(rowMenus()).toHaveLength(12);
    expect(builds.queryByRole("button", { name: "Show older" })).toBeNull();
  });

  it("announces a build outcome from its dot only when the row does not show it as text", async () => {
    state.builds = (
      [
        { state: "failed", failureKind: "script", endedAt: 3 },
        { state: "built", failureKind: null, endedAt: 2 },
        { state: "failed", failureKind: "stopped", endedAt: 1 },
      ] as const
    ).map(({ endedAt, ...outcome }) => ({
      ...proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 4,
        ...outcome,
      }),
      endedAt,
    }));
    renderSettings(queryClient());
    await screen.findByRole("region", { name: "Builds" });
    const [failed, built, stopped] = buildRows();

    expect(within(built).getByRole("img", { name: "Built" })).toBeTruthy();
    expect(within(built).queryByText("Built")).toBeNull();
    expect(within(stopped).getByRole("img", { name: "Stopped" })).toBeTruthy();
    expect(within(stopped).queryByText("Stopped")).toBeNull();
    expect(within(failed).getByText("Failed")).toBeTruthy();
    expect(within(failed).queryByRole("img")).toBeNull();
  });

  it("says Queued in a queued build's row only while the build has no time to show", async () => {
    const queued = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "queued",
      failureKind: null,
    });
    state.builds = [
      { ...queued, buildId: "timed" },
      { ...queued, buildId: "untimed", startedAt: null, endedAt: null },
    ];
    renderSettings(queryClient());
    await screen.findByRole("region", { name: "Builds" });
    const [untimed, timed] = buildRows();

    expect(within(untimed).getByText("Queued")).toBeTruthy();
    expect(within(untimed).queryByRole("img")).toBeNull();
    expect(within(timed).queryByText("Queued")).toBeNull();
    expect(within(timed).getByRole("img", { name: "Queued" })).toBeTruthy();
  });

  it("keeps an open log open when a newer build pushes its row out of the shown rows", async () => {
    const build = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "built",
      failureKind: null,
    });
    const buildEndedAt = (at: number) => ({
      ...build,
      buildId: `build-${at}`,
      endedAt: at,
    });
    state.builds = [5, 4, 3, 2, 1].map(buildEndedAt);
    state.logPages.set(null, {
      text: "the oldest build's log\n",
      before: null,
      detail: null,
    });
    const client = queryClient();
    renderSettings(client);
    await screen.findByRole("region", { name: "Builds" });
    const oldest = buildRows()[4];
    fireEvent.click(
      within(openBuildMenu(oldest)).getByRole("menuitem", { name: "Open log" }),
    );
    expect(await screen.findByText("the oldest build's log")).toBeTruthy();

    state.builds = [buildEndedAt(6), ...state.builds];
    await refetchAndRender(client, {
      queryKey: sandboxSetupQueryKeys.environment(state.userId, environmentId),
    });

    expect(oldest.isConnected).toBe(false);
    expect(
      within(screen.getByRole("dialog")).getByText("the oldest build's log"),
    ).toBeTruthy();
    expect(state.logReads).toEqual([
      { environmentId, buildId: "build-1", before: null },
    ]);
  });

  it("uses the newest build across the Builds list and the stamped card", async () => {
    state.fixOpenerAvailable = true;
    const olderFailure = {
      ...proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "failed",
        failureKind: "script",
      }),
      buildNumber: 4,
      endedAt: 1,
    };
    const newestBuild = {
      ...proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 5,
        state: "built",
        failureKind: null,
      }),
      endedAt: 2,
    };
    state.builds = [newestBuild, olderFailure];
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...approvedSettings,
        setup: { enabled: true, turnOnCount: 5 },
        history: [approvedSettings.approved],
      },
    });
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...approvedVersionRead(),
        setup: { enabled: true, turnOnCount: 5 },
      },
    });
    const client = queryClient();
    renderSettings(client);
    renderStampedProposal(client);

    await screen.findByRole("button", { name: /Image ready/ });
    const card = await openSavedSetup();
    expect(
      within(card).queryByRole("button", { name: "Fix with an agent" }),
    ).toBeNull();

    const rows = buildRows();
    if (rows.length < 2) throw new Error("Expected the earlier build row");
    expect(buildMenuItems(rows[1])).toEqual(["Open log"]);
    client.clear();
  });

  it("shows a pre-flip script failure in the card and Settings at the next count", async () => {
    state.fixOpenerAvailable = true;
    const failed = proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "failed",
      failureKind: "script",
    });
    const repository = { owner: "acme", repo: "widget" };
    state.builds = [failed];
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...approvedVersionRead(),
        setup: { enabled: true, turnOnCount: 5 },
      },
    });
    const settingsAtNextCount = {
      ...approvedSettings,
      setup: { enabled: true, turnOnCount: 5 },
      approved: { ...approvedSettings.approved, repositories: [repository] },
      history: [{ ...approvedSettings.approved, repositories: [repository] }],
    };
    const cloud = makeCloud();
    state.auth = makeAuth({
      ...cloud,
      transport: (request) => {
        if (new URL(request.url).pathname.split("/").at(-1) !== "settings")
          return cloud.transport(request);
        state.accountCalls.push({
          operation: "settings",
          method: request.method,
          body: request.body,
        });
        notifyCallListeners();
        if (isWindowsRequest(request))
          return Promise.resolve({
            status: 404,
            text: JSON.stringify({
              statusCode: 404,
              error: "Not Found",
              message: "Route POST:/api/v3/sandbox-setup/settings not found",
            }),
          });
        return Promise.resolve({
          status: 200,
          text: JSON.stringify(settingsAtNextCount),
        });
      },
    });
    const client = queryClient();
    renderSettings(client);
    renderStampedProposal(client);

    await screen.findByRole("region", { name: "Builds" });
    expect(
      client.getQueryData(
        sandboxSetupQueryKeys.settings(state.auth, "setup-user", {
          environmentId,
          os: "linux",
        }),
      ),
    ).toMatchObject({
      setup: { enabled: true, turnOnCount: 5 },
      approved: { versionId, repositories: [repository] },
      running: null,
    });
    expect(
      client.getQueryData(
        sandboxSetupQueryKeys.builds(state.auth, "setup-user", environmentId),
      ),
    ).toEqual([failed]);
    const proposalCard = await failedSavedSetup();
    expect(
      await within(proposalCard).findByRole("button", { name: "Open log" }),
    ).toBeTruthy();
    expect(within(proposalCard).getByText("Image did not build")).toBeTruthy();
    expect(
      within(proposalCard).getByRole("button", { name: "Rebuild" }),
    ).toBeTruthy();
    expect(buildMenuItems(buildRows()[0])).toContain("Fix with an agent");
    const repositories = screen.getByRole("region", { name: "Repositories" });
    expect(within(repositories).getByText("acme/widget")).toBeTruthy();
    expect(within(repositories).getByText("Build failed")).toBeTruthy();
    client.clear();
  });

  const currentScript = "echo current";

  const editedScript = "echo new version";

  const winningVersionId = "66666666-6666-4666-8666-666666666666";

  const approvedScript = {
    ...approvedSettings.approved,
    script: currentScript,
  };

  function versionReadNeedingSecrets(readVersionId: string, script: string) {
    const read = approvedVersionRead();
    return {
      ...read,
      version: {
        ...read.version,
        versionId: readVersionId,
        content: { ...read.version.content, script, needsSecrets: true },
      },
    };
  }

  /**
   * Opens Settings on an approved script, types an edit and sets up what the
   * server answers once it is saved: `winningScript` as the approved one.
   */
  async function editApprovedScript(
    client: QueryClient,
    reply: {
      readonly status: number;
      readonly body: unknown;
      readonly winningScript: string;
    },
  ): Promise<HTMLElement> {
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, approved: approvedScript },
    });
    state.accountResponses.set("version", {
      status: 200,
      body: versionReadNeedingSecrets(versionId, currentScript),
    });
    state.accountResponses.set("edit", reply);
    renderSettings(client);

    await screen.findByRole("region", { name: "Setup" });
    const editor = scriptEditor("Linux");
    expect(scriptText(editor)).toBe(currentScript);
    expect(saveButton().disabled).toBe(true);
    typeScript(editor, editedScript);
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...approvedSettings,
        approved: {
          ...approvedScript,
          versionId: winningVersionId,
          script: reply.winningScript,
        },
      },
    });
    state.accountResponses.set("version", {
      status: 200,
      body: versionReadNeedingSecrets(winningVersionId, reply.winningScript),
    });
    return editor;
  }

  const editRequests = () =>
    state.accountCalls.filter(({ operation }) => operation === "edit");

  const editRequest = {
    operation: "edit",
    method: "POST",
    body: {
      environmentId,
      os: "linux",
      turnOnCount: 4,
      baseVersionId: versionId,
      script: editedScript,
      needsSecrets: true,
    },
  };

  it("sends one edit of the approved script for two presses of Save", async () => {
    const editor = await editApprovedScript(queryClient(), {
      status: 200,
      body: {
        environmentId,
        os: "linux",
        versionId: winningVersionId,
        turnOnCount: 4,
        approvalNumber: 4,
      },
      winningScript: editedScript,
    });
    const save = saveButton();

    act(() => {
      fireEvent.click(save);
      fireEvent.click(save);
    });
    expect(save.getAttribute("aria-busy")).toBe("true");
    await waitFor(() => expect(save.getAttribute("aria-busy")).toBe("false"));

    expect(editRequests()).toEqual([editRequest]);
    expect(scriptText(editor)).toBe(editedScript);
    expect(save.disabled).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("refuses to save a stale edit until Discard and reload shows the new approved script", async () => {
    const winningScript = "echo approved by someone else";
    const editor = await editApprovedScript(queryClient(), {
      status: 409,
      body: { code: "setup_out_of_date" },
      winningScript,
    });
    const save = saveButton();

    fireEvent.click(save);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not save setup.",
    );
    expect(scriptText(editor)).toBe(editedScript);
    expect(screen.getByText("Setup changed")).toBeTruthy();
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(editRequests()).toEqual([editRequest]);

    fireEvent.click(screen.getByRole("button", { name: "Discard and reload" }));

    await waitFor(() => expect(scriptText(editor)).toBe(winningScript));
    expect(screen.queryByText("Setup changed")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Discard and reload" }),
    ).toBeNull();
    typeScript(editor, "echo mine again");
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    expect(screen.queryByText("Setup changed")).toBeNull();
  });

  it("refuses to save an unsaved script once a settings read shows a newer approved version", async () => {
    const client = queryClient();
    const editor = await editApprovedScript(client, {
      status: 409,
      body: { code: "setup_out_of_date" },
      winningScript: "echo approved by someone else",
    });
    const winningVersionKey = sandboxSetupQueryKeys.version(
      state.auth,
      "setup-user",
      environmentId,
      winningVersionId,
    );
    const answered = cacheReaches(
      client,
      () => client.getQueryState(winningVersionKey)?.status === "success",
    );

    await refetchAndRender(client, {
      queryKey: sandboxSetupQueryKeys.settings(state.auth, "setup-user", {
        environmentId,
        os: "linux",
      }),
      exact: true,
    });
    await act(() => answered);

    expect(screen.getByText("Setup changed")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Discard and reload" }),
    ).toBeTruthy();
    expect(scriptText(editor)).toBe(editedScript);
    const save = saveButton();
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(editRequests()).toEqual([]);
  });

  it("keeps Save disabled until the version read says whether the script needs secrets", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, approved: approvedScript },
    });
    state.heldOperations.add("version");
    const requested = callsReach(() =>
      state.accountCalls.some(({ operation }) => operation === "version"),
    );
    renderSettings(queryClient());
    await screen.findByRole("region", { name: "Setup" });
    await requested;

    typeScript(scriptEditor("Linux"), editedScript);
    expect(saveButton().disabled).toBe(true);

    for (const resolve of state.heldVersionResolvers)
      resolve({
        status: 200,
        text: JSON.stringify(
          versionReadNeedingSecrets(versionId, currentScript),
        ),
      });
    await waitFor(() => expect(saveButton().disabled).toBe(false));
  });

  it("shows a failed version read beside the script, and offers Save for the typed edit after Retry", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, approved: approvedScript },
    });
    state.accountResponses.set("version", {
      status: 500,
      body: { statusCode: 500 },
    });
    renderSettings(queryClient());
    const box = within(
      await screen.findByRole("region", { name: "Setup script" }),
    );
    typeScript(scriptEditor("Linux"), editedScript);

    expect((await box.findByRole("alert")).textContent).toBe(
      "Could not load setup.",
    );
    expect(saveButton().disabled).toBe(true);

    state.accountResponses.set("version", {
      status: 200,
      body: versionReadNeedingSecrets(versionId, currentScript),
    });
    fireEvent.click(box.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(saveButton().disabled).toBe(false));
    expect(box.queryByRole("alert")).toBeNull();
    expect(scriptText(scriptEditor("Linux"))).toBe(editedScript);
  });

  it("keeps a draft across OS tabs and a hidden section, until the page that holds it goes", async () => {
    const editable = { ...approvedSettings, approved: approvedScript };
    state.accountResponses.set("settings", { status: 200, body: editable });
    state.accountResponses.set("version", {
      status: 200,
      body: versionReadNeedingSecrets(versionId, currentScript),
    });
    const client = queryClient();
    const view = renderSettings(client);
    await screen.findByRole("tab", { name: "Windows" });
    typeScript(scriptEditor("Linux"), editedScript);

    selectOs("Windows");
    expect(scriptText(scriptEditor("Windows"))).toBe(currentScript);
    selectOs("Linux");
    expect(scriptText(scriptEditor("Linux"))).toBe(editedScript);

    view.rerender(settingsTree(client, false, "page"));
    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
    view.rerender(settingsTree(client, true, "page"));
    expect(scriptText(scriptEditor("Linux"))).toBe(editedScript);
    await waitFor(() => expect(saveButton().disabled).toBe(false));

    view.rerender(settingsTree(client, true, "another page"));
    await screen.findByRole("region", { name: "Setup" });
    expect(scriptText(scriptEditor("Linux"))).toBe(currentScript);
    expect(saveButton().disabled).toBe(true);
    client.clear();
  });

  it("shows a viewer the script read only, with only Open log on a build", async () => {
    state.fixOpenerAvailable = true;
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...approvedSettings,
        canEdit: false,
        approved: approvedScript,
      },
    });
    state.builds = [
      proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "failed",
        failureKind: "script",
      }),
      setupBuild({
        buildId: "linux-earlier",
        versionId: "55555555-5555-4555-8555-555555555555",
        os: "linux",
        buildNumber: 3,
        approvalNumber: 2,
      }),
    ];
    renderSettings(queryClient());
    await screen.findByRole("region", { name: "Builds" });

    const editor = scriptEditor("Linux");
    expect(scriptText(editor)).toBe(currentScript);
    expect(editor.getAttribute("contenteditable")).toBe("false");
    expect(editorView(editor).state.readOnly).toBe(true);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "More for the Linux script" }),
    ).toBeNull();
    expect(screen.getByText(/Only editors can change it\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Members" })).toBeTruthy();
    expect(buildRows().map(buildMenuItems)).toEqual([
      ["Open log"],
      ["Open log"],
    ]);
  });

  it("marks only the system with an approved setup, and tells a viewer given no script that only editors can see it", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, canEdit: false },
    });
    state.accountResponses.set("windows-settings", {
      status: 200,
      body: { ...approvedSettings, canEdit: false, approved: null },
    });
    renderSettings(queryClient());

    expect(
      await screen.findByText("Only editors can see the script."),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    const windowsTab = await screen.findByRole("tab", { name: "Windows" });
    const linuxTab = screen.getByRole("tab", { name: "Linux" });
    expect(linuxTab.querySelector("[aria-hidden]")).not.toBeNull();
    expect(windowsTab.querySelector("[aria-hidden]")).toBeNull();
  });

  it.each([
    { who: "an editor", canEdit: true },
    { who: "a viewer", canEdit: false },
  ])(
    "offers Set up with an agent on a system with no script to $who only if they can edit",
    async ({ canEdit }) => {
      state.accountResponses.set("settings", {
        status: 200,
        body: { ...approvedSettings, canEdit, approved: null },
      });
      render(
        <QueryClientProvider client={queryClient()}>
          <SettingsPage
            shown
            onNewTask={{ linux: () => undefined, windows: null }}
          />
        </QueryClientProvider>,
      );

      expect(
        await screen.findByText(
          "Linux sandboxes start blank until an agent sets them up.",
        ),
      ).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Set up with an agent" }) !== null,
      ).toBe(canEdit);
    },
  );

  it("lists a repository once across states, ignoring case, and keeps its written casing", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...settings,
        waiting: [],
        waitingRepositories: [{ owner: "acme", repo: "widget" }],
        running: {
          versionId,
          approvalNumber: 3,
          buildNumber: 5,
          heldLock: null,
          repositories: [{ owner: "Acme", repo: "Widget" }],
        },
      },
    });
    renderSettings(queryClient());

    const name = await screen.findByText("Acme/Widget");
    const row = name.closest("li");
    if (row === null) throw new Error("Repository row is missing");
    expect(within(row).getByText("Included")).toBeTruthy();
    expect(within(row).queryByText("Waiting")).toBeNull();
    expect(screen.queryAllByText(/^acme\/widget$/i)).toHaveLength(1);
  });

  it("hides an uncoded old Settings route 404", async () => {
    state.accountResponses.set("settings", {
      status: 404,
      body: {
        statusCode: 404,
        error: "Not Found",
        message: "Route POST:/api/v3/sandbox-setup/settings not found",
      },
    });
    const client = queryClient();
    renderSettings(client);

    await refetchAndRender(client, {
      queryKey: sandboxSetupQueryKeys.environment("setup-user", environmentId),
      type: "active",
    });

    for (const os of ["linux", "windows"] as const)
      expect(
        client.getQueryData(
          sandboxSetupQueryKeys.settings(state.auth, "setup-user", {
            environmentId,
            os,
          }),
        ),
      ).toBeNull();
    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["500", { status: 500, body: { statusCode: 500 } }],
    ["offline", null],
  ] as const)(
    "shows a Settings service error for %s only once setup has answered on",
    async (_label, response) => {
      const failChecks = () => {
        if (response !== null) state.accountResponses.set("settings", response);
        state.offline = response === null;
      };
      failChecks();
      const client = queryClient();
      const linuxSettings = sandboxSetupQueryKeys.settings(
        state.auth,
        "setup-user",
        { environmentId, os: "linux" },
      );
      const failed = cacheReaches(
        client,
        () => client.getQueryState(linuxSettings)?.status === "error",
      );
      renderSettings(client);
      await act(() => failed);
      const environment = {
        queryKey: sandboxSetupQueryKeys.environment(
          "setup-user",
          environmentId,
        ),
        type: "active",
      } as const;
      await refetchAndRender(client, environment);

      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();

      state.offline = false;
      state.accountResponses.delete("settings");
      await refetchAndRender(client, environment);
      expect(await screen.findByRole("region", { name: "Setup" })).toBeTruthy();

      failChecks();
      await refetchAndRender(client, environment);
      expect(screen.getByText("Could not load setup.")).toBeTruthy();
    },
  );

  it("reads Settings again on focus but never on an interval after a no-route answer", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    });
    state.accountResponses.set("settings", {
      status: 404,
      body: {
        statusCode: 404,
        error: "Not Found",
        message: "Route POST:/api/v3/sandbox-setup/settings not found",
      },
    });
    const client = createAppQueryClient();
    renderSettings(client);
    const settingsReads = () =>
      state.accountCalls.filter(({ operation }) => operation === "settings")
        .length;
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(settingsReads()).toBe(2);
    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(settingsReads()).toBe(2);

    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(settingsReads()).toBe(4);
    expect(state.buildListCalls).toEqual([]);
    client.clear();
  });

  it("reads an off Settings answer again every minute", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    });
    const client = createAppQueryClient();
    const buildsKey = sandboxSetupQueryKeys.builds(
      state.auth,
      "setup-user",
      environmentId,
    );
    const buildsLoaded = cacheReaches(client, () =>
      Array.isArray(client.getQueryData(buildsKey)),
    );
    notifyInline();
    renderSettings(client);
    const settingsReads = () =>
      state.accountCalls.filter(({ operation }) => operation === "settings")
        .length;
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(settingsReads()).toBe(2);
    await act(() => buildsLoaded);
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();

    state.accountResponses.set("settings", {
      status: 200,
      body: { ...settings, setup: { enabled: false, turnOnCount: 4 } },
    });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(settingsReads()).toBe(3);
    expect(
      client.getQueryData(
        sandboxSetupQueryKeys.settings(state.auth, "setup-user", {
          environmentId,
          os: "linux",
        }),
      ),
    ).toMatchObject({ setup: { enabled: false, turnOnCount: 4 } });
    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();

    state.accountResponses.set("settings", {
      status: 200,
      body: { ...approvedSettings, setup: { enabled: true, turnOnCount: 5 } },
    });
    const onRead = callsReach(() => settingsReads() >= 4);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    await act(() => onRead);
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(settingsReads()).toBe(4);
    expect(
      client.getQueryData(
        sandboxSetupQueryKeys.settings(state.auth, "setup-user", {
          environmentId,
          os: "linux",
        }),
      ),
    ).toMatchObject({ setup: { enabled: true, turnOnCount: 5 } });
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();
    expect(state.buildListCalls.length).toBeGreaterThan(0);
    client.clear();
  });

  it("keeps an uncoded Settings route 404 hidden when the builds read has a cached error", async () => {
    const auth = makeAuth(makeCloud());
    state.auth = auth;
    state.accountResponses.set("settings", {
      status: 404,
      body: {
        statusCode: 404,
        error: "Not Found",
        message: "Route POST:/api/v3/sandbox-setup/settings not found",
      },
    });
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          gcTime: Number.POSITIVE_INFINITY,
          staleTime: Number.POSITIVE_INFINITY,
        },
      },
    });
    const buildsKey = sandboxSetupQueryKeys.builds(
      auth,
      "setup-user",
      environmentId,
    );
    await expect(
      client.fetchQuery(
        queryOptions({
          queryKey: buildsKey,
          queryFn: () =>
            Promise.reject(new Error("cached build request failure")),
        }),
      ),
    ).rejects.toThrow("cached build request failure");

    renderSettings(client);
    await refetchAndRender(client, {
      queryKey: sandboxSetupQueryKeys.environment("setup-user", environmentId),
      type: "active",
    });

    for (const os of ["linux", "windows"] as const)
      expect(
        client.getQueryData(
          sandboxSetupQueryKeys.settings(auth, "setup-user", {
            environmentId,
            os,
          }),
        ),
      ).toBeNull();
    expect(client.getQueryState(buildsKey)?.status).toBe("error");
    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps a disabled setup hidden when its builds read has a cached error", async () => {
    const auth = makeAuth(makeCloud());
    state.auth = auth;
    const client = queryClient();
    const settingsDisabled = {
      ...settings,
      setup: { enabled: false, turnOnCount: 4 },
    };
    for (const os of ["linux", "windows"] as const) {
      client.setQueryData(
        sandboxSetupQueryKeys.settings(auth, "setup-user", {
          environmentId,
          os,
        }),
        settingsDisabled,
      );
    }
    await expect(
      client.fetchQuery({
        queryKey: sandboxSetupQueryKeys.builds(
          auth,
          "setup-user",
          environmentId,
        ),
        queryFn: () =>
          Promise.reject(new Error("cached build request failure")),
      }),
    ).rejects.toThrow("cached build request failure");

    renderSettings(client);

    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps a switched-off setup hidden when a later poll fails", async () => {
    const disabledSetup = {
      ...settings,
      setup: { enabled: false, turnOnCount: 4 },
    };
    state.accountResponses.set("settings", {
      status: 200,
      body: disabledSetup,
    });
    const client = queryClient();
    const settingsKeys = (["linux", "windows"] as const).map((os) =>
      sandboxSetupQueryKeys.settings(state.auth, "setup-user", {
        environmentId,
        os,
      }),
    );
    const answered = cacheReaches(client, () =>
      settingsKeys.every(
        (key) => client.getQueryState(key)?.status === "success",
      ),
    );
    renderSettings(client);
    await act(() => answered);
    for (const key of settingsKeys)
      expect(client.getQueryData(key)).toEqual(disabledSetup);

    state.accountResponses.set("settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    await refetchAndRender(client, {
      queryKey: sandboxSetupQueryKeys.environment("setup-user", environmentId),
      type: "active",
    });

    for (const key of settingsKeys)
      expect(client.getQueryState(key)?.status).toBe("error");
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
  });

  it("stops drawing Settings that answered on, reading nothing, once setup reads are disabled, and draws them again once they return", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    const client = queryClient();
    const tree = () => settingsTree(client, true, "page");
    const view = render(tree());
    expect(await screen.findByRole("region", { name: "Setup" })).toBeTruthy();

    state.signedIn = false;
    view.rerender(tree());

    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
    expect(client.isFetching({ queryKey: ["sandbox-setup"] })).toBe(0);

    state.signedIn = true;
    view.rerender(tree());
    expect(await screen.findByRole("region", { name: "Setup" })).toBeTruthy();
    client.clear();
  });

  it("keeps a coded version 404 private in the Review dialog", async () => {
    state.accountResponses.set("version", {
      status: 404,
      body: {
        code: "setup_version_unavailable",
        privateDetail: "private setup script",
      },
    });
    const client = queryClient();
    renderSettings(client);
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));

    expect(await screen.findByRole("dialog")).toBeTruthy();
    const versionQueryKey = sandboxSetupQueryKeys.version(
      state.auth,
      "setup-user",
      environmentId,
      versionId,
    );
    await refetchAndRender(client, {
      queryKey: versionQueryKey,
      exact: true,
      type: "active",
    });
    expect(client.getQueryData(versionQueryKey)).toBeNull();
    expect(screen.queryByText("private setup script")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("uses the earlier image when a stopped rebuild is followed by Setup turning on again", async () => {
    const stoppedRebuild = {
      ...proposalBuild({
        versionId,
        os: "linux",
        turnOnCount: 4,
        state: "failed",
        failureKind: "stopped",
      }),
      buildNumber: 3,
    };
    const linuxRunning = setupBuild({
      buildId: "linux-running-image",
      versionId,
      os: "linux",
      buildNumber: 2,
      approvalNumber: 3,
    });
    const windowsRunning = setupBuild({
      buildId: "windows-running-image",
      versionId,
      os: "windows",
      buildNumber: 2,
      approvalNumber: 3,
    });
    state.builds = [stoppedRebuild, linuxRunning, windowsRunning];
    state.accountResponses.set("version", {
      status: 200,
      body: {
        ...approvedVersionRead(),
        setup: { enabled: true, turnOnCount: 5 },
      },
    });
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...approvedSettings,
        setup: { enabled: true, turnOnCount: 5 },
        approved: { ...approvedSettings.approved, approvalNumber: 3 },
        running: {
          versionId,
          approvalNumber: 3,
          buildNumber: 2,
          heldLock: null,
          repositories: sandboxSetupProposalStamp.repositories,
        },
      },
    });
    const client = queryClient();
    const settingsKey = (os: "linux" | "windows") =>
      sandboxSetupQueryKeys.settings(state.auth, "setup-user", {
        environmentId,
        os,
      });
    const loaded = cacheReaches(
      client,
      () =>
        Array.isArray(
          client.getQueryData(
            sandboxSetupQueryKeys.builds(
              state.auth,
              "setup-user",
              environmentId,
            ),
          ),
        ) &&
        client.getQueryData(settingsKey("linux")) !== undefined &&
        client.getQueryData(settingsKey("windows")) !== undefined &&
        client.getQueryData(
          sandboxSetupQueryKeys.version(
            state.auth,
            "setup-user",
            sandboxSetupProposalStamp.environmentId,
            sandboxSetupProposalStamp.versionId,
          ),
        ) !== undefined,
    );
    notifyInline();
    renderSettings(client);
    renderStampedProposal(client);
    await act(() => loaded);

    for (const os of ["Linux", "Windows"] as const) {
      selectOs(os);
      expect(imageStatus()).toMatch(/^Image ready · built /);
      // The stamped card and the selected tab's status line.
      expect(screen.getAllByText("Image ready")).toHaveLength(2);
    }
    expect(screen.queryByText("Building")).toBeNull();
    client.clear();
  });

  it("reviews and discards the exact waiting version from Settings", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: {
        setup: { enabled: true, turnOnCount: 4 },
        version: {
          versionId,
          os: "linux",
          state: "sent",
          current: true,
          replaced: false,
          sender: null,
          approver: null,
          discarder: null,
          baseVersionId: null,
          sourceHostId: null,
          author: {
            userId: "22222222-2222-4222-8222-222222222222",
            displayName: "Owner",
          },
          proposalRepositories: [{ owner: "org", repo: "private-project" }],
          baseScript: null,
          content: {
            script: "npm ci",
            needsSecrets: false,
            repositories: [{ owner: "org", repo: "private-project" }],
            repositoryVersions: [],
            card: {
              summary: "Install the project",
              installed: [],
              checks: [],
              toCommit: [],
              updates: [],
              downloadUrls: [],
            },
          },
        },
      },
    });
    state.accountResponses.set("discard", {
      status: 200,
      body: { versionId, state: "discarded" },
    });
    renderSettings(queryClient());

    const versionRead = callsReach(() =>
      state.accountCalls.some((call) => call.operation === "version"),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    await act(() => versionRead);
    expect(state.accountCalls).toContainEqual({
      operation: "version",
      method: "POST",
      body: { environmentId, versionId },
    });
    expect(await screen.findByText("Setup for private-project")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await screen.findAllByRole("button", { name: "Review" });

    expect(state.accountCalls).toContainEqual({
      operation: "discard",
      method: "POST",
      body: {
        environmentId,
        versionId,
        turnOnCount: 4,
        expectedState: "sent",
      },
    });
  });

  it("closes an open review, reading nothing, once setup reads are disabled", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: contentProposal("sent"),
    });
    const client = queryClient();
    const tree = () => settingsTree(client, true, "page");
    const view = render(tree());
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/^Setup for /)).toBeTruthy();

    state.signedIn = false;
    view.rerender(tree());

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(/^Setup for /)).toBeNull();
    expect(client.isFetching({ queryKey: ["sandbox-setup"] })).toBe(0);
    client.clear();
  });

  it("keeps Settings and its waiting review when an erased account leaves no author or approver", async () => {
    const approved = {
      versionId: "55555555-5555-4555-8555-555555555555",
      approvalNumber: 3,
      approvedAt: "2026-11-28T00:00:00.000Z",
      approver: null,
      repositories: [{ owner: "org", repo: "private-project" }],
    };
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...settings,
        waiting: [{ ...settings.waiting[0], author: null }],
        approved: { ...approved, script: "npm ci" },
        history: [approved],
      },
    });
    renderSettings(queryClient());

    // The configured response answers both OS reads, so each OS lists the row.
    const rows = await screen.findAllByText(/^Add org\/private-project/);
    expect(rows.map((row) => row.textContent)).toEqual([
      "Add org/private-project",
      "Add org/private-project",
    ]);
    expect(screen.getAllByRole("button", { name: "Review" })).toHaveLength(
      rows.length,
    );
    for (const os of ["Linux", "Windows"] as const) {
      selectOs(os);
      const menu = openScriptMenu(os);
      expect(
        within(menu).getByRole("menuitem", { name: /Rebuild image/ }),
      ).toBeTruthy();
      closeMenu(menu);
    }
  });

  it.each(["reuses the image", "runs a build"])(
    "keeps the running image's build in use until a save that %s has its own",
    async (buildMode) => {
      const reuse = buildMode === "reuses the image";
      const previousVersionId = "33333333-3333-4333-8333-333333333333";
      const previousRepository = { owner: "org", repo: "previous" };
      const addedRepository = { owner: "org", repo: "added" };
      const previousApproval = {
        ...approvedSettings.approved,
        versionId: previousVersionId,
        approvalNumber: 2,
        approver: {
          ...approvedSettings.approved.approver,
          displayName: "Earlier editor",
        },
        repositories: [previousRepository],
      };
      const nextApproval = {
        ...approvedSettings.approved,
        approver: {
          ...approvedSettings.approved.approver,
          displayName: "Later editor",
        },
        repositories: [previousRepository, addedRepository],
      };
      const now = Date.now();
      const previousBuild = {
        ...setupBuild({
          buildId: "previous",
          versionId: previousVersionId,
          os: "linux",
          buildNumber: 4,
          approvalNumber: 2,
        }),
        imageCreatedAt: now - 330_000,
        endedAt: now - 330_000,
      };
      const completedBuild = {
        ...setupBuild({
          buildId: "next",
          versionId,
          os: "linux",
          buildNumber: 5,
          approvalNumber: 3,
        }),
        reason: "approved",
        startedAt: reuse ? now - 10_000 : now - 240_000,
        endedAt: now,
        imageCreatedAt: reuse ? previousBuild.imageCreatedAt : now,
      };
      const queued: SandboxSetupBuild = {
        ...completedBuild,
        state: "queued",
        buildNumber: null,
        startedAt: null,
        endedAt: null,
        imageCreatedAt: null,
      };
      const running: SandboxSetupBuild = {
        ...queued,
        state: "running",
        buildNumber: completedBuild.buildNumber,
        startedAt: completedBuild.startedAt,
      };
      const beforeSave = {
        ...approvedSettings,
        approved: previousApproval,
        history: [previousApproval],
        running: {
          versionId: previousVersionId,
          approvalNumber: 2,
          buildNumber: 4,
          heldLock: null,
          repositories: previousApproval.repositories,
        },
      };
      const approved = {
        ...beforeSave,
        approved: nextApproval,
        history: [nextApproval, previousApproval],
      };
      const accepted = {
        ...approved,
        running: {
          versionId,
          approvalNumber: 3,
          buildNumber: 5,
          heldLock: null,
          repositories: nextApproval.repositories,
        },
      };
      const expectImage = (status: string, approver: string) => {
        expect(imageStatus()).toBe(status);
        expect(screen.getByText("In use").closest("li")?.textContent).toContain(
          `Linux · by ${approver}`,
        );
      };
      const previousReady = "Image ready · built 5m ago";
      const started = `Building · started ${reuse ? "just now" : "4m ago"}`;

      notifyInline();
      state.accountResponses.set("windows-settings", {
        status: 200,
        body: { ...settings, setup: { enabled: false, turnOnCount: 4 } },
      });
      state.buildsReply = "wire";
      for (const settingsFirst of [false, true]) {
        const client = queryClient();
        const settingsKey = sandboxSetupQueryKeys.settings(
          state.auth,
          state.userId,
          { environmentId, os: "linux" },
        );
        const buildsKey = sandboxSetupQueryKeys.builds(
          state.auth,
          state.userId,
          environmentId,
        );
        const readSettings = (body: typeof beforeSave) => {
          state.accountResponses.set("settings", { status: 200, body });
          return refetchAndRender(client, {
            queryKey: settingsKey,
            exact: true,
          });
        };
        const readBuilds = (build: SandboxSetupBuild) => {
          state.builds = [build, previousBuild];
          return refetchAndRender(client, { queryKey: buildsKey, exact: true });
        };
        state.accountResponses.set("settings", {
          status: 200,
          body: beforeSave,
        });
        state.builds = [previousBuild];
        const loaded = cacheReaches(
          client,
          () => client.getQueryState(buildsKey)?.status === "success",
        );
        const view = renderSettings(client);
        await act(() => loaded);
        expectImage(previousReady, "Earlier editor");

        if (settingsFirst) {
          await readSettings(approved);
          expectImage("Building", "Earlier editor");
          await readBuilds(queued);
        } else {
          await readBuilds(queued);
          expectImage(previousReady, "Earlier editor");
          await readSettings(approved);
        }
        expectImage("Building", "Earlier editor");
        await readBuilds(running);
        expectImage(started, "Earlier editor");

        if (settingsFirst) {
          await readSettings(accepted);
          expectImage(started, "Earlier editor");
          await readBuilds(completedBuild);
        } else {
          await readBuilds(completedBuild);
          expectImage(previousReady, "Earlier editor");
          await readSettings(accepted);
        }
        expectImage(
          `Image ready · built ${reuse ? "5m ago" : "just now"}`,
          "Later editor",
        );
        view.unmount();
        client.clear();
      }
    },
  );

  it("marks one running build per OS and selects the exact older build id", async () => {
    const runningVersionId = "33333333-3333-4333-8333-333333333333";
    const oldVersionId = "44444444-4444-4444-8444-444444444444";
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...settings,
        approved: {
          versionId: runningVersionId,
          approvalNumber: 2,
          approvedAt: "2026-11-28T00:00:00.000Z",
          approver: {
            userId: "22222222-2222-4222-8222-222222222222",
            displayName: "Owner",
          },
          repositories: [{ owner: "org", repo: "private-project" }],
          script: "npm ci",
        },
        running: {
          versionId: runningVersionId,
          approvalNumber: 2,
          buildNumber: 4,
          heldLock: null,
          repositories: [{ owner: "org", repo: "private-project" }],
        },
      },
    });
    state.builds = [
      setupBuild({
        buildId: "linux-running",
        versionId: runningVersionId,
        os: "linux",
        buildNumber: 4,
        approvalNumber: 2,
      }),
      setupBuild({
        buildId: "linux-old",
        versionId: oldVersionId,
        os: "linux",
        buildNumber: 3,
        approvalNumber: 1,
      }),
      setupBuild({
        buildId: "windows-running",
        versionId: runningVersionId,
        os: "windows",
        buildNumber: 4,
        approvalNumber: 2,
      }),
      setupBuild({
        buildId: "windows-old",
        versionId: oldVersionId,
        os: "windows",
        buildNumber: 3,
        approvalNumber: 1,
      }),
    ];
    renderSettings(queryClient());

    expect(await screen.findAllByText("In use")).toHaveLength(2);
    const idle = buildRows().filter(
      (row) => within(row).queryByText("In use") === null,
    );
    expect(idle).toHaveLength(2);
    for (const row of buildRows())
      expect(buildMenuItems(row).includes("Use this")).toBe(idle.includes(row));
    const linuxOld = idle.find((row) => row.textContent.includes("Linux"));
    if (linuxOld === undefined)
      throw new Error("expected the older Linux build row");
    const selected = callsReach(() => state.selectedBuilds.length > 0);
    fireEvent.click(
      within(openBuildMenu(linuxOld)).getByRole("menuitem", {
        name: "Use this",
      }),
    );

    await act(() => selected);
    expect(state.selectedBuilds).toEqual([
      { environmentId, buildId: "linux-old", turnOnCount: 4 },
    ]);
  });
});

describe("sandbox setup Settings through failed checks", () => {
  /** Every Settings request for the Linux target, the poll's own reads. */
  const linuxSettingsRequests = () =>
    state.accountCalls.filter(
      (call) =>
        call.operation === "settings" &&
        JSON.stringify(call.body).includes('"os":"linux"'),
    ).length;

  function editableSettings() {
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...approvedSettings,
        approved: { ...approvedSettings.approved, script: "npm ci" },
      },
    });
    state.accountResponses.set("version", {
      status: 200,
      body: approvedVersionRead(),
    });
  }

  it.each(["settings", "builds"] as const)(
    "keeps the section and the script's unsaved text through one failed %s poll and its retry",
    async (failing) => {
      editableSettings();
      const client = appClientOnFakeTime();
      renderSettings(client);
      await settle();
      const editor = scriptEditor("Linux");
      typeScript(editor, "npm ci && npm test");

      if (failing === "settings")
        state.accountResponses.set("settings", {
          status: 500,
          body: { statusCode: 500 },
        });
      else state.buildsReply = "no-response";
      await failedPollAndRetry();

      const error = screen.getByText("Could not load setup.");
      expect(error.closest("section")).toBe(
        screen.getByRole("region", { name: "Setup" }),
      );
      expect(scriptEditor("Linux")).toBe(editor);
      expect(scriptText(editor)).toBe("npm ci && npm test");

      editableSettings();
      state.buildsReply = "ok";
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(screen.queryByText("Could not load setup.")).toBeNull();
      expect(scriptText(editor)).toBe("npm ci && npm test");
      client.clear();
    },
  );

  /**
   * Answers each OS's Settings read with its own entry of the returned map,
   * changed in place, and the read of the Windows-only version; every other
   * request goes through the shared fake cloud.
   */
  function settingsPerOs(
    initial: Readonly<Record<SandboxSetupBuild["os"], object>>,
  ): Record<SandboxSetupBuild["os"], object> {
    const answers = { ...initial };
    const base = makeCloud();
    state.auth = makeAuth({
      ...base,
      transport: (request) => {
        const operation = new URL(request.url).pathname.split("/").at(-1);
        if (
          operation === "version" &&
          JSON.stringify(request.body).includes(windowsVersionId)
        ) {
          const read = approvedVersionRead();
          return Promise.resolve({
            status: 200,
            text: JSON.stringify({
              ...read,
              version: {
                ...read.version,
                versionId: windowsVersionId,
                os: "windows",
              },
            }),
          });
        }
        if (operation !== "settings") return base.transport(request);
        const answer = answers[isWindowsRequest(request) ? "windows" : "linux"];
        return Promise.resolve({ status: 200, text: JSON.stringify(answer) });
      },
    });
    return answers;
  }

  /** The server lists a version on one platform only. */
  const windowsVersionId = "77777777-7777-4777-8777-777777777777";

  const readSetupAgain = (client: QueryClient) =>
    refetchAndRender(client, {
      queryKey: sandboxSetupQueryKeys.environment("setup-user", environmentId),
      type: "active",
    });

  it.each([
    {
      label: "answers off while Windows keeps its script",
      linux: { setup: { enabled: false, turnOnCount: 4 } },
      linuxAfter: {},
      windowsScript: true,
    },
    {
      label: "answers no edit",
      linux: { canEdit: false },
      linuxAfter: {},
      windowsScript: true,
    },
    {
      label: "answers a new turn-on",
      linux: { setup: { enabled: true, turnOnCount: 5 } },
      linuxAfter: { setup: { enabled: true, turnOnCount: 5 } },
      windowsScript: true,
    },
    {
      label: "answers off while Windows has no script",
      linux: { setup: { enabled: false, turnOnCount: 4 } },
      linuxAfter: {},
      windowsScript: false,
    },
  ])(
    "drops a Linux draft for good once Linux $label",
    async ({ linux, linuxAfter, windowsScript }) => {
      editableSettings();
      const editable = {
        ...approvedSettings,
        approved: { ...approvedSettings.approved, script: "npm ci" },
      };
      const answers = settingsPerOs({
        linux: editable,
        windows: {
          ...editable,
          approved: windowsScript
            ? { ...editable.approved, versionId: windowsVersionId }
            : null,
        },
      });
      const client = appClientOnFakeTime();
      renderSettings(client);
      await settle();
      typeScript(scriptEditor("Linux"), "npm ci && npm test");
      // The editor holds back a text from outside while it takes the person
      // to be typing; end that before the answer arrives.
      await act(() => vi.advanceTimersByTimeAsync(250));
      const shownScripts = () =>
        screen.queryAllByRole("textbox").map(scriptText);
      expect(shownScripts()).toEqual(["npm ci && npm test"]);

      answers.linux = { ...editable, ...linux };
      await readSetupAgain(client);

      expect(shownScripts()).not.toContain("npm ci && npm test");
      expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();

      answers.linux = { ...editable, ...linuxAfter };
      await readSetupAgain(client);

      expect(screen.getAllByRole("tab")).toHaveLength(2);
      expect(scriptText(scriptEditor("Linux"))).toBe("npm ci");
      expect(saveButton().disabled).toBe(true);
      client.clear();
    },
  );

  it("keeps an open review through one failed Settings poll and its retry", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: contentProposal("sent"),
    });
    const client = appClientOnFakeTime();
    renderSettings(client);
    await settle();
    fireEvent.click(screen.getAllByRole("button", { name: "Review" })[0]);
    await settle();
    const dialog = screen.getByRole("dialog");

    state.accountResponses.set("settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    await failedPollAndRetry();

    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(
      within(dialog).getByText("Setup for traycer and traycer-website"),
    ).toBeTruthy();
    expect(screen.getByText("Could not load setup.")).toBeTruthy();
    client.clear();
  });

  it.each([
    {
      label: "off",
      linux: { setup: { enabled: false, turnOnCount: 4 } },
      linuxAfter: {},
      reviewsLeft: 1,
    },
    {
      label: "no edit while it stays on",
      linux: { canEdit: false },
      linuxAfter: {},
      reviewsLeft: 1,
    },
    {
      label: "a new turn-on",
      linux: { setup: { enabled: true, turnOnCount: 5 } },
      linuxAfter: { setup: { enabled: true, turnOnCount: 5 } },
      reviewsLeft: 2,
    },
  ])(
    "closes an open Linux review for good once Linux answers $label",
    async ({ linux, linuxAfter, reviewsLeft }) => {
      state.accountResponses.set("version", {
        status: 200,
        body: contentProposal("sent"),
      });
      const answers = settingsPerOs({
        linux: settings,
        windows: {
          ...settings,
          waiting: [{ ...settings.waiting[0], versionId: windowsVersionId }],
        },
      });
      const client = appClientOnFakeTime();
      renderSettings(client);
      const dialog = await openReview();
      expect(within(dialog).getByRole("button", { name: "Save" })).toBeTruthy();

      answers.linux = { ...settings, ...linux };
      await readSetupAgain(client);

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getAllByRole("button", { name: "Review" })).toHaveLength(
        reviewsLeft,
      );

      answers.linux = { ...settings, ...linuxAfter };
      await readSetupAgain(client);

      expect(screen.getAllByRole("button", { name: "Review" })).toHaveLength(2);
      expect(screen.queryByRole("dialog")).toBeNull();
      client.clear();
    },
  );

  async function openReview(): Promise<HTMLElement> {
    await settle();
    fireEvent.click(screen.getAllByRole("button", { name: "Review" })[0]);
    await settle();
    return screen.getByRole("dialog");
  }

  it("keeps a review's refused pill and card, with the error beside them, when a later version poll fails", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: contentProposal("sent"),
    });
    state.accountResponses.set("approve", {
      status: 409,
      body: { statusCode: 409, error: "Conflict", code: "setup_waiting" },
    });
    const client = appClientOnFakeTime();
    renderSettings(client);
    const dialog = await openReview();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await settle();
    expect(within(dialog).getByText("Waiting for an editor")).toBeTruthy();
    const save = within(dialog).getByRole("button", { name: "Save" });
    const discard = within(dialog).getByRole("button", { name: "Discard" });

    await failVersionPollsUntilShown(dialog);

    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(within(dialog).getByText("Waiting for an editor")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Save" })).toBe(save);
    expect(within(dialog).getByRole("button", { name: "Discard" })).toBe(
      discard,
    );
    expect(
      within(dialog).getByText("Setup for traycer and traycer-website"),
    ).toBeTruthy();
    expect(within(dialog).getAllByText("Could not load setup.")).toHaveLength(
      1,
    );
    client.clear();
  });

  it("closes the review when its approval answers after a failed version poll", async () => {
    state.accountResponses.set("version", {
      status: 200,
      body: contentProposal("sent"),
    });
    const approval = {
      environmentId,
      os: "linux",
      versionId,
      turnOnCount: 4,
      approvalNumber: 4,
    };
    state.actionReplies = [{ status: 200, body: approval, held: true }];
    const client = appClientOnFakeTime();
    renderSettings(client);
    const dialog = await openReview();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(state.heldActionResolvers).toHaveLength(1);

    await failVersionPollsUntilShown(dialog);
    expect(screen.getByRole("dialog")).toBe(dialog);

    const releaseApproval = state.heldActionResolvers[0];
    releaseApproval({ status: 200, text: JSON.stringify(approval) });
    // The approval settles only once the reads it invalidates have answered
    // or failed.
    await runClockUntil(() => screen.queryByRole("dialog") === null);
    expect(screen.queryByRole("dialog")).toBeNull();
    client.clear();
  });

  it("backs a failed first Settings read off at 5, 10, 20, 40 then 60 s, and shows Setup on the read after the service recovers, with no focus", async () => {
    state.accountResponses.set("settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    const client = appClientOnFakeTime();
    renderSettings(client);
    const linuxSettings = sandboxSetupQueryKeys.settings(
      state.auth,
      "setup-user",
      { environmentId, os: "linux" },
    );

    // The app's client retries once, a second after a failure, so a fetch is
    // two requests 1 s apart and its gap counts from the retry's end. With no
    // answer ever, the gaps are 5 * 2 ** (errors - 1) s capped at 60 s: the
    // fetches start at 0, 6 (1 + 5), 17 (7 + 10), 38 (18 + 20), 79 (39 + 40)
    // and 140 (80 + 60), so 120 s hold five fetches, ten requests.
    expect(await requestSeconds(linuxSettingsRequests, 0, 120)).toEqual([
      0, 1, 6, 7, 17, 18, 38, 39, 79, 80,
    ]);
    expect(client.getQueryState(linuxSettings)?.errorUpdateCount).toBe(5);
    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
    expect(screen.queryByText("Could not load setup.")).toBeNull();

    // The service answers again before the next fetch, which is not yet due.
    state.accountResponses.delete("settings");
    await act(() => vi.advanceTimersByTimeAsync(19_000));
    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await settle();
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();
    client.clear();
  });

  it.each([
    [
      "Settings",
      {
        operation: "settings",
        body: { statusCode: 404, code: "setup_environment_unavailable" },
      },
    ],
    [
      "a stamped proposal's version",
      {
        operation: "version",
        body: { statusCode: 404, code: "setup_not_on_team" },
      },
    ],
  ] as const)(
    "reads %s at the backing-off rate, not every 5 s, when its first answer is a coded 404",
    async (_label, { operation, body }) => {
      state.accountResponses.set(operation, { status: 404, body });
      const client = appClientOnFakeTime();
      if (operation === "settings") renderSettings(client);
      else renderStampedProposal(client);

      // A coded 404 is a failure with no answer held, so it backs off like
      // any other: fetches at 0, 6 and 17 (two requests each, 1 s apart),
      // where a 5 s poll would also send at 12, 13, 18 and 19 within 20 s.
      expect(
        await requestSeconds(
          operation === "settings"
            ? linuxSettingsRequests
            : () =>
                state.accountCalls.filter(
                  (call) => call.operation === "version",
                ).length,
          0,
          20,
        ),
      ).toEqual([0, 1, 6, 7, 17, 18]);
      expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
      expect(screen.queryByText("Could not load setup.")).toBeNull();
      client.clear();
    },
  );

  it("backs off an off Settings answer after a failed read and retry", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...settings, setup: { enabled: false, turnOnCount: 4 } },
    });
    const client = appClientOnFakeTime();
    renderSettings(client);
    await settle();
    expect(linuxSettingsRequests()).toBe(1);

    state.accountResponses.set("settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    expect(await requestSeconds(linuxSettingsRequests, 1, 61)).toEqual([
      60, 61,
    ]);
    expect(await requestSeconds(linuxSettingsRequests, 3, 140)).toEqual([
      5, 6, 16, 17, 37, 38, 78, 79, 139, 140,
    ]);
    client.clear();
  });

  it("keeps Settings that said on, with the error, and reads them at the backing-off rate once a later answer does not parse", async () => {
    const client = appClientOnFakeTime();
    renderSettings(client);
    await settle();
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();

    state.accountResponses.set("settings", {
      status: 200,
      body: { setup: { enabled: "yes" } },
    });
    expect(
      await requestSeconds(linuxSettingsRequests, linuxSettingsRequests(), 45),
    ).toEqual([5, 6, 11, 12, 22, 23, 43, 44]);
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();
    expect(screen.getByText("Could not load setup.")).toBeTruthy();

    state.accountResponses.delete("settings");
    await act(() => vi.advanceTimersByTimeAsync(40_000));
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    client.clear();
  });

  it("keeps Settings that said on, with the error, and reads them again on the next poll after one poll is refused 403 setup_person_required, with no focus", async () => {
    const client = appClientOnFakeTime();
    renderSettings(client);
    await settle();
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();

    state.accountResponses.set("settings", {
      status: 403,
      body: { statusCode: 403, code: "setup_person_required" },
    });
    await failedPollAndRetry();
    expect(screen.getByText("Could not load setup.")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();

    state.accountResponses.delete("settings");
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await settle();
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    client.clear();
  });

  it("keeps a held builds list, with the error, and reads it at the backing-off rate once a later read is unavailable, then recovers with no focus", async () => {
    const client = appClientOnFakeTime();
    renderSettings(client);
    await settle();
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();
    const builds = () => state.buildListCalls.length;

    state.buildsReply = "unavailable";
    expect(await requestSeconds(builds, builds(), 45)).toEqual([
      5, 6, 11, 12, 22, 23, 43, 44,
    ]);
    expect(screen.getByText("Could not load setup.")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();

    state.buildsReply = "ok";
    await act(() => vi.advanceTimersByTimeAsync(40_000));
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    client.clear();
  });

  it("starts the backoff of Settings that said on at 5 s again for a failed poll after a recovered failure streak", async () => {
    const client = appClientOnFakeTime();
    renderSettings(client);
    await settle();
    expect(screen.getByRole("region", { name: "Setup" })).toBeTruthy();

    // A streak of two failed fetches, at 5 and 11 (each with its retry).
    state.accountResponses.set("settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    expect(
      await requestSeconds(linuxSettingsRequests, linuxSettingsRequests(), 13),
    ).toEqual([5, 6, 11, 12]);

    // The fetch due at 22 (12 + 10) answers and ends the streak.
    state.accountResponses.delete("settings");
    const beforeRecovery = linuxSettingsRequests();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(linuxSettingsRequests()).toBe(beforeRecovery + 1);
    expect(screen.queryByText("Could not load setup.")).toBeNull();

    // From 23: the 5 s poll fails at 27 (retry at 28), and the new streak's
    // next fetch comes 5 s after it, at 33, then 10 s after that, at 44. A
    // streak counted from the first answer would wait 20 s, to 48.
    state.accountResponses.set("settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    expect(
      await requestSeconds(linuxSettingsRequests, linuxSettingsRequests(), 26),
    ).toEqual([4, 5, 10, 11, 21, 22]);
    expect(screen.getByText("Could not load setup.")).toBeTruthy();
    client.clear();
  });

  it("backs Settings off from 5 s, not sooner, after a reset while Settings was closed, whatever the failures before it", async () => {
    const client = appClientOnFakeTime();
    const view = renderSettings(client);
    await settle();
    const linuxSettings = sandboxSetupQueryKeys.settings(
      state.auth,
      "setup-user",
      { environmentId, os: "linux" },
    );

    // Two failed fetches and a recovery record the streak's base at 2.
    state.accountResponses.set("settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    expect(
      await requestSeconds(linuxSettingsRequests, linuxSettingsRequests(), 13),
    ).toEqual([5, 6, 11, 12]);
    state.accountResponses.delete("settings");
    const beforeRecovery = linuxSettingsRequests();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(linuxSettingsRequests()).toBe(beforeRecovery + 1);

    // With Settings closed, a reset restarts the query's error count at 0,
    // then an answer and one failed fetch leave the count at 1, under the
    // base recorded before the reset.
    const answer = client.getQueryData(linuxSettings);
    view.unmount();
    await act(() => client.resetQueries({ queryKey: linuxSettings }));
    client.setQueryData(linuxSettings, answer);
    state.accountResponses.set("settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    const failedWhileClosed = client.refetchQueries({
      queryKey: linuxSettings,
      type: "inactive",
    });
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await failedWhileClosed;

    // Reopened: its first fetch fails at 0, the second since the reset, so
    // the next waits 10 s, to 11. A streak counted from the old base would
    // come back about 2.5 s after the failure.
    const seen = linuxSettingsRequests();
    renderSettings(client);
    expect(await requestSeconds(linuxSettingsRequests, seen, 13)).toEqual([
      0, 1, 11, 12,
    ]);
    expect(screen.getByText("Could not load setup.")).toBeTruthy();
    client.clear();
  });

  it("shows the error beside the kept section about a minute into a hung builds poll", async () => {
    const client = appClientOnFakeTime();
    renderSettings(client);
    await settle();
    const section = screen
      .getByRole("region", { name: "Setup" })
      .closest("section");

    state.buildsReply = "hung";
    // The poll that hangs starts here; it waits out its 30 s bound twice
    // (the first try and its single retry, a second apart).
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await act(() => vi.advanceTimersByTimeAsync(62_000));

    expect(screen.getByText("Could not load setup.").closest("section")).toBe(
      section,
    );
    expect(
      screen.getByRole("region", { name: "Setup" }).closest("section"),
    ).toBe(section);
    client.clear();
  });

  it("stops polling the builds route after an answer of no such route", async () => {
    state.buildsReply = "route-missing";
    const client = appClientOnFakeTime();
    renderSettings(client);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(state.buildListCalls).toHaveLength(1);

    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(state.buildListCalls).toHaveLength(1);
    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
    client.clear();
  });

  it("reads nothing when Settings is opened again within a minute of its last answer", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: { ...settings, setup: { enabled: false, turnOnCount: 4 } },
    });
    const client = appClientOnFakeTime();
    const first = renderSettings(client);
    await act(() => vi.advanceTimersByTimeAsync(0));
    const reads = () => state.accountCalls.length;
    expect(reads()).toBe(2);

    first.unmount();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    renderSettings(client);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(reads()).toBe(2);

    cleanup();
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    renderSettings(client);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(reads()).toBe(4);
    client.clear();
  });

  it("keeps Rebuild after a rebuild answered with a missing route", async () => {
    state.accountResponses.set("settings", {
      status: 200,
      body: approvedSettings,
    });
    state.writeReply = "route-missing";
    renderSettings(queryClient());
    const rebuildItem = (os: PlatformLabel) =>
      within(openScriptMenu(os)).getByRole("menuitem", {
        name: /Rebuild image/,
      });

    await screen.findByRole("tab", { name: "Windows" });
    selectOs("Windows");
    expect(rebuildItem("Windows")).toBeTruthy();
    closeMenu(screen.getByRole("menu"));
    selectOs("Linux");
    fireEvent.click(rebuildItem("Linux"));

    expect(await screen.findByText("Could not save setup.")).toBeTruthy();
    expect(state.rebuilds).toHaveLength(1);
    expect(rebuildItem("Linux").getAttribute("aria-disabled")).toBeNull();
  });

  it("keeps Use this after a use answered with a missing route", async () => {
    const runningVersionId = "33333333-3333-4333-8333-333333333333";
    state.accountResponses.set("settings", {
      status: 200,
      body: {
        ...approvedSettings,
        approved: { ...approvedSettings.approved, versionId: runningVersionId },
        running: {
          versionId: runningVersionId,
          approvalNumber: 3,
          buildNumber: 4,
          heldLock: null,
          repositories: [],
        },
      },
    });
    state.builds = [
      setupBuild({
        buildId: "linux-running",
        versionId: runningVersionId,
        os: "linux",
        buildNumber: 4,
        approvalNumber: 3,
      }),
      setupBuild({
        buildId: "linux-old",
        versionId,
        os: "linux",
        buildNumber: 3,
        approvalNumber: 2,
      }),
    ];
    state.writeReply = "route-missing";
    renderSettings(queryClient());

    await screen.findByRole("region", { name: "Builds" });
    const useItem = () => {
      const old = buildRows().find(
        (row) => within(row).queryByText("In use") === null,
      );
      if (old === undefined) throw new Error("expected the older build row");
      return within(openBuildMenu(old)).getByRole("menuitem", {
        name: "Use this",
      });
    };
    fireEvent.click(useItem());

    expect(await screen.findByText("Could not save setup.")).toBeTruthy();
    expect(state.selectedBuilds).toHaveLength(1);
    expect(useItem().getAttribute("aria-disabled")).toBeNull();
  });
});
