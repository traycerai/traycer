/**
 * The script's History in the Setup tab: its versions, the picked one and its
 * builds.
 */
import {
  approvedSettings,
  approvedVersionRead,
  callsReach,
  editorView,
  installSandboxSetupHooks,
  proposalBuild,
  queryClient,
  refetchAndRender,
  renderSettings,
  scriptEditor,
  scriptText,
  state,
  typeScript,
  type PlatformLabel,
} from "./sandbox-setup-boundary-test-support";
import { environmentId } from "./sandbox-setup-settings-page-test-support";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import type { QueryClient } from "@tanstack/react-query";
import { sandboxSetupBuildAnchor } from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

// Local times around midday, so the day each falls on holds in any time zone.
const NOW = new Date(2026, 11, 10, 12, 0).getTime();
const TODAY_11 = new Date(2026, 11, 10, 11, 0).getTime();
const TODAY_10 = new Date(2026, 11, 10, 10, 0).getTime();
const TODAY_9 = new Date(2026, 11, 10, 9, 0).getTime();
const YESTERDAY_15 = new Date(2026, 11, 9, 15, 0).getTime();
const YESTERDAY_8 = new Date(2026, 11, 9, 8, 0).getTime();
const EARLIER = new Date(2026, 11, 1, 13, 0).getTime();
const EARLIEST = new Date(2026, 10, 20, 14, 0).getTime();

const clockFormat = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});
const dayFormat = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "long",
});

const A = "aaaaaaaa-1111-4111-8111-111111111111";
const B = "bbbbbbbb-1111-4111-8111-111111111111";
const C = "cccccccc-1111-4111-8111-111111111111";
const D = "dddddddd-1111-4111-8111-111111111111";
const E = "eeeeeeee-1111-4111-8111-111111111111";
const F = "ffffffff-1111-4111-8111-111111111111";
const G = "abababab-1111-4111-8111-111111111111";

const me = {
  userId: "99999999-9999-4999-8999-999999999999",
  displayName: "Me Myself",
};
const ada = {
  userId: "88888888-8888-4888-8888-888888888888",
  displayName: "Ada",
};

interface SavedVersion {
  readonly versionId: string;
  readonly approvalNumber: number;
  readonly approvedAt: string;
  readonly approver: typeof me;
  readonly repositories: readonly never[];
}

function saved(
  versionId: string,
  at: number,
  approver: typeof me,
): SavedVersion {
  return {
    versionId,
    approvalNumber: 1,
    approvedAt: new Date(at).toISOString(),
    approver,
    repositories: [],
  };
}

/** The newest of `history` is the approved version. */
function settingsAnswer(
  history: readonly SavedVersion[],
  inUse: string | null,
  canEdit: boolean,
) {
  return {
    status: 200,
    body: {
      ...approvedSettings,
      canEdit,
      approved: { ...history[0], script: canEdit ? "echo approved\n" : null },
      running:
        inUse === null
          ? null
          : {
              versionId: inUse,
              approvalNumber: 1,
              buildNumber: 1,
              heldLock: null,
              repositories: [],
            },
      history,
    },
  };
}

function answerSettings(
  history: readonly SavedVersion[],
  inUse: string | null,
  canEdit: boolean,
): void {
  state.accountResponses.set(
    "settings",
    settingsAnswer(history, inUse, canEdit),
  );
}

function built(versionId: string, at: number): SandboxSetupBuild {
  return {
    ...proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "built",
      failureKind: null,
    }),
    buildId: `${versionId}-${at}`,
    startedAt: at,
    endedAt: at,
  };
}

function failed(
  versionId: string,
  at: number,
  failureKind: "script" | "platform",
): SandboxSetupBuild {
  return {
    ...proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "failed",
      failureKind,
    }),
    buildId: `${versionId}-${at}`,
    startedAt: at,
    endedAt: at,
  };
}

function running(versionId: string, at: number): SandboxSetupBuild {
  return {
    ...proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "running",
      failureKind: null,
    }),
    buildId: `${versionId}-${at}`,
    startedAt: at,
    endedAt: null,
  };
}

function nothingNew(versionId: string, at: number): SandboxSetupBuild {
  return {
    ...proposalBuild({
      versionId,
      os: "linux",
      turnOnCount: 4,
      state: "nothing-new",
      failureKind: null,
    }),
    buildId: `${versionId}-${at}`,
    startedAt: at,
    endedAt: at,
  };
}

async function openHistory(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: "History" }));
}

function box(): HTMLElement {
  return screen.getByRole("region", { name: "Setup script" });
}

/** The list's row for the version listed at `at`. */
function versionRow(at: number): HTMLElement {
  const row = within(box())
    .getAllByRole("button")
    .find((button) => button.textContent.startsWith(clockFormat.format(at)));
  if (row === undefined) throw new Error("Version row is missing");
  return row;
}

function pick(at: number): void {
  fireEvent.click(versionRow(at));
}

function openPart(name: RegExp): void {
  fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });
}

/** The pane of the version listed at `at` on `day`. */
function shownVersion(day: string, at: number): HTMLElement {
  return within(box()).getByRole("region", {
    name: `${day}, ${clockFormat.format(at)}`,
  });
}

function openSystem(label: PlatformLabel): void {
  fireEvent.mouseDown(screen.getByRole("tab", { name: label }), { button: 0 });
}

function linkToBuild(os: SandboxSetupBuild["os"]) {
  return act(() =>
    useSettingsSearchStore
      .getState()
      .requestReveal("sandboxes", sandboxSetupBuildAnchor(os)),
  );
}

/**
 * The tab, reached by a link to a Linux build and still without its builds
 * when the request for the link is given up.
 */
async function renderGivenUpLink() {
  answerSettings([saved(B, TODAY_10, me), saved(A, TODAY_9, ada)], A, true);
  state.accountResponses.set(
    "windows-settings",
    settingsAnswer([saved(C, TODAY_10, me)], C, true),
  );
  state.builds = [built(A, TODAY_11), built(B, TODAY_10)];
  state.buildsReply = "no-response";
  const request = useSettingsSearchStore
    .getState()
    .requestReveal("sandboxes", sandboxSetupBuildAnchor("linux"));
  const client = queryClient();
  renderSettings(client);
  await screen.findByRole("button", { name: "History" });
  act(() => useSettingsSearchStore.getState().clearReveal(request));
  return client;
}

async function answerBuilds(client: QueryClient) {
  state.buildsReply = "ok";
  vi.setSystemTime(NOW + 4_000);
  await refetchAndRender(client, {});
}

function buildRows(): HTMLElement[] {
  return within(box()).getAllByRole("listitem");
}

/** B in use above the older A, which the person is about to go back to. */
const beforeGoingBack = [saved(B, TODAY_10, me), saved(A, TODAY_9, ada)];
/** Going back to A saved it again as C. */
const afterGoingBack = [saved(C, TODAY_11, me), ...beforeGoingBack];

async function renderOlderVersion(): Promise<QueryClient> {
  answerSettings(beforeGoingBack, B, true);
  state.builds = [built(B, TODAY_10), built(A, TODAY_9)];
  state.savedVersionId = C;
  const client = queryClient();
  renderSettings(client);
  await openHistory();
  pick(TODAY_9);
  await screen.findByRole("button", { name: "Use this version" });
  return client;
}

function useThisVersion(): HTMLButtonElement | null {
  return screen.queryByRole<HTMLButtonElement>("button", {
    name: "Use this version",
  });
}

function pressUseThisVersion(): void {
  fireEvent.click(screen.getByRole("button", { name: "Use this version" }));
}

/** Resolves once the press's write and the reads it waits on are over. */
function pressSettles(client: QueryClient): Promise<void> {
  return new Promise((resolve) => {
    const unsubscribe = client.getMutationCache().subscribe(() => {
      if (client.isMutating() > 0) return;
      unsubscribe();
      resolve();
    });
  });
}

/**
 * Presses twice before the first press is drawn, with the Settings reads that
 * follow held back.
 */
async function pressAndHoldReads(): Promise<void> {
  state.heldOperations.add("settings");
  const before = state.accountCalls.length;
  const reading = callsReach(() => state.accountCalls.length > before);
  await act(async () => {
    pressUseThisVersion();
    pressUseThisVersion();
    await reading;
  });
}

/** Answers both systems' held reads with the list that names C. */
async function answerHeldReads(client: QueryClient): Promise<void> {
  const settled = pressSettles(client);
  const { status, body } = settingsAnswer(afterGoingBack, B, true);
  await act(async () => {
    for (const resolve of state.heldSettingsResolvers)
      resolve({ status, text: JSON.stringify(body) });
    await settled;
  });
}

installSandboxSetupHooks();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  state.userId = me.userId;
});

afterEach(() => {
  vi.useRealTimers();
  useSettingsSearchStore.setState({ pendingReveal: null });
});

describe("the Setup script's History", () => {
  it("lists the saved versions by day, with who saved each and what became of its builds", async () => {
    answerSettings(
      [
        saved(A, TODAY_11, me),
        saved(G, TODAY_10, ada),
        saved(B, TODAY_9, ada),
        saved(C, YESTERDAY_15, ada),
        saved(F, YESTERDAY_8, me),
        saved(D, EARLIER, me),
        saved(E, EARLIEST, ada),
      ],
      B,
      true,
    );
    state.builds = [
      running(A, TODAY_11),
      built(B, TODAY_9),
      failed(C, YESTERDAY_15, "script"),
      built(C, YESTERDAY_8),
      nothingNew(F, YESTERDAY_8),
      built(D, EARLIER + 2),
      built(D, EARLIER + 1),
      built(D, EARLIER),
      failed(D, EARLIER - 1, "script"),
      failed(E, EARLIEST, "script"),
    ];
    renderSettings(queryClient());
    await openHistory();
    await screen.findByText("built 3 times", { exact: false });

    const days = within(box())
      .getAllByRole("region")
      .map((region) => region.getAttribute("aria-label"));
    expect(days.slice(0, 4)).toEqual([
      "Today",
      "Yesterday",
      dayFormat.format(EARLIER),
      dayFormat.format(EARLIEST),
    ]);
    const rows = (day: string) =>
      within(within(box()).getByRole("region", { name: day }))
        .getAllByRole("button")
        .map((row) => row.textContent);
    expect(rows("Today")).toEqual([
      `${clockFormat.format(TODAY_11)}Buildingby you`,
      `${clockFormat.format(TODAY_10)}by Ada`,
      `${clockFormat.format(TODAY_9)}In useby Ada · built once`,
    ]);
    expect(rows("Yesterday")).toEqual([
      `${clockFormat.format(YESTERDAY_15)}Failedby Ada · built once`,
      `${clockFormat.format(YESTERDAY_8)}by you`,
    ]);
    expect(rows(dayFormat.format(EARLIER))).toEqual([
      `${clockFormat.format(EARLIER)}by you · built 3 times`,
    ]);
    expect(rows(dayFormat.format(EARLIEST))).toEqual([
      `${clockFormat.format(EARLIEST)}Failedby Ada · did not build`,
    ]);
  });

  it("lists a version the settings do not name at its first build's time, with each build's log", async () => {
    answerSettings([saved(A, TODAY_11, me)], A, true);
    const first = built(B, YESTERDAY_8);
    state.builds = [built(B, TODAY_10), first];
    state.logPages.set(null, {
      text: "first build output\n",
      before: null,
      detail: null,
    });
    renderSettings(queryClient());
    await openHistory();
    await screen.findByText("built twice");

    expect(
      within(
        within(box()).getByRole("region", { name: "Yesterday" }),
      ).getByRole("button").textContent,
    ).toBe(`${clockFormat.format(YESTERDAY_8)}built twice`);
    pick(YESTERDAY_8);
    openPart(/^Builds/);
    fireEvent.click(screen.getByRole("button", { name: "Log from yesterday" }));
    expect(await screen.findByText("first build output")).toBeTruthy();
    expect(state.logReads).toEqual([
      { environmentId, buildId: first.buildId, before: null },
    ]);
  });

  it("shows what the picked version changed, and its script read only", async () => {
    answerSettings([saved(A, TODAY_11, me), saved(B, TODAY_9, ada)], A, true);
    const read = approvedVersionRead();
    state.accountResponses.set("version", {
      status: 200,
      body: { ...read, version: { ...read.version, versionId: B } },
    });
    renderSettings(queryClient());
    await openHistory();
    pick(TODAY_9);

    expect(await screen.findByText(/-echo base \+echo proposed/)).toBeTruthy();
    openPart(/^Script$/);
    const script = await screen.findByRole("textbox", {
      name: "Saved script (Linux)",
    });
    expect(scriptText(script)).toBe(read.version.content.script);
    expect(editorView(script).state.readOnly).toBe(true);
  });

  it("says why each build ran and how it ended", async () => {
    answerSettings([saved(A, TODAY_11, me)], A, true);
    const reasons = [
      ["approved", "Script saved"],
      ["rebuild", "Rebuild pressed"],
      ["broken-image", "Traycer replaced the image"],
      ["chosen-versions", "Newer tool versions"],
      ["default-branch-version", "A repository changed a tool version"],
      ["failed-version", "A tool version did not work"],
      ["a-reason-added-later", ""],
    ];
    state.builds = [
      ...reasons.map(([reason], index) => ({
        ...built(A, TODAY_10 - index),
        reason,
        costMillicredits: 10,
      })),
      { ...failed(A, TODAY_9, "script"), costMillicredits: 10 },
    ];
    renderSettings(queryClient());
    await openHistory();
    await screen.findByText("built 7 times", { exact: false });
    openPart(/^Builds/);

    const rows = buildRows();
    expect(rows.map((row) => row.textContent)).toEqual([
      ...reasons.map(([, words]) => `2h ago${words}Log`),
      "3h agoScript savedLog",
    ]);
    expect(within(rows[0]).getByRole("img", { name: "Built" })).toBeTruthy();
    expect(
      within(rows[reasons.length]).getByRole("img", { name: "Failed" }),
    ).toBeTruthy();
  });

  it("totals what a version's finished builds cost", async () => {
    answerSettings(
      [saved(A, TODAY_11, me), saved(B, TODAY_9, ada), saved(C, EARLIER, me)],
      A,
      true,
    );
    const costing = (build: SandboxSetupBuild, costMillicredits: number) => ({
      ...build,
      costMillicredits,
    });
    state.builds = [
      costing(built(A, TODAY_11), 10),
      costing(built(A, TODAY_11 - 1), 20),
      costing(built(A, TODAY_11 - 2), 10),
      costing(built(B, TODAY_9), 20),
      costing(running(C, EARLIER + 2), 500),
      costing(built(C, EARLIER + 1), 10),
      costing(built(C, EARLIER), 20),
    ];
    renderSettings(queryClient());
    await openHistory();
    await screen.findByText("built 3 times", { exact: false });
    openPart(/^Builds/);

    expect(
      screen.getByText(
        "These 3 builds cost 0.04 credits, once. Keeping images is free.",
      ),
    ).toBeTruthy();
    pick(TODAY_9);
    expect(
      screen.getByText(
        "This build cost 0.02 credits, once. Keeping images is free.",
      ),
    ).toBeTruthy();
    pick(EARLIER);
    expect(
      screen.getByText(
        "The 2 finished builds cost 0.03 credits, once. Keeping images is free.",
      ),
    ).toBeTruthy();
  });

  it("goes back to a version's newest built image, only where there is one to go back to", async () => {
    const history = [
      saved(A, TODAY_11, me),
      saved(B, TODAY_9, ada),
      saved(C, EARLIER, me),
    ];
    answerSettings(history, A, true);
    const newestBuilt = built(B, TODAY_9 - 1);
    state.builds = [
      built(A, TODAY_11),
      failed(B, TODAY_9, "platform"),
      newestBuilt,
      built(B, TODAY_9 - 2),
      failed(C, EARLIER, "script"),
    ];
    const client = queryClient();
    renderSettings(client);
    await openHistory();
    await screen.findByText("built twice", { exact: false });
    const use = () =>
      screen.queryByRole("button", { name: "Use this version" });

    // The version in use, then one that never built.
    expect(use()).toBeNull();
    pick(EARLIER);
    expect(use()).toBeNull();
    pick(TODAY_9);
    const sent = callsReach(() => state.selectedBuilds.length > 0);
    fireEvent.click(screen.getByRole("button", { name: "Use this version" }));
    await act(() => sent);
    expect(state.selectedBuilds).toEqual([
      { environmentId, buildId: newestBuilt.buildId, turnOnCount: 4 },
    ]);

    answerSettings(history, A, false);
    await refetchAndRender(client, {});
    expect(versionRow(TODAY_9).getAttribute("aria-current")).toBe("true");
    expect(use()).toBeNull();
  });

  it("stays busy until the version a press saved is listed, then shows it", async () => {
    const client = await renderOlderVersion();
    await pressAndHoldReads();

    expect(useThisVersion()?.disabled).toBe(true);
    expect(useThisVersion()?.getAttribute("aria-busy")).toBe("true");
    await answerHeldReads(client);

    expect(state.selectedBuilds).toHaveLength(1);
    expect(shownVersion("Today", TODAY_11)).toBeTruthy();
    expect(versionRow(TODAY_11).getAttribute("aria-current")).toBe("true");
    expect(versionRow(TODAY_11).textContent).toContain("Building");
    expect(useThisVersion()).toBeNull();
  });

  it("leaves a person on the version they pick while a press is out", async () => {
    const client = await renderOlderVersion();
    await pressAndHoldReads();

    pick(TODAY_10);
    await answerHeldReads(client);

    expect(versionRow(TODAY_11).getAttribute("aria-current")).toBe("false");
    expect(versionRow(TODAY_10).getAttribute("aria-current")).toBe("true");
  });

  it.each([
    {
      outcome: "frees the button on a version that list lacks",
      history: beforeGoingBack,
      shownAt: TODAY_9,
      disabled: false,
    },
    {
      outcome: "shows the saved version that list names",
      history: afterGoingBack,
      shownAt: TODAY_11,
      disabled: null,
    },
  ])(
    "stays busy after a failed read until a later one, which $outcome",
    async ({ history, shownAt, disabled }) => {
      const client = await renderOlderVersion();
      state.accountResponses.set("settings", {
        status: 500,
        body: { statusCode: 500 },
      });
      const settled = pressSettles(client);
      pressUseThisVersion();
      await act(() => settled);

      expect(useThisVersion()?.disabled).toBe(true);
      expect(useThisVersion()?.getAttribute("aria-busy")).toBe("true");

      vi.setSystemTime(NOW + 1_000);
      answerSettings(history, B, true);
      await refetchAndRender(client, {});

      expect(versionRow(shownAt).getAttribute("aria-current")).toBe("true");
      expect(useThisVersion()?.disabled ?? null).toBe(disabled);
    },
  );

  it("offers a fix only for the approved version whose script failed", async () => {
    state.fixOpenerAvailable = true;
    answerSettings(
      [saved(A, TODAY_11, me), saved(B, TODAY_9, ada)],
      null,
      true,
    );
    state.builds = [
      failed(A, TODAY_11, "script"),
      failed(B, TODAY_9, "script"),
    ];
    const client = queryClient();
    renderSettings(client);
    await openHistory();
    const fix = () =>
      screen.queryByRole("button", { name: "Fix with an agent" });

    expect(
      await screen.findByRole("button", { name: "Fix with an agent" }),
    ).toBeTruthy();
    pick(TODAY_9);
    expect(fix()).toBeNull();
    pick(TODAY_11);
    expect(fix()).toBeTruthy();

    state.builds = [failed(A, TODAY_11 + 1, "platform"), ...state.builds];
    await refetchAndRender(client, {});
    openPart(/^Builds/);
    expect(buildRows()).toHaveLength(2);
    expect(fix()).toBeNull();
  });

  it("tells a viewer that an earlier version's script is for editors", async () => {
    answerSettings([saved(A, TODAY_11, me), saved(B, TODAY_9, ada)], A, false);
    state.accountResponses.set("version", {
      status: 200,
      body: {
        setup: { enabled: true, turnOnCount: 4 },
        version: {
          versionId: B,
          os: "linux",
          state: "approved",
          current: false,
          replaced: false,
          sender: null,
          approver: null,
          discarder: null,
        },
      },
    });
    renderSettings(queryClient());
    await openHistory();
    pick(TODAY_9);

    expect(
      await screen.findByText("Only editors can see the script."),
    ).toBeTruthy();
  });

  it("keeps an unsaved script through a look at History", async () => {
    answerSettings([saved(A, TODAY_11, me)], A, true);
    renderSettings(queryClient());
    typeScript(
      await screen.findByRole("textbox", { name: "Setup script (Linux)" }),
      "echo unsaved\n",
    );
    await openHistory();
    expect(
      screen.queryByRole("textbox", { name: "Setup script (Linux)" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to script" }));

    expect(scriptText(scriptEditor("Linux"))).toBe("echo unsaved\n");
  });

  it("opens at a linked system's newest build, once for each link", async () => {
    answerSettings([saved(A, TODAY_11, me), saved(B, TODAY_9, ada)], A, true);
    state.accountResponses.set(
      "windows-settings",
      settingsAnswer(
        [saved(C, TODAY_10, me), saved(D, YESTERDAY_15, ada)],
        C,
        true,
      ),
    );
    const onWindows = (build: SandboxSetupBuild) => ({
      ...build,
      os: "windows" as const,
    });
    // Each system's newest build is the older version's, not the one History
    // shows by itself.
    state.builds = [
      onWindows(built(D, TODAY_11)),
      onWindows(built(D, YESTERDAY_15)),
      onWindows(built(C, TODAY_10)),
      built(B, TODAY_11),
      built(B, TODAY_9),
      built(A, TODAY_10),
    ];
    const anchors = () =>
      buildRows().map((row) => row.getAttribute("data-settings-anchor"));
    await linkToBuild("windows");
    renderSettings(queryClient());

    await screen.findByRole("button", { name: "Back to script" });
    expect(
      screen.getByRole("tab", { name: "Windows", selected: true }),
    ).toBeTruthy();
    expect(shownVersion("Yesterday", YESTERDAY_15)).toBeTruthy();
    expect(
      screen.getByRole("tab", { name: /^Builds/, selected: true }),
    ).toBeTruthy();
    expect(anchors()).toEqual([sandboxSetupBuildAnchor("windows"), null]);
    pick(TODAY_10);
    expect(anchors()).toEqual([null]);

    fireEvent.click(screen.getByRole("button", { name: "Back to script" }));
    expect(screen.getByRole("button", { name: "History" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back to script" })).toBeNull();

    vi.setSystemTime(NOW + 1_000);
    await linkToBuild("linux");
    expect(
      screen.getByRole("tab", { name: "Linux", selected: true }),
    ).toBeTruthy();
    expect(shownVersion("Today", TODAY_9)).toBeTruthy();
    expect(anchors()).toEqual([sandboxSetupBuildAnchor("linux"), null]);
    openSystem("Windows");
    expect(shownVersion("Today", TODAY_10)).toBeTruthy();
  });

  it("keeps the version on screen when a newer one is saved", async () => {
    const earlier = [saved(B, TODAY_10, me), saved(A, TODAY_9, ada)];
    answerSettings(earlier, A, true);
    state.builds = [built(B, TODAY_10), built(A, TODAY_9)];
    const client = queryClient();
    renderSettings(client);
    await openHistory();
    openPart(/^Builds/);

    answerSettings([saved(C, TODAY_11, me), ...earlier], A, true);
    state.builds = [running(C, TODAY_11), ...state.builds];
    await refetchAndRender(client, {});

    expect(shownVersion("Today", TODAY_10)).toBeTruthy();
    expect(versionRow(TODAY_10).getAttribute("aria-current")).toBe("true");
    expect(versionRow(TODAY_11).getAttribute("aria-current")).toBe("false");
  });

  it("moves a link from an older list to the newest build read after it, once", async () => {
    const history = [saved(B, TODAY_9, me), saved(A, YESTERDAY_15, ada)];
    answerSettings(history, A, true);
    state.builds = [built(A, YESTERDAY_15)];
    const client = queryClient();
    renderSettings(client);
    await screen.findByRole("button", { name: "History" });
    await refetchAndRender(client, {});

    vi.setSystemTime(NOW + 1_000);
    await linkToBuild("linux");
    expect(shownVersion("Yesterday", YESTERDAY_15)).toBeTruthy();

    const withC = [saved(C, TODAY_10, me), ...history];
    answerSettings(withC, A, true);
    state.builds = [built(C, TODAY_10), ...state.builds];
    vi.setSystemTime(NOW + 2_000);
    await refetchAndRender(client, {});
    expect(shownVersion("Today", TODAY_10)).toBeTruthy();

    answerSettings([saved(D, TODAY_11, me), ...withC], A, true);
    state.builds = [built(D, TODAY_11), ...state.builds];
    vi.setSystemTime(NOW + 3_000);
    await refetchAndRender(client, {});
    expect(versionRow(TODAY_11)).toBeTruthy();
    expect(shownVersion("Today", TODAY_10)).toBeTruthy();
  });

  it("opens History for a link whose builds answer after the link was given up", async () => {
    const client = await renderGivenUpLink();
    expect(screen.queryByRole("button", { name: "Back to script" })).toBeNull();

    await answerBuilds(client);

    expect(shownVersion("Today", TODAY_9)).toBeTruthy();
    expect(
      screen.getByRole("tab", { name: /^Builds/, selected: true }),
    ).toBeTruthy();
  });

  it("opens nothing for a waiting link once the person types", async () => {
    const client = await renderGivenUpLink();
    typeScript(scriptEditor("Linux"), "echo unsaved\n");

    await answerBuilds(client);

    expect(screen.queryByRole("button", { name: "Back to script" })).toBeNull();
    expect(scriptText(scriptEditor("Linux"))).toBe("echo unsaved\n");
  });

  it("opens nothing for a waiting link once the person chooses the other system", async () => {
    const client = await renderGivenUpLink();
    openSystem("Windows");

    await answerBuilds(client);

    expect(screen.queryByRole("button", { name: "Back to script" })).toBeNull();
    expect(
      screen.getByRole("tab", { name: "Windows", selected: true }),
    ).toBeTruthy();
  });

  it("returns to the list's default version on All versions", async () => {
    answerSettings([saved(A, TODAY_11, me), saved(B, TODAY_9, ada)], A, true);
    renderSettings(queryClient());
    await openHistory();
    const current = () =>
      [TODAY_11, TODAY_9].map((at) =>
        versionRow(at).getAttribute("aria-current"),
      );

    pick(TODAY_9);
    expect(current()).toEqual(["false", "true"]);
    fireEvent.click(screen.getByRole("button", { name: "All versions" }));
    expect(current()).toEqual(["true", "false"]);
  });
});
