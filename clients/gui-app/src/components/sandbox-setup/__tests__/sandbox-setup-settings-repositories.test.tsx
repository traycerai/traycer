import {
  installSandboxSetupHooks,
  state,
  versionId,
  settings,
  approvedSettings,
  isWindowsRequest,
  queryClient,
  renderSettings,
  scriptEditor,
  scriptText,
  typeScript,
  saveButton,
  openMenu,
  closeMenu,
  menuItems,
  refetchAndRender,
  callsReach,
  proposalBuild,
  approvedVersionRead,
} from "./sandbox-setup-boundary-test-support";
import { environmentId } from "./sandbox-setup-settings-page-test-support";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import {
  githubAccount,
  githubRow,
} from "@/components/settings/environment/__tests__/environment-connectors-support";
import { holdingNotifications } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { SandboxSetupSettingsSection } from "../sandbox-setup-settings";
import { useSandboxSetupTab } from "@/hooks/sandbox-setup/use-sandbox-setup-tab";

installSandboxSetupHooks();

describe("the setup's repositories", () => {
  const widget = "acme/widget";
  const both = "acme/both";
  const linuxVersion = "77777777-7777-4777-8777-777777777777";
  const windowsVersion = "88888888-8888-4888-8888-888888888888";
  const movedVersion = "99999999-9999-4999-8999-999999999999";
  const missingRoute = {
    status: 404,
    body: { statusCode: 404, error: "Not Found", message: "Route not found" },
  };

  interface PlatformFixture {
    readonly versionId: string;
    readonly approvalNumber: number;
    /** Null while no setup is approved. */
    readonly approved: readonly string[] | null;
    readonly running: readonly string[];
  }

  const linux: PlatformFixture = {
    versionId: linuxVersion,
    approvalNumber: 3,
    approved: [both],
    running: [both],
  };

  function named(fullName: string) {
    const [owner, repo] = fullName.split("/");
    return { owner, repo };
  }

  function platformBody(platform: PlatformFixture) {
    return {
      ...approvedSettings,
      approved:
        platform.approved === null
          ? null
          : {
              ...approvedSettings.approved,
              versionId: platform.versionId,
              approvalNumber: platform.approvalNumber,
              repositories: platform.approved.map(named),
            },
      running: {
        versionId,
        approvalNumber: 2,
        buildNumber: 5,
        heldLock: null,
        repositories: platform.running.map(named),
      },
    };
  }

  function serve(operation: string, body: unknown): void {
    state.accountResponses.set(operation, { status: 200, body });
  }

  /** Linux alone: the Windows route is not there. */
  function serveLinux(platform: PlatformFixture): void {
    serve("settings", platformBody(platform));
    state.accountResponses.set("windows-settings", missingRoute);
  }

  function serveBoth(
    linuxFixture: PlatformFixture,
    windowsFixture: PlatformFixture,
  ): void {
    serve("settings", platformBody(linuxFixture));
    serve(
      "windows-settings",
      platformBody({ ...windowsFixture, versionId: windowsVersion }),
    );
  }

  function serveApprovals(
    systems: readonly SandboxSetupBuild["os"][],
    approvalNumber: number,
  ): void {
    serve("repositories", {
      approvals: systems.map((os) => ({
        environmentId,
        os,
        versionId: movedVersion,
        turnOnCount: 4,
        approvalNumber,
      })),
    });
  }

  function serveApproval(approvalNumber: number): void {
    serveApprovals(["linux"], approvalNumber);
  }

  function installation(
    installationId: string,
    accountLogin: string,
    suspended: boolean,
  ) {
    return {
      installationId,
      accountLogin,
      accountType: "Organization",
      repositorySelection: "selected",
      suspended,
    };
  }

  function repositoryPage(
    fullNames: readonly string[],
    nextPage: number | null,
  ) {
    return {
      repositories: fullNames.map((fullName, index) => ({
        repositoryId: index + 1,
        fullName,
        permission: "write",
        workflows: false,
      })),
      nextPage,
    };
  }

  /** One connected account, "acme", as installation 101. */
  function serveGithub(fullNames: readonly string[]): void {
    serve("connector-services", {
      connectors: [
        githubRow([githubAccount(1, { accountLogin: "acme" })], true),
      ],
    });
    serve("installations", {
      installations: [installation("101", "acme", false)],
    });
    serve("github-repositories:101:1", repositoryPage(fullNames, null));
  }

  const callsOf = (operation: string) =>
    state.accountCalls.filter((call) => call.operation === operation);
  const repositoryReads = () =>
    state.accountCalls
      .map((call) => call.operation)
      .filter((operation) => operation.startsWith("github-repositories:"));

  async function repositoryRow(fullName: string): Promise<HTMLElement> {
    const section = await screen.findByRole("region", {
      name: "Repositories",
    });
    const row = within(section).getByText(fullName).closest("li");
    if (row === null) throw new Error("Repository row is missing");
    return row;
  }

  const actionsButton = (fullName: string) =>
    screen.queryByRole("button", { name: `Actions for ${fullName}` });
  const addButton = () =>
    screen.findByRole<HTMLButtonElement>("button", { name: "Add repository" });
  const picker = () =>
    screen.queryByRole("dialog", { name: "Add a repository" });
  const option = (name: string) => screen.findByRole("option", { name });

  async function openPicker(): Promise<void> {
    fireEvent.click(await addButton());
  }

  async function openRemove(fullName: string): Promise<HTMLElement> {
    await repositoryRow(fullName);
    const menu = openMenu(
      screen.getByRole("button", { name: `Actions for ${fullName}` }),
    );
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Remove" }));
    const dialog = screen.getByRole("dialog", { name: `Remove ${fullName}?` });
    return within(dialog).getByRole("button", { name: "Remove" });
  }

  /** Resolves once the change is sent and its own reread has answered. */
  async function writeSettles(client: QueryClient): Promise<void> {
    await act(() => callsReach(() => callsOf("repositories").length > 0));
    await waitFor(() => expect(client.isMutating()).toBe(0));
    await act(async () => {});
  }

  function rereadSettings(client: QueryClient): Promise<void> {
    return refetchAndRender(client, {
      queryKey: sandboxSetupQueryKeys.environment("setup-user", environmentId),
      type: "active",
    });
  }

  it.each([
    {
      when: "approved and not yet running",
      approved: [widget],
      running: [],
      waiting: [],
      build: null,
      shown: "Adding",
      menu: ["Remove"],
    },
    {
      when: "running and no longer approved",
      approved: [],
      running: [widget],
      waiting: [],
      build: null,
      shown: "Removing",
      menu: null,
    },
    {
      when: "no longer approved and the next image still building",
      approved: [],
      running: [widget],
      waiting: [],
      build: "running",
      shown: "Removing",
      menu: null,
    },
    {
      when: "no longer approved and the next image failed",
      approved: [],
      running: [widget],
      waiting: [],
      build: "script",
      shown: "Build failed",
      menu: ["Fix with an agent", "Open log"],
    },
    {
      when: "only proposed",
      approved: [],
      running: [],
      waiting: [widget],
      build: null,
      shown: "Waiting",
      menu: null,
    },
    {
      when: "approved and its script failed",
      approved: [widget],
      running: [],
      waiting: [],
      build: "script",
      shown: "Build failed",
      menu: ["Fix with an agent", "Open log", "Remove"],
    },
    {
      when: "approved and the platform failed it",
      approved: [widget],
      running: [],
      waiting: [],
      build: "platform",
      shown: "Build failed",
      menu: ["Open log", "Remove"],
    },
  ])("shows a repository $when as $shown", async (row) => {
    state.fixOpenerAvailable = true;
    state.accountResponses.set("windows-settings", missingRoute);
    serve("settings", {
      ...platformBody({
        ...linux,
        approved: row.approved,
        running: row.running,
      }),
      waiting:
        row.waiting.length === 0
          ? []
          : [{ ...settings.waiting[0], repositories: row.waiting.map(named) }],
    });
    if (row.build !== null)
      state.builds = [
        proposalBuild({
          versionId: linuxVersion,
          os: "linux",
          turnOnCount: 4,
          ...(row.build === "running"
            ? { state: "running", failureKind: null }
            : { state: "failed", failureKind: row.build }),
        }),
      ];
    renderSettings(queryClient());

    const listed = await repositoryRow(widget);
    expect(await within(listed).findByText(row.shown)).toBeTruthy();
    if (row.menu === null) expect(actionsButton(widget)).toBeNull();
    else
      expect(
        menuItems(
          openMenu(
            screen.getByRole("button", { name: `Actions for ${widget}` }),
          ),
        ),
      ).toEqual(row.menu);
  });

  it("says nothing beside a repository the image has, and what the list is for while there is one", async () => {
    const purpose = "New sandboxes come with the tools these need.";
    serveLinux(linux);
    const client = queryClient();
    renderSettings(client);

    expect((await repositoryRow(both)).textContent).toBe(both);
    expect(screen.getByText(purpose)).toBeTruthy();

    serveLinux({ ...linux, approved: [], running: [] });
    await rereadSettings(client);
    expect(screen.queryByText(both)).toBeNull();
    expect(screen.queryByText(purpose)).toBeNull();
  });

  it("keeps a failed repository's log open when a new build starts", async () => {
    serveLinux({ ...linux, approved: [widget], running: [] });
    const failed = proposalBuild({
      versionId: linuxVersion,
      os: "linux",
      turnOnCount: 4,
      state: "failed",
      failureKind: "script",
    });
    state.builds = [failed];
    state.logPages.set(null, {
      text: "the failed build's log\n",
      before: null,
      detail: null,
    });
    const client = queryClient();
    renderSettings(client);
    const listed = await repositoryRow(widget);
    expect(await within(listed).findByText("Build failed")).toBeTruthy();
    fireEvent.click(
      within(
        openMenu(screen.getByRole("button", { name: `Actions for ${widget}` })),
      ).getByRole("menuitem", { name: "Open log" }),
    );
    expect(await screen.findByText("the failed build's log")).toBeTruthy();

    state.builds = [
      {
        ...proposalBuild({
          versionId: linuxVersion,
          os: "linux",
          turnOnCount: 4,
          state: "running",
          failureKind: null,
        }),
        buildNumber: 6,
        startedAt: 1_795_824_000_001,
        endedAt: null,
        imageCreatedAt: null,
      },
      failed,
    ];
    await rereadSettings(client);

    expect(within(listed).getByText("Adding")).toBeTruthy();
    within(screen.getByRole("dialog")).getByText("the failed build's log");
    expect(state.logReads).toEqual([
      { environmentId, buildId: failed.buildId, before: null },
    ]);
  });

  it("shows a repository dropped on one platform as Removing until that platform stops running it", async () => {
    const dropped = { ...linux, approved: [], running: [widget] };
    const kept = { ...linux, approved: [widget], running: [widget] };
    serveBoth(dropped, kept);
    const client = queryClient();
    renderSettings(client);

    await screen.findByRole("tab", { name: "Windows" });
    const listed = await repositoryRow(widget);
    expect(within(listed).getByText("Removing")).toBeTruthy();
    expect(actionsButton(widget)).toBeNull();

    serveBoth({ ...dropped, running: [] }, kept);
    await rereadSettings(client);
    expect(listed.textContent).toBe(widget);
    expect(actionsButton(widget)).toBeTruthy();
  });

  it("shows a repository being added on one platform as Adding over its removal from the other", async () => {
    const adding = { ...linux, approved: [widget], running: [] };
    const dropping = { ...linux, approved: [], running: [widget] };
    serveBoth(adding, dropping);
    const client = queryClient();
    renderSettings(client);

    await screen.findByRole("tab", { name: "Windows" });
    const listed = await repositoryRow(widget);
    expect(within(listed).getByText("Adding")).toBeTruthy();
    expect(actionsButton(widget)).toBeTruthy();

    serveBoth({ ...adding, running: [widget] }, dropping);
    await rereadSettings(client);
    expect(within(listed).getByText("Removing")).toBeTruthy();
    expect(actionsButton(widget)).toBeNull();
  });

  it("offers no Remove for a repository only a platform with no approved setup runs", async () => {
    serveBoth(linux, { ...linux, approved: null, running: [widget] });
    renderSettings(queryClient());

    await screen.findByRole("tab", { name: "Windows" });
    const listed = await repositoryRow(widget);
    expect(listed.textContent).toBe(widget);
    expect(actionsButton(widget)).toBeNull();
    expect(actionsButton(both)).toBeTruthy();
  });

  function EditablePage() {
    const setup = useSandboxSetupTab(environmentId);
    return (
      <SandboxSetupSettingsSection
        environmentId={environmentId}
        setup={setup}
        onNewTask={{ linux: () => undefined, windows: null }}
        beforeFixOpen={null}
      />
    );
  }

  it.each([
    { who: "an editor", canEdit: true },
    { who: "a viewer", canEdit: false },
  ])("offers $who changes only with the right to edit", async ({ canEdit }) => {
    serve("settings", {
      ...platformBody({ ...linux, approved: null, running: [] }),
      canEdit,
    });
    serve("windows-settings", { ...platformBody(linux), canEdit });
    render(
      <QueryClientProvider client={queryClient()}>
        <EditablePage />
      </QueryClientProvider>,
    );

    await repositoryRow(both);
    expect(actionsButton(both) !== null).toBe(canEdit);
    for (const name of ["Add repository", "Set up with an agent"])
      expect(screen.queryByRole("button", { name }) !== null).toBe(canEdit);
  });

  it("adds a repository one platform lacks, on every approved platform, as GitHub spells it", async () => {
    serve(
      "settings",
      platformBody({
        ...linux,
        approved: [widget, both],
        running: [widget, both],
      }),
    );
    serve(
      "windows-settings",
      platformBody({ ...linux, versionId: windowsVersion }),
    );
    serveGithub(["Acme/Widget", both]);
    serveApproval(4);
    renderSettings(queryClient());
    await openPicker();

    const covered = await option(both);
    expect(covered.getAttribute("aria-checked")).toBe("true");
    expect(covered.getAttribute("aria-disabled")).toBe("true");
    const partly = await option("Acme/Widget");
    expect(partly.getAttribute("aria-checked")).toBe("false");
    expect(partly.getAttribute("aria-disabled")).toBe("false");
    expect(
      screen.queryByText("Waiting proposals will need proposing again."),
    ).toBeNull();
    fireEvent.click(partly);
    await act(() => callsReach(() => callsOf("repositories").length > 0));

    expect(callsOf("repositories").map((call) => call.body)).toEqual([
      {
        environmentId,
        turnOnCount: 4,
        bases: [
          { os: "linux", baseVersionId: linuxVersion },
          { os: "windows", baseVersionId: windowsVersion },
        ],
        add: [{ owner: "Acme", repo: "Widget" }],
        remove: [],
      },
    ]);
  });

  it.each([true, false])(
    "recovers a failed first Mac read with image setup enabled=%s",
    async (enabled) => {
      serve("settings", {
        ...platformBody(linux),
        setup: { enabled, turnOnCount: 4 },
      });
      serve("windows-settings", {
        ...platformBody({ ...linux, versionId: windowsVersion }),
        setup: { enabled, turnOnCount: 4 },
      });
      state.accountResponses.set("macos-settings", {
        status: 503,
        body: { statusCode: 503 },
      });
      renderSettings(queryClient());

      if (enabled) {
        expect(await screen.findByText("Could not load setup.")).toBeTruthy();
        expect(
          screen.getByRole("tab", { name: "Linux", selected: true }),
        ).toBeTruthy();
        expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
        fireEvent.mouseDown(await screen.findByRole("tab", { name: "macOS" }), {
          button: 0,
        });
      }
      expect(await screen.findByText("Could not load setup.")).toBeTruthy();
      if (enabled) {
        expect((await addButton()).disabled).toBe(true);
        const menu = openMenu(
          screen.getByRole("button", { name: `Actions for ${both}` }),
        );
        expect(
          within(menu)
            .getByRole("menuitem", { name: "Remove" })
            .getAttribute("aria-disabled"),
        ).toBe("true");
        closeMenu(menu);
      } else {
        expect(
          screen.queryByRole("button", { name: "Add repository" }),
        ).toBeNull();
      }
      expect(callsOf("repositories")).toHaveLength(0);
      serve("macos-settings", {
        ...platformBody({
          ...linux,
          versionId: "33333333-3333-4333-8333-333333333333",
        }),
        running: null,
        setup: { enabled: true, turnOnCount: 0 },
      });
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() =>
        expect(screen.queryByText("Could not load setup.")).toBeNull(),
      );
      expect(
        await screen.findByRole("tab", { name: "macOS", selected: true }),
      ).toBeTruthy();
      await waitFor(async () =>
        expect((await addButton()).disabled).toBe(false),
      );
      expect(await openRemove(both)).toBeTruthy();
      expect(callsOf("repositories")).toHaveLength(0);
    },
  );

  it("names every base including the Mac while taking the image turn from Linux", async () => {
    serveBoth(linux, linux);
    const macId = "33333333-3333-4333-8333-333333333333";
    serve("macos-settings", {
      ...platformBody({ ...linux, versionId: macId }),
      running: null,
      setup: { enabled: true, turnOnCount: 0 },
    });
    serveGithub([widget]);
    serveApproval(4);
    renderSettings(queryClient());
    await openPicker();
    fireEvent.click(await option(widget));
    await act(() => callsReach(() => callsOf("repositories").length > 0));
    expect(callsOf("repositories")[0]?.body).toMatchObject({
      turnOnCount: 4,
      bases: [
        { os: "linux", baseVersionId: linuxVersion },
        { os: "windows", baseVersionId: windowsVersion },
        { os: "macos", baseVersionId: macId },
      ],
    });
  });

  it("keeps the picker open on a pick until the settings shown have it", async () => {
    serveLinux(linux);
    serveGithub([widget]);
    serveApproval(4);
    const client = queryClient();
    renderSettings(client);
    await openPicker();

    fireEvent.click(await option(widget));
    await writeSettles(client);

    expect(picker()).toBeTruthy();
    expect((await option(widget)).getAttribute("aria-busy")).toBe("true");

    const added = { ...linux, approvalNumber: 4, approved: [both, widget] };
    serveLinux(added);
    await rereadSettings(client);
    expect(picker()).toBeNull();
    within(await repositoryRow(widget)).getByText("Adding");

    serveLinux({ ...added, running: [both, widget] });
    await rereadSettings(client);
    expect((await repositoryRow(widget)).textContent).toBe(widget);
  });

  it("sends one change for two presses of a repository in the picker", async () => {
    serveLinux(linux);
    serveGithub([widget]);
    serveApproval(4);
    renderSettings(queryClient());
    await openPicker();
    const pick = await option(widget);
    serveLinux({ ...linux, approvalNumber: 4, approved: [both, widget] });

    await holdingNotifications(() => {
      act(() => {
        fireEvent.click(pick);
        fireEvent.click(pick);
      });
      return Promise.resolve();
    });

    await waitFor(() => expect(picker()).toBeNull());
    expect(callsOf("repositories")).toHaveLength(1);
  });

  it("sends one change for two presses of Remove", async () => {
    serveLinux({ ...linux, approved: [widget], running: [widget] });
    serveApproval(4);
    renderSettings(queryClient());
    const confirm = await openRemove(widget);
    serveLinux({
      ...linux,
      approvalNumber: 4,
      approved: [],
      running: [widget],
    });

    await holdingNotifications(() => {
      act(() => {
        fireEvent.click(confirm);
        fireEvent.click(confirm);
      });
      return Promise.resolve();
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(callsOf("repositories")).toHaveLength(1);
  });

  it("removes a confirmed repository, which stays listed while sandboxes still run it", async () => {
    const before = {
      ...linux,
      approved: [widget, both],
      running: [widget, both],
    };
    serveLinux(before);
    serveApproval(4);
    const client = queryClient();
    renderSettings(client);
    const confirm = await openRemove(widget);
    const removed = { ...before, approvalNumber: 4, approved: [both] };
    serveLinux(removed);

    fireEvent.click(confirm);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(callsOf("repositories").map((call) => call.body)).toEqual([
      {
        environmentId,
        turnOnCount: 4,
        bases: [{ os: "linux", baseVersionId: linuxVersion }],
        add: [],
        remove: [named(widget)],
      },
    ]);
    within(await repositoryRow(widget)).getByText("Removing");

    serveLinux({ ...removed, running: [both] });
    await rereadSettings(client);
    expect(screen.queryByText(widget)).toBeNull();
  });

  it("asks for the pick again, against the setup read anew, when the setup had changed", async () => {
    serveLinux(linux);
    serveGithub([widget]);
    state.accountResponses.set("repositories", {
      status: 409,
      body: { code: "setup_out_of_date" },
    });
    const client = queryClient();
    renderSettings(client);
    await openPicker();
    const pick = await option(widget);
    serveLinux({ ...linux, versionId: movedVersion, approvalNumber: 4 });

    fireEvent.click(pick);
    await screen.findByText("The setup changed. Pick the repository again.");
    expect(picker()).toBeTruthy();

    fireEvent.click(await option(widget));
    await act(() => callsReach(() => callsOf("repositories").length === 2));
    expect(callsOf("repositories")[1].body).toMatchObject({
      bases: [{ os: "linux", baseVersionId: movedVersion }],
    });
  });

  it("keeps the picker open, saying the setup was not saved, on a missing route", async () => {
    serveLinux(linux);
    serveGithub([widget]);
    state.accountResponses.set("repositories", missingRoute);
    renderSettings(queryClient());
    await openPicker();

    fireEvent.click(await option(widget));

    expect(await screen.findByText("Could not save setup.")).toBeTruthy();
    expect(picker()).toBeTruthy();
  });

  it("says under the list that a change was not saved, once its picker is dismissed", async () => {
    serveLinux(linux);
    serveGithub([widget]);
    state.accountResponses.set("repositories", missingRoute);
    renderSettings(queryClient());
    await openPicker();

    fireEvent.click(await option(widget));
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });

    const section = screen.getByRole("region", { name: "Repositories" });
    expect(await within(section).findByRole("alert")).toBeTruthy();
    expect(picker()).toBeNull();
  });

  async function expectBlocked(reason: string): Promise<void> {
    const add = await addButton();
    expect(add.disabled).toBe(true);
    const described = add.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(described)?.textContent).toBe(reason);
  }

  it("cannot add a repository before a script is set up", async () => {
    serveLinux({ ...linux, approved: null, running: [] });
    renderSettings(queryClient());

    await expectBlocked("Set up a script first.");
  });

  it("cannot add or remove a repository over an unsaved script", async () => {
    const body = platformBody(linux);
    serve("settings", {
      ...body,
      approved: { ...body.approved, script: "npm ci" },
    });
    state.accountResponses.set("windows-settings", missingRoute);
    renderSettings(queryClient());
    await repositoryRow(both);

    typeScript(scriptEditor("Linux"), "npm install");

    await expectBlocked("Save or undo your script changes first.");
    const menu = openMenu(
      screen.getByRole("button", { name: `Actions for ${both}` }),
    );
    expect(
      within(menu)
        .getByRole("menuitem", { name: "Remove" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("warns in the picker that waiting proposals will need proposing again", async () => {
    serve("settings", {
      ...platformBody(linux),
      waiting: settings.waiting,
    });
    state.accountResponses.set("windows-settings", missingRoute);
    serveGithub([widget]);
    renderSettings(queryClient());
    await openPicker();

    expect(
      await screen.findByText("Waiting proposals will need proposing again."),
    ).toBeTruthy();
  });

  it("lists the repositories of every connected, unsuspended GitHub account, and searches them ignoring case", async () => {
    serveLinux(linux);
    serveGithub(["Acme/Widget", "Acme/Gadget"]);
    serve("connector-services", {
      connectors: [
        githubRow(
          [
            githubAccount(1, { accountLogin: "Acme" }),
            githubAccount(2, { accountLogin: "paused" }),
            githubAccount(3, {
              accountLogin: "pending",
              status: "awaiting_approval",
            }),
            githubAccount(4, { accountLogin: "globex" }),
          ],
          true,
        ),
      ],
    });
    serve("installations", {
      installations: [
        installation("100", "stranger", false),
        installation("101", "acme", false),
        installation("102", "paused", true),
        installation("103", "pending", false),
        installation("104", "globex", false),
      ],
    });
    serve("github-repositories:104:1", repositoryPage(["globex/rocket"], null));
    renderSettings(queryClient());
    await openPicker();
    await option("Acme/Widget");
    await option("globex/rocket");
    await waitFor(() =>
      expect(screen.queryByRole("status", { name: "Loading" })).toBeNull(),
    );
    expect(repositoryReads()).toEqual([
      "github-repositories:101:1",
      "github-repositories:104:1",
    ]);

    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "gADG" },
    });

    expect(
      screen.getAllByRole("option").map((item) => item.textContent),
    ).toEqual(["Acme/Gadget"]);
  });

  it("asks a person with no linked GitHub account to link one", async () => {
    serveLinux(linux);
    serveGithub([]);
    state.accountResponses.set("installations", {
      status: 403,
      body: { code: "github_link_inactive" },
    });
    renderSettings(queryClient());
    await openPicker();

    expect(
      await screen.findByText("Link your GitHub account to see repositories."),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Manage GitHub access" }),
    ).toBeTruthy();
  });

  it("loads the list on Retry after it could not be read", async () => {
    serveLinux(linux);
    serveGithub([widget]);
    state.accountResponses.set("github-repositories:101:1", {
      status: 500,
      body: {},
    });
    renderSettings(queryClient());
    await openPicker();
    expect(await screen.findByText("Couldn't load repositories.")).toBeTruthy();

    serveGithub([widget]);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await option(widget)).toBeTruthy();
  });

  it("reads the next page only once the list is scrolled to its end", async () => {
    const heights = [
      vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(1000),
      vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(200),
    ];
    onTestFinished(() => {
      for (const height of heights) height.mockRestore();
    });
    serveLinux(linux);
    serveGithub([]);
    serve("github-repositories:101:1", repositoryPage([widget], 2));
    serve("github-repositories:101:2", repositoryPage(["acme/later"], null));
    const client = queryClient();
    renderSettings(client);
    await openPicker();
    await option(widget);
    expect(client.isFetching()).toBe(0);
    expect(repositoryReads()).toEqual(["github-repositories:101:1"]);

    fireEvent.scroll(screen.getByRole("listbox", { name: "Repositories" }), {
      target: { scrollTop: 800 },
    });

    expect(await option("acme/later")).toBeTruthy();
    expect(repositoryReads()).toEqual([
      "github-repositories:101:1",
      "github-repositories:101:2",
    ]);
  });

  function serveScripted(platform: PlatformFixture): void {
    const body = platformBody(platform);
    serve("settings", {
      ...body,
      approved: { ...body.approved, script: "npm ci" },
    });
    state.accountResponses.set("windows-settings", missingRoute);
  }

  /** Answers the held change with what "repositories" now serves. */
  function answerHeldChange(): void {
    const reply = state.accountResponses.get("repositories");
    if (reply === undefined) throw new Error("no reply for the held change");
    act(() => {
      state.heldActionResolvers[0]({
        status: reply.status,
        text: JSON.stringify(reply.body),
      });
    });
  }

  const repositoryChanges = [
    {
      change: "an add",
      start: async () => {
        await openPicker();
        fireEvent.click(await option(widget));
      },
      dismissed: () => screen.getByRole("combobox"),
      approved: [both, widget],
    },
    {
      change: "a remove",
      start: async () => {
        fireEvent.click(await openRemove(both));
      },
      dismissed: () => screen.getByRole("dialog"),
      approved: [],
    },
  ];

  it.each(repositoryChanges)(
    "locks the script box from $change until the settings shown have it",
    async ({ start, approved }) => {
      serveScripted(linux);
      serveGithub([widget]);
      serveApproval(4);
      state.heldOperations.add("repositories");
      const client = queryClient();
      renderSettings(client);
      await repositoryRow(both);
      const editor = scriptEditor("Linux");
      // Enter goes through the editor's own commands, which a read-only box refuses.
      const pressEnter = () => fireEvent.keyDown(editor, { key: "Enter" });
      await start();
      await act(() => callsReach(() => callsOf("repositories").length > 0));
      pressEnter();
      expect(scriptText(editor)).toBe("npm ci");

      answerHeldChange();
      await writeSettles(client);
      pressEnter();
      expect(scriptText(editor)).toBe("npm ci");

      serveScripted({
        ...linux,
        versionId: movedVersion,
        approvalNumber: 4,
        approved,
      });
      // Saving waits for the new approved version's read.
      const read = approvedVersionRead();
      serve("version", {
        ...read,
        version: { ...read.version, versionId: movedVersion },
      });
      await rereadSettings(client);
      pressEnter();
      expect(scriptText(editor)).not.toBe("npm ci");
      expect(screen.queryByText("Setup changed")).toBeNull();
      await waitFor(() => expect(saveButton().disabled).toBe(false));
      fireEvent.click(saveButton());
      await act(() => callsReach(() => callsOf("edit").length > 0));
      expect(callsOf("edit")[0].body).toMatchObject({
        baseVersionId: movedVersion,
      });
    },
  );

  /** The page's environment can be unread for a while, with no section drawn. */
  function UnreadablePage(props: { readonly environmentId: string | null }) {
    const setup = useSandboxSetupTab(props.environmentId);
    return props.environmentId === null ? null : (
      <SandboxSetupSettingsSection
        environmentId={props.environmentId}
        setup={setup}
        onNewTask={{ linux: null, windows: null }}
        beforeFixOpen={null}
      />
    );
  }

  function unreadablePage(client: QueryClient, id: string | null) {
    return (
      <QueryClientProvider client={client}>
        <UnreadablePage environmentId={id} />
      </QueryClientProvider>
    );
  }

  it.each([
    { answers: "still cached", removed: false },
    { answers: "gone from the cache", removed: true },
  ])(
    "keeps the script box locked through an unread environment until the settings have the change, the setup's answers $answers",
    async ({ removed }) => {
      serveScripted(linux);
      serveGithub([widget]);
      serveApproval(4);
      const client = queryClient();
      const view = render(unreadablePage(client, environmentId));
      await openPicker();
      fireEvent.click(await option(widget));
      await writeSettles(client);

      view.rerender(unreadablePage(client, null));
      if (removed)
        act(() => {
          client.removeQueries({
            queryKey: sandboxSetupQueryKeys.environment(
              "setup-user",
              environmentId,
            ),
          });
        });
      view.rerender(unreadablePage(client, environmentId));
      await repositoryRow(both);
      const editor = scriptEditor("Linux");
      const pressEnter = () => fireEvent.keyDown(editor, { key: "Enter" });
      pressEnter();
      expect(scriptText(editor)).toBe("npm ci");

      serveScripted({
        ...linux,
        versionId: movedVersion,
        approvalNumber: 4,
        approved: [both, widget],
      });
      await rereadSettings(client);
      pressEnter();
      expect(scriptText(editor)).not.toBe("npm ci");
    },
  );

  it("says a repository change failed while its environment was unread, once it is read again", async () => {
    serveLinux(linux);
    serveGithub([widget]);
    state.heldOperations.add("repositories");
    const client = queryClient();
    const view = render(unreadablePage(client, environmentId));
    await openPicker();
    fireEvent.click(await option(widget));
    await act(() => callsReach(() => callsOf("repositories").length > 0));

    view.rerender(unreadablePage(client, null));
    state.accountResponses.set("repositories", missingRoute);
    answerHeldChange();
    await waitFor(() => expect(client.isMutating()).toBe(0));
    view.rerender(unreadablePage(client, environmentId));

    const section = await screen.findByRole("region", {
      name: "Repositories",
    });
    expect((await within(section).findByRole("alert")).textContent).toContain(
      "Could not save setup.",
    );
    expect((await addButton()).getAttribute("aria-busy")).toBe("false");
  });

  /** Shows the box of a Windows whose settings never loaded. */
  async function openFailedWindows(): Promise<void> {
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "Windows" }), {
      button: 0,
    });
    expect(screen.getByText("Could not load setup.")).toBeTruthy();
  }

  it("cannot change repositories while a platform's settings could not be read, until Retry reads them", async () => {
    serveLinux(linux);
    state.accountResponses.set("windows-settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    serveGithub([widget]);
    serveApproval(4);
    renderSettings(queryClient());
    await openFailedWindows();
    const add = await addButton();
    expect(add.disabled).toBe(true);
    const menu = openMenu(
      screen.getByRole("button", { name: `Actions for ${both}` }),
    );
    const remove = within(menu).getByRole("menuitem", { name: "Remove" });
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    closeMenu(menu);
    expect(screen.queryByText("Set up a script first.")).toBeNull();
    expect(callsOf("repositories")).toHaveLength(0);

    serve(
      "windows-settings",
      platformBody({ ...linux, versionId: windowsVersion }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(add.disabled).toBe(false));
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    await openPicker();
    fireEvent.click(await option(widget));
    await act(() => callsReach(() => callsOf("repositories").length > 0));
    expect(callsOf("repositories")[0].body).toMatchObject({
      bases: [
        { os: "linux", baseVersionId: linuxVersion },
        { os: "windows", baseVersionId: windowsVersion },
      ],
    });
  });

  it("reads every failed read again on one Retry, and nothing else", async () => {
    const settingsReads = () => {
      const windows = callsOf("settings").filter(isWindowsRequest).length;
      return { linux: callsOf("settings").length - windows, windows };
    };
    serve("settings", platformBody(linux));
    state.accountResponses.set("windows-settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    state.buildsReply = "unavailable";
    const client = queryClient();
    renderSettings(client);
    await openFailedWindows();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const settingsBefore = settingsReads();
    const buildsBefore = state.buildListCalls.length;

    serveBoth(linux, linux);
    state.buildsReply = "ok";
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() =>
      expect(screen.queryByText("Could not load setup.")).toBeNull(),
    );
    expect(settingsReads()).toEqual({
      linux: settingsBefore.linux,
      windows: settingsBefore.windows + 1,
    });
    expect(state.buildListCalls).toHaveLength(buildsBefore + 1);
  });

  it("shows no error for a failed read of a platform whose setup is off", async () => {
    serve("settings", platformBody(linux));
    serve("windows-settings", {
      ...platformBody(linux),
      setup: { enabled: false, turnOnCount: 4 },
    });
    const client = queryClient();
    renderSettings(client);
    await repositoryRow(both);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const windowsReads = callsOf("settings").filter(isWindowsRequest).length;

    state.accountResponses.set("windows-settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    await rereadSettings(client);

    expect(callsOf("settings").filter(isWindowsRequest)).toHaveLength(
      windowsReads + 1,
    );
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(await repositoryRow(both)).toBeTruthy();
  });

  it("does not ask for a script while a platform's settings are still loading", async () => {
    const unapproved = platformBody({ ...linux, approved: null, running: [] });
    state.heldOperations.add("settings");
    renderSettings(queryClient());
    await act(() => callsReach(() => callsOf("settings").length === 2));
    const windows = callsOf("settings").findIndex(isWindowsRequest);
    const answer = (index: number) =>
      act(() => {
        state.heldSettingsResolvers[index]({
          status: 200,
          text: JSON.stringify(unapproved),
        });
      });

    answer(windows);
    expect((await addButton()).disabled).toBe(true);
    expect(screen.queryByText("Set up a script first.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

    answer(1 - windows);
    expect(await screen.findByText("Set up a script first.")).toBeTruthy();
  });

  it.each([
    { when: "the removal lands", dismissed: false },
    { when: "the dialog is dismissed while it is written", dismissed: true },
  ])(
    'moves focus to "Add repository" after Remove, when $when',
    async ({ dismissed }) => {
      const user = userEvent.setup();
      const before = { ...linux, approved: [widget], running: [widget] };
      serveLinux(before);
      serveApproval(4);
      if (dismissed) state.heldOperations.add("repositories");
      renderSettings(queryClient());
      await repositoryRow(widget);
      const add = await addButton();
      screen.getByRole("button", { name: `Actions for ${widget}` }).focus();
      await user.keyboard("{Enter}");
      await user.keyboard("{Enter}");
      await screen.findByRole("dialog", { name: `Remove ${widget}?` });
      serveLinux({ ...before, approvalNumber: 4, approved: [] });
      await user.tab();
      await user.keyboard("{Enter}");
      if (dismissed) await user.keyboard("{Escape}");

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(add));
      if (!dismissed) return;
      answerHeldChange();
      expect(
        await within(await repositoryRow(widget)).findByText("Removing"),
      ).toBeTruthy();
      expect(document.activeElement).toBe(add);
    },
  );

  it("reads a 403 for anything but an unlinked account as a failed read", async () => {
    serveLinux(linux);
    serveGithub([]);
    state.accountResponses.set("installations", {
      status: 403,
      body: { code: "forbidden" },
    });
    renderSettings(queryClient());
    await openPicker();

    expect(await screen.findByText("Couldn't load repositories.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(
      screen.queryByText("Link your GitHub account to see repositories."),
    ).toBeNull();
  });

  it.each([
    { moment: "while it is being sent", held: true },
    { moment: "until the settings shown have it", held: false },
  ])("takes no other repository change $moment", async ({ held }) => {
    const other = "acme/other";
    serveLinux(linux);
    serveGithub([widget, other]);
    serveApproval(4);
    if (held) state.heldOperations.add("repositories");
    const client = queryClient();
    renderSettings(client);
    await openPicker();

    fireEvent.click(await option(widget));
    if (held)
      await act(() => callsReach(() => callsOf("repositories").length > 0));
    else await writeSettles(client);

    const next = await option(other);
    expect(next.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(next);
    // A second change would reach the service before this read's answer does.
    await rereadSettings(client);
    expect(callsOf("repositories")).toHaveLength(1);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    const menu = openMenu(
      screen.getByRole("button", { name: `Actions for ${both}` }),
    );
    expect(
      within(menu)
        .getByRole("menuitem", { name: "Remove" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  /** Adds `widget` and leaves its picker, with the change written. */
  async function addWidget(client: QueryClient): Promise<void> {
    await openPicker();
    fireEvent.click(await option(widget));
    await writeSettles(client);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
  }

  const widgetAdded = {
    ...linux,
    approvalNumber: 4,
    approved: [both, widget],
  };

  it("keeps a change waiting while a platform's settings cannot be read, until a later read answers", async () => {
    serveBoth(linux, linux);
    serveGithub([widget]);
    serveApprovals(["linux", "windows"], 4);
    const client = queryClient();
    renderSettings(client);
    await addWidget(client);

    serve("settings", platformBody(widgetAdded));
    state.accountResponses.set("windows-settings", {
      status: 500,
      body: { statusCode: 500 },
    });
    await rereadSettings(client);
    const add = await addButton();
    expect(add.getAttribute("aria-busy")).toBe("true");

    serveBoth(widgetAdded, widgetAdded);
    await rereadSettings(client);
    expect(add.getAttribute("aria-busy")).toBe("false");
  });

  function answered(body: unknown) {
    return { status: 200, body };
  }

  it.each([
    {
      read: "a later approval",
      systems: ["linux"] as const,
      next: answered(platformBody({ ...widgetAdded, approvalNumber: 5 })),
      outcome: "stops showing",
      busy: "false",
    },
    {
      read: "a new turn-on",
      systems: ["linux"] as const,
      next: answered({
        ...platformBody({ ...widgetAdded, approvalNumber: 1 }),
        setup: { enabled: true, turnOnCount: 5 },
      }),
      outcome: "stops showing",
      busy: "false",
    },
    {
      read: "one platform's setup off",
      systems: ["linux", "windows"] as const,
      next: answered({
        ...platformBody(linux),
        setup: { enabled: false, turnOnCount: 4 },
      }),
      outcome: "stops showing",
      busy: "false",
    },
    {
      read: "one platform's setup gone",
      systems: ["linux", "windows"] as const,
      next: missingRoute,
      outcome: "stops showing",
      busy: "false",
    },
    {
      read: "an earlier turn-on",
      systems: ["linux"] as const,
      next: answered({
        ...platformBody({ ...widgetAdded, approvalNumber: 9 }),
        setup: { enabled: true, turnOnCount: 3 },
      }),
      outcome: "still shows",
      busy: "true",
    },
  ])(
    '$outcome "Add repository" busy after an add once a read has $read',
    async ({ systems, next, busy }) => {
      const windows = systems.some((os) => os === "windows");
      if (windows) serveBoth(linux, linux);
      else serveLinux(linux);
      serveGithub([widget]);
      serveApprovals(systems, 4);
      const client = queryClient();
      renderSettings(client);
      await addWidget(client);
      expect((await addButton()).getAttribute("aria-busy")).toBe("true");

      if (windows) serveBoth(linux, widgetAdded);
      state.accountResponses.set("settings", next);
      await rereadSettings(client);

      expect((await addButton()).getAttribute("aria-busy")).toBe(busy);
    },
  );

  it.each(repositoryChanges)(
    'shows "Add repository" busy from $change until the settings shown have it',
    async ({ start, dismissed, approved }) => {
      serveLinux(linux);
      serveGithub([widget]);
      serveApproval(4);
      state.heldOperations.add("repositories");
      const client = queryClient();
      renderSettings(client);
      await start();
      await act(() => callsReach(() => callsOf("repositories").length > 0));
      fireEvent.keyDown(dismissed(), { key: "Escape" });
      const expectBusy = async () => {
        const add = await addButton();
        expect(add.getAttribute("aria-busy")).toBe("true");
        expect(add.getAttribute("aria-disabled")).toBe("true");
        // The plus icon is an svg; the spinner that takes its place is not.
        expect(add.querySelector("svg")).toBeNull();
        expect(add.querySelector("span[aria-hidden]")).not.toBeNull();
        fireEvent.click(add);
        expect(screen.queryByRole("dialog")).toBeNull();
      };
      await expectBusy();

      answerHeldChange();
      await writeSettles(client);
      await expectBusy();

      state.accountResponses.set("settings", {
        status: 500,
        body: { statusCode: 500 },
      });
      await rereadSettings(client);
      await expectBusy();

      serveLinux({ ...linux, approvalNumber: 4, approved });
      await rereadSettings(client);
      const add = await addButton();
      expect(add.getAttribute("aria-busy")).toBe("false");
      expect(add.getAttribute("aria-disabled")).toBeNull();
      expect(add.querySelector("svg")).not.toBeNull();
      expect(add.querySelector("span[aria-hidden]")).toBeNull();
      await openPicker();
      expect(picker()).toBeTruthy();
    },
  );

  it.each([
    {
      when: "the right to edit is lost",
      lose: async (client: QueryClient) => {
        serve("settings", { ...platformBody(linux), canEdit: false });
        await rereadSettings(client);
      },
      regain: async (client: QueryClient) => {
        serveScripted(linux);
        await rereadSettings(client);
      },
    },
    {
      when: "a script draft starts",
      lose: () => {
        typeScript(scriptEditor("Linux"), "npm install");
        return Promise.resolve();
      },
      regain: () => {
        typeScript(scriptEditor("Linux"), "npm ci");
        return Promise.resolve();
      },
    },
  ])("closes the picker for good when $when", async ({ lose, regain }) => {
    serveScripted(linux);
    serveGithub([widget]);
    const client = queryClient();
    renderSettings(client);
    await openPicker();
    await option(widget);

    await lose(client);
    expect(picker()).toBeNull();

    await regain(client);
    expect((await addButton()).disabled).toBe(false);
    expect(picker()).toBeNull();
  });
});
