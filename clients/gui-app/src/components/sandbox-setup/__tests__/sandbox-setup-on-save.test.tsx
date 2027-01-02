import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  defaultScheduler,
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { ChatTranscriptProvider } from "@/components/chat/chat-transcript-context";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { SandboxSetupVersion } from "../sandbox-setup-account";
import { SandboxSetupProposalCard } from "../sandbox-setup-proposal-card";
import {
  sandboxSetupRunningChanges,
  type SandboxSetupRunningChanges,
  type SandboxSetupToolsCard,
} from "../sandbox-setup-tool-changes";

type Card = SandboxSetupVersion["content"]["card"];
type VersionFields = Pick<SandboxSetupVersion, "sourceHostId" | "current"> &
  Partial<
    Pick<
      SandboxSetupVersion,
      | "os"
      | "state"
      | "approver"
      | "sender"
      | "sentAt"
      | "versionNumber"
      | "replacedBy"
      | "discarder"
      | "discardedAt"
    >
  >;
type Answer = { readonly status: number; readonly text: string };

const state = vi.hoisted(() => ({
  auth: null as object | null,
  version: null as object | null,
  canEdit: true,
  builds: [] as SandboxSetupBuild[],
  sandboxes: [] as SandboxSummary[],
  approved: null as object | null,
  /** The version running sandboxes have now. */
  runningId: null as string | null,
  /** Answers the read of `inUseId`. */
  readInUse: null as (() => Promise<Answer>) | null,
  /** The viewer may not read what a version holds. */
  hidesContent: false,
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ auth: state.auth }),
  useHostClient: () => null,
}));

vi.mock("@/hooks/sandbox-setup/use-sandbox-setup-environment", () => ({
  useSandboxSetupEnvironment: () => ({ name: "Personal", openSetup: null }),
}));

vi.mock("@/hooks/sandbox-setup/use-sandbox-setup-actions", () => ({
  useSandboxSetupVersionAction: () => ({
    mutate: () => undefined,
    isPending: false,
    isError: false,
    refusal: null,
  }),
}));

const environmentId = "environment-1";
const versionId = "11111111-1111-4111-8111-111111111111";
const inUseId = "22222222-2222-4222-8222-222222222222";
const MINUTE = 60_000;
// A proposal names the host it was written on by uuid.
const HERE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const repositories = [{ owner: "acme", repo: "api" }];

function cloud(): EnvironmentCloud {
  return {
    authnBaseUrl: "https://auth.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "token" },
    onOriginSignIn: () => true,
    transport: (request) => {
      const operation = new URL(request.url).pathname.split("/").at(-1);
      const read = request.body;
      if (
        state.readInUse !== null &&
        typeof read === "object" &&
        read !== null &&
        "versionId" in read &&
        read.versionId === inUseId
      )
        return state.readInUse();
      const body =
        operation === "settings"
          ? {
              setup: { enabled: true, turnOnCount: 4 },
              canEdit: state.canEdit,
              waiting: [],
              waitingRepositories: [],
              approved: state.approved,
              running:
                state.runningId === null
                  ? null
                  : {
                      versionId: state.runningId,
                      approvalNumber: 2,
                      buildNumber: 1,
                      heldLock: null,
                      repositories,
                    },
              history: [],
            }
          : state.version;
      return Promise.resolve({
        status: 200,
        text: JSON.stringify(body, (key, value: unknown) =>
          state.hidesContent && key === "content" ? undefined : value,
        ),
      });
    },
  };
}

/** A build of another setup that took `minutes` and `credits` to make. */
function built(
  id: string,
  minutes: number,
  credits: number,
  overrides: Partial<Exclude<SandboxSetupBuild, { state: "failed" }>>,
): SandboxSetupBuild {
  return {
    buildId: id,
    versionId: "55555555-5555-4555-8555-555555555555",
    os: "linux",
    state: "built",
    failureKind: null,
    failedStep: null,
    buildNumber: 1,
    reason: "approved",
    turnOnCount: 4,
    approvalNumber: 2,
    startedAt: 10 * MINUTE,
    endedAt: (10 + minutes) * MINUTE,
    imageCreatedAt: (10 + minutes) * MINUTE,
    costMillicredits: credits * 1_000,
    payer: null,
    stage: null,
    ...overrides,
  };
}

const usualBuilds = [
  built("a", 4, 8, {}),
  built("b", 6, 12, {}),
  built("c", 9, 20, {}),
];

function sandbox(
  id: string,
  overrides: Partial<SandboxSummary>,
): SandboxSummary {
  return sandboxSummaryFixture({
    id,
    hostId: `host-${id}`,
    environmentId,
    ...overrides,
  });
}

/** The answer to a version read: a ready proposal holding `card`. */
function versionReply(id: string, card: Partial<Card>, version: VersionFields) {
  return {
    setup: { enabled: true, turnOnCount: 4 },
    version: {
      versionId: id,
      os: "linux",
      state: "ready",
      replaced: false,
      sender: null,
      approver: null,
      discarder: null,
      baseVersionId: null,
      author: null,
      proposalRepositories: repositories,
      baseScript: "echo base\n",
      content: {
        script: "echo proposed\n",
        needsSecrets: false,
        repositories,
        repositoryVersions: [],
        card: {
          summary: "Install tools",
          installed: [],
          checks: [],
          toCommit: [],
          updates: [],
          downloadUrls: [],
          ...card,
        },
      },
      ...version,
    },
  };
}

/** Renders that proposal, or with `state` its saved setup, in a chat on `HERE`. */
function renderProposal(card: Partial<Card>, version: VersionFields) {
  state.version = versionReply(versionId, card, version);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const view = render(
    <div style={{ overflowY: "auto" }}>
      <QueryClientProvider client={client}>
        <ChatTranscriptProvider
          value={{ chatId: "chat", hostId: HERE, payerHostId: null }}
        >
          <SandboxSetupProposalCard
            versionId={versionId}
            environmentId={environmentId}
            repositories={repositories}
            source={{ kind: "transcript", askFor: undefined }}
          />
        </ChatTranscriptProvider>
      </QueryClientProvider>
    </div>,
  );
  return { ...view, client };
}

const here = { sourceHostId: HERE, current: true };

/** The text of the "On save" paragraph that starts with `lead`. */
function paragraph(lead: RegExp): string {
  return screen.getByText(lead).closest("p")?.textContent ?? "";
}

beforeEach(() => {
  state.version = null;
  state.canEdit = true;
  state.builds = [];
  state.sandboxes = [];
  state.approved = null;
  state.runningId = null;
  state.readInUse = null;
  state.hidesContent = false;
  state.auth = {
    environmentCloud: cloud,
    listSandboxes: () =>
      Promise.resolve({
        kind: "ok",
        response: { sandboxes: state.sandboxes },
      }),
    listSandboxSetupBuilds: () =>
      Promise.resolve({ kind: "ok", value: { builds: state.builds } }),
    readSandboxSetupBuildLog: () =>
      Promise.resolve({
        kind: "ok",
        value: { text: "install failed", before: null, detail: null },
      }),
  };
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "viewer", userName: "viewer", email: "v@example.test" },
      { userId: "viewer", username: "viewer" },
      [],
    );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useAuthStore.getState().setSignedOut();
});

/**
 * Stands in for the observers that pin the card's footer. Pinning answers with
 * a report of how much of what the footer covers is on screen.
 */
function stubPinnedFooter() {
  const resizes: Array<() => void> = [];
  const intersections: Array<(ratio: number) => void> = [];
  class StubResizeObserver implements ResizeObserver {
    constructor(callback: ResizeObserverCallback) {
      resizes.push(() => callback([], this));
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  class StubIntersectionObserver implements IntersectionObserver {
    readonly root = null;
    readonly rootMargin = "";
    readonly scrollMargin = "";
    readonly thresholds = [0.5];
    constructor(callback: IntersectionObserverCallback) {
      intersections.push((intersectionRatio) => {
        const rect = new DOMRectReadOnly();
        const entry: IntersectionObserverEntry = {
          intersectionRatio,
          isIntersecting: intersectionRatio > 0,
          boundingClientRect: rect,
          intersectionRect: rect,
          rootBounds: null,
          target: document.body,
          time: 0,
        };
        callback([entry], this);
      });
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  }
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  vi.stubGlobal("IntersectionObserver", StubIntersectionObserver);
  /** Makes the card taller than its scroller, so its footer pins. */
  return function pin(container: HTMLElement, button: HTMLElement) {
    const scroller = container.firstElementChild;
    const footer = button.parentElement?.parentElement;
    if (!scroller || !footer) throw new Error("Expected a footer");
    Object.defineProperty(screen.getByRole("region"), "offsetHeight", {
      value: 900,
    });
    Object.defineProperty(scroller, "clientHeight", { value: 600 });
    const resize = () =>
      act(() => {
        for (const report of [...resizes]) report();
      });
    // The first report pins the footer, which starts the watch for what it
    // covers; the second sizes that watch.
    resize();
    resize();
    return (ratio: number) =>
      act(() => {
        const report = intersections.at(-1);
        if (report === undefined) throw new Error("Nothing is watched");
        report(ratio);
      });
  };
}

describe("what saving a proposed setup sets off", () => {
  // Each build left out is slow and dear, so counting it moves the middle.
  const reused = built("reused", 30, 90, { imageCreatedAt: MINUTE });
  const windows = built("windows", 30, 90, { os: "windows" });
  const failed: SandboxSetupBuild = {
    ...built("failed", 30, 90, {}),
    state: "failed",
    failureKind: "script",
    failedStep: "install",
    failedStage: null,
    failureMessage: null,
  };

  it.each([
    {
      builds: [reused, ...usualBuilds],
      end: ": about 6 min, 12 credits.",
    },
    { builds: [failed, ...usualBuilds], end: ": about 6 min, 12 credits." },
    { builds: [windows, ...usualBuilds], end: ": about 6 min, 12 credits." },
    { builds: [reused, failed, windows], end: "." },
  ])("takes the usual from images made here: $end", async ({ builds, end }) => {
    state.builds = builds;
    // A sandbox to count, so the answer to both reads is on screen.
    state.sandboxes = [sandbox("awake", {})];
    renderProposal({}, here);
    await screen.findByText("Running sandboxes (1)");

    await vi.waitFor(() =>
      expect(paragraph(/^New sandboxes/)).toBe(
        `New sandboxes start with this setup once its image is built${end}`,
      ),
    );
  });

  it("names the checking Mac and distinguishes new terminals from open ones", async () => {
    state.sandboxes = [
      sandbox("here", { hostId: HERE, os: "macos", displayName: "ios-app" }),
      sandbox("other", {}),
    ];
    state.builds = usualBuilds;
    const view = renderProposal(
      { installed: [{ tool: "cocoapods", version: "1.16", unpinned: false }] },
      { ...here, os: "macos" },
    );
    await screen.findByText("Running sandboxes (1)");
    expect(paragraph(/^Running sandboxes/)).toBe(
      "Running sandboxes (1) run the script now if it changed. New terminals get the new tools; open ones keep theirs.",
    );
    expect(paragraph(/^New macOS sandboxes/)).toBe(
      "New macOS sandboxes run this script when they are created. Saving is free.",
    );
    fireEvent.click(screen.getByRole("button", { name: /Installs/ }));
    expect(
      await screen.findByText(
        "Checked on ios-app. What the script changed there stays, also after Discard.",
      ),
    ).toBeTruthy();
    expect(view.container.textContent).not.toMatch(/image|credits/i);
  });

  it("counts only running Macs for a tool change without image or package promises", async () => {
    state.sandboxes = [
      sandbox("here", { hostId: HERE, os: "macos", displayName: "nightly" }),
      sandbox("second", { os: "macos" }),
      sandbox("stopped", { os: "macos", state: "stopped" }),
      sandbox("other", { os: "windows" }),
    ];
    const view = renderProposal(
      { ...moves, systemPackages: ["jq"] },
      { ...here, os: "macos" },
    );
    await screen.findByText("Running sandboxes (2)");
    expect(paragraph(/^Running sandboxes/)).toBe(
      "Running sandboxes (2) run the script now if it changed. New terminals get the new tools; open ones keep theirs.",
    );
    fireEvent.click(screen.getByRole("button", { name: /Installs/ }));
    expect(
      await screen.findByText(
        "Checked on nightly. What the script changed there stays, also after Discard.",
      ),
    ).toBeTruthy();
    expect(view.container.textContent).not.toMatch(
      /image|OS packages|already has them/i,
    );
  });

  it("counts the awake sandboxes of this place and OS, and no build's own", async () => {
    state.sandboxes = [
      sandbox("one", {}),
      sandbox("two", {}),
      sandbox("asleep", { state: "suspended" }),
      sandbox("builder", { setupBuild: true }),
      sandbox("elsewhere", { environmentId: "environment-2" }),
      sandbox("windows", { os: "windows" }),
    ];
    renderProposal({}, here);

    expect(await screen.findByText(/^Running sandboxes \(/)).toHaveProperty(
      "textContent",
      "Running sandboxes (2)",
    );
  });

  const node = { tool: "node", version: "24.20.0", onSandbox: "26.14.0" };
  const moves = {
    installed: [{ ...node, unpinned: false }],
    systemPackages: [],
  };
  const adds = {
    installed: ["bun", "gh", "go", "jq", "rg", "uv"].map((tool) => ({
      tool,
      version: "1",
      onSandbox: null,
      unpinned: false,
    })),
  };
  const SWITCH = "Commands already running keep their versions.";

  it.each([
    {
      card: moves,
      sourceHostId: HERE,
      effect: `switch tools when it is ready, this one from node 26.14.0 to 24.20.0. ${SWITCH}`,
    },
    {
      card: moves,
      sourceHostId: OTHER,
      effect: `switch tools when it is ready. ${SWITCH}`,
    },
    {
      card: adds,
      sourceHostId: HERE,
      effect:
        "get 6 more tools when it is ready. Nothing already on them changes.",
    },
  ])(
    "tells running sandboxes they $effect",
    async ({ card, sourceHostId, effect }) => {
      state.sandboxes = [sandbox("here", { hostId: HERE })];
      renderProposal(card, { sourceHostId, current: true });
      await screen.findByText("Running sandboxes (1)");

      await vi.waitFor(() =>
        expect(paragraph(/^Running sandboxes/)).toBe(
          `Running sandboxes (1) ${effect}`,
        ),
      );
    },
  );

  it("says nothing about saving a proposal whose setup changed", async () => {
    renderProposal(moves, { sourceHostId: HERE, current: false });

    expect(await screen.findByText("Setup changed")).toBeTruthy();
    expect(screen.queryByText("On save")).toBeNull();
  });

  it.each([
    { who: "someone who can save", canEdit: true, button: "Save" },
    { who: "someone who can only send", canEdit: false, button: "Send" },
  ])(
    "repeats the cost over a pinned footer for $who only if they save",
    async ({ canEdit, button }) => {
      const pin = stubPinnedFooter();
      state.canEdit = canEdit;
      state.builds = usualBuilds;
      state.sandboxes = [sandbox("here", { hostId: HERE })];
      const view = renderProposal(moves, here);
      await screen.findByText("Running sandboxes (1)");
      await screen.findByText(/about 6 min, 12 credits/);
      const save = screen.getByRole("button", { name: button });
      const see = pin(view.container, save);
      const cost = () => screen.queryByText(/^Builds an image/);
      see(0);
      expect(cost()?.textContent ?? null).toBe(
        canEdit
          ? "Builds an image: about 6 min, 12 credits. Running sandboxes then switch tools."
          : null,
      );
      const shown = cost();
      // Drawn, and before the button, only for the person who saves.
      expect(
        shown !== null &&
          (shown.compareDocumentPosition(save) &
            Node.DOCUMENT_POSITION_FOLLOWING) !==
            0,
      ).toBe(canEdit);

      see(1);
      expect(cost()).toBeNull();
    },
  );

  it("takes the cost away while a reason to decline is asked", async () => {
    const pin = stubPinnedFooter();
    state.builds = usualBuilds;
    const view = renderProposal(moves, {
      ...here,
      state: "sent",
      sentAt: new Date(MINUTE).toISOString(),
      sender: {
        userId: "33333333-3333-4333-8333-333333333333",
        displayName: "Alex Kim",
      },
    });
    await screen.findByText(/about 6 min, 12 credits/);
    pin(view.container, screen.getByRole("button", { name: "Save" }))(0);
    const cost = () => screen.queryByText(/^Builds an image/);
    expect(cost()).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(screen.getByRole("textbox")).toBeTruthy();
    expect(cost()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cost()).not.toBeNull();
  });

  const added = "about 6 min, 12 credits.";

  it.each([
    {
      when: "tools are only added",
      card: adds,
      builds: usualBuilds,
      awake: 1,
      cost: `Builds an image: ${added} Running sandboxes then get more tools.`,
    },
    {
      when: "what changes is not known",
      card: { installed: [{ tool: "node", version: "24", unpinned: false }] },
      builds: usualBuilds,
      awake: 1,
      cost: `Builds an image: ${added} Running sandboxes then use this setup's tools.`,
    },
    {
      when: "nothing changes",
      card: {
        installed: [
          { tool: "node", version: "24", onSandbox: "24", unpinned: false },
        ],
      },
      builds: usualBuilds,
      awake: 1,
      cost: `Builds an image: ${added}`,
    },
    {
      when: "no sandbox is running",
      card: moves,
      builds: usualBuilds,
      awake: 0,
      cost: `Builds an image: ${added}`,
    },
    {
      when: "no image has been made here",
      card: moves,
      builds: [],
      awake: 0,
      cost: "Builds an image.",
    },
  ])(
    "says over a pinned footer what saving costs when $when",
    async ({ card, builds, awake, cost }) => {
      const pin = stubPinnedFooter();
      state.builds = builds;
      state.sandboxes = awake === 0 ? [] : [sandbox("here", { hostId: HERE })];
      const view = renderProposal(card, here);
      const usual = builds.length === 0 ? "." : `: ${added}`;
      await vi.waitFor(() =>
        expect(paragraph(/^New sandboxes/)).toBe(
          `New sandboxes start with this setup once its image is built${usual}`,
        ),
      );
      // The list has answered: its count is drawn, or the paragraph is gone.
      await vi.waitFor(() =>
        expect(
          screen.queryByText(/^Running sandboxes/)?.textContent ?? null,
        ).toBe(awake === 0 ? null : `Running sandboxes (${awake})`),
      );
      const see = pin(
        view.container,
        screen.getByRole("button", { name: "Save" }),
      );

      see(0);
      expect(screen.getByText(/^Builds an image/).textContent).toBe(cost);
    },
  );

  const packages = ["ffmpeg"];
  const ONLY_REPLACED =
    "get the OS packages only when they are replaced by new ones.";
  const FROM = "this one from node 26.14.0 to 24.20.0";

  it.each([
    {
      when: "the chat is not on the sandbox it was written on",
      systemPackages: packages,
      sourceHostId: OTHER,
      awake: 1,
      effect: `switch tools when it is ready. ${SWITCH} They ${ONLY_REPLACED}`,
    },
    {
      when: "it is on it and others run too",
      systemPackages: packages,
      sourceHostId: HERE,
      awake: 2,
      effect: `switch tools when it is ready, ${FROM}. ${SWITCH} The other running sandboxes ${ONLY_REPLACED}`,
    },
    {
      when: "it is on the only one running",
      systemPackages: packages,
      sourceHostId: HERE,
      awake: 1,
      effect: `switch tools when it is ready, ${FROM}. ${SWITCH}`,
    },
    {
      when: "there are no OS packages",
      systemPackages: undefined,
      sourceHostId: OTHER,
      awake: 1,
      effect: `switch tools when it is ready. ${SWITCH}`,
    },
  ])(
    "says who goes without the OS packages when $when",
    async ({ systemPackages, sourceHostId, awake, effect }) => {
      state.sandboxes = [
        sandbox("here", { hostId: HERE }),
        sandbox("other", {}),
      ].slice(0, awake);
      renderProposal(
        { ...moves, systemPackages },
        { sourceHostId, current: true },
      );
      await screen.findByText(`Running sandboxes (${awake})`);

      await vi.waitFor(
        () =>
          expect(paragraph(/^Running sandboxes/)).toBe(
            `Running sandboxes (${awake}) ${effect}`,
          ),
        { timeout: 1_000 },
      );
    },
  );

  const NOT_KNOWN =
    "Running sandboxes (1) use this setup's tools when it is ready.";

  /** Holds the read of the setup in use until the test answers it. */
  function holdSetupInUse(): (answer: Answer) => void {
    let release: (answer: Answer) => void = () => undefined;
    const reply = new Promise<Answer>((resolve) => {
      release = resolve;
    });
    state.runningId = inUseId;
    state.readInUse = () => reply;
    state.sandboxes = [sandbox("awake", {})];
    return release;
  }

  it("claims nothing of running tools until the setup in use is read", async () => {
    const answer = holdSetupInUse();
    renderProposal(moves, here);
    await screen.findByText("Running sandboxes (1)");
    expect(paragraph(/^Running sandboxes/)).toBe(NOT_KNOWN);

    answer({
      status: 200,
      text: JSON.stringify(versionReply(inUseId, moves, here)),
    });

    await vi.waitFor(
      () =>
        expect(paragraph(/^Running sandboxes/)).toBe(
          "Running sandboxes (1) keep the tools they have.",
        ),
      { timeout: 1_000 },
    );
  });

  it("still claims nothing of running tools when that read fails", async () => {
    // Inline, so the card has drawn the failure once the query holds it.
    notifyManager.setScheduler((callback) => callback());
    onTestFinished(() => {
      notifyManager.setScheduler(defaultScheduler);
    });
    const answer = holdSetupInUse();
    const { client } = renderProposal(moves, here);
    await screen.findByText("Running sandboxes (1)");

    await act(async () => {
      answer({ status: 500, text: "{}" });
      await vi.waitFor(() =>
        expect(
          client.getQueryState(
            sandboxSetupQueryKeys.version(
              state.auth,
              "viewer",
              environmentId,
              inUseId,
            ),
          )?.status,
        ).toBe("error"),
      );
    });

    expect(paragraph(/^Running sandboxes/)).toBe(NOT_KNOWN);
  });
});

describe("a saved setup", () => {
  const viewer = "33333333-3333-4333-8333-333333333333";
  const editor = {
    userId: "44444444-4444-4444-8444-444444444444",
    displayName: "Editor",
  };
  const me = { userId: viewer, displayName: "Me" };

  beforeEach(() => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: viewer, userName: "viewer", email: "v@example.test" },
        { userId: viewer, username: "viewer" },
        [],
      );
  });

  /** This setup's own build, which took 6 minutes and 12 credits. */
  function own(
    overrides: Partial<Exclude<SandboxSetupBuild, { state: "failed" }>>,
  ): SandboxSetupBuild {
    return built("own", 6, 12, { versionId, ...overrides });
  }

  const failed: SandboxSetupBuild = {
    ...built("own", 6, 12, { versionId }),
    state: "failed",
    failureKind: "script",
    failedStep: "install",
    failedStage: null,
    failureMessage: null,
  };
  const queued = own({ state: "queued", startedAt: null, endedAt: null });
  const building = own({ state: "running", startedAt: null, endedAt: null });

  /** Renders the chat's saved setup, with `build` as its image. */
  function renderSaved(input: {
    readonly build: SandboxSetupBuild;
    readonly approver: typeof editor;
    readonly runningId: string | null;
    readonly card: Partial<Card>;
    /** The setup saved last, which is another once this one is replaced. */
    readonly savedId: string;
  }) {
    state.approved = {
      versionId: input.savedId,
      repositories,
      approvalNumber: 2,
      approvedAt: new Date(MINUTE).toISOString(),
      approver: input.approver,
      script: null,
    };
    state.runningId = input.runningId;
    state.builds = [input.build];
    return renderProposal(input.card, {
      ...here,
      state: "approved",
      approver: input.approver,
    });
  }

  const line = () => screen.findByRole("button", { name: /^Setup saved/ });
  const card = () => screen.getByRole("region", { name: /^Setup for / });
  const button = (name: string) => screen.queryByRole("button", { name });

  /** Opens the line once it follows its image, as `status`. */
  async function openLine(status: string): Promise<void> {
    const shut = await line();
    await vi.waitFor(() =>
      expect(shut.textContent).toBe(`Setup saved by Editor ${status}`),
    );
    fireEvent.click(shut);
  }

  it.each([
    {
      when: "this sandbox waits for it",
      onTarget: true,
      runningId: null,
      status: "Image: queued · not on this sandbox yet",
    },
    {
      when: "the chat is on no sandbox it is for",
      onTarget: false,
      runningId: null,
      status: "Image: queued",
    },
    {
      when: "it is already in use",
      onTarget: true,
      runningId: versionId,
      status: "Image: queued",
    },
  ])("reads $status when $when", async ({ onTarget, runningId, status }) => {
    state.sandboxes = [
      sandbox("here", {
        hostId: HERE,
        environmentId: onTarget ? environmentId : "environment-2",
      }),
    ];
    const { client } = renderSaved({
      build: queued,
      approver: editor,
      runningId,
      card: {},
      savedId: versionId,
    });
    const shut = await line();

    // Every read, the sandboxes' among them, has answered.
    await vi.waitFor(
      () => {
        expect(client.isFetching()).toBe(0);
        expect(shut.textContent).toBe(`Setup saved by Editor ${status}`);
      },
      { timeout: 1_000 },
    );
  });

  it.each([
    {
      when: "made for it",
      build: own({}),
      value: "Ready · built in 6 min · 12 credits",
    },
    {
      when: "there already",
      build: own({ imageCreatedAt: MINUTE }),
      value: "Ready",
    },
  ])("says $value of an image $when", async ({ build, value }) => {
    renderSaved({
      build,
      approver: editor,
      runningId: null,
      card: {},
      savedId: versionId,
    });
    await openLine("Image ready");

    expect(
      within(card()).getByRole("button", { name: /^Image/ }).textContent,
    ).toBe(`Image${value}`);
  });

  const WAITS =
    "Nothing has changed on any sandbox yet. New sandboxes start with this setup";
  const then = (running: string) =>
    `${WAITS}, and running ones ${running}, once the image is ready.`;
  const installs = (
    tool: string,
    version: string,
    onSandbox: string | null,
  ): Partial<Card> => ({
    installed: [{ tool, version, onSandbox, unpinned: false }],
  });
  const node24 = installs("node", "24", "26");

  it.each([
    {
      when: "a tool changes",
      build: queued,
      card: node24,
      inUse: null,
      runningId: null,
      status: "Image: queued",
      effect: then("switch tools"),
    },
    {
      when: "tools are only added",
      build: building,
      card: installs("jq", "1", null),
      inUse: null,
      runningId: null,
      status: "Image: building",
      effect: then("get more tools"),
    },
    {
      when: "no tool changes",
      build: queued,
      card: node24,
      inUse: node24,
      runningId: inUseId,
      status: "Image: queued",
      effect: `${WAITS} once the image is ready. Running ones keep the tools they have.`,
    },
    {
      when: "the setup in use is unread",
      build: queued,
      card: node24,
      inUse: "unread" as const,
      runningId: inUseId,
      status: "Image: queued",
      effect: then("use this setup's tools"),
    },
    {
      when: "an image of it is in use",
      build: building,
      card: node24,
      inUse: null,
      runningId: versionId,
      status: "Image: building",
      effect: "New sandboxes start with the new image once it is ready.",
    },
  ])(
    "says under a $build.state image when $when",
    async ({ build, card: proposed, inUse, runningId, status, effect }) => {
      if (inUse === "unread")
        state.readInUse = () => new Promise<Answer>(() => undefined);
      else if (inUse !== null) {
        const text = JSON.stringify(versionReply(inUseId, inUse, here));
        state.readInUse = () => Promise.resolve({ status: 200, text });
      }
      renderSaved({
        build,
        approver: editor,
        runningId,
        card: proposed,
        savedId: versionId,
      });
      await openLine(status);

      await vi.waitFor(() =>
        expect(
          within(card()).getByText(/New sandboxes start with/, {
            selector: "p",
          }).textContent,
        ).toBe(effect),
      );
    },
  );

  it.each([
    { build: own({}), value: "Ready · built in 6 min · 12 credits" },
    { build: failed, value: "Failed" },
  ])(
    "says nothing of sandboxes once a newer setup replaces one that $build.state",
    async ({ build, value }) => {
      renderSaved({
        build,
        approver: editor,
        runningId: null,
        card: {},
        savedId: inUseId,
      });
      const shut = await line();
      fireEvent.click(shut);

      await vi.waitFor(() =>
        expect(
          within(card()).getByRole("button", { name: /^Image/ }).textContent,
        ).toBe(`Image${value}`),
      );
      expect(
        within(card()).queryByText(/[Ss]andboxes/, { selector: "p" }),
      ).toBeNull();
    },
  );

  const UNUSED = "setup is saved, but nothing uses it yet.";
  const LONG =
    "New sandboxes keep starting from the last image that built, and running sandboxes keep the tools they had.";
  const SHORT = "Sandboxes keep what they had.";

  it.each([
    {
      when: "another setup is in use",
      approver: editor,
      runningId: inUseId,
      narrow: false,
      says: `The ${UNUSED} ${LONG}`,
    },
    {
      when: "the viewer saved it",
      approver: me,
      runningId: inUseId,
      narrow: false,
      says: `Your ${UNUSED} ${LONG}`,
    },
    {
      when: "no setup is in use",
      approver: editor,
      runningId: null,
      narrow: false,
      says: `The ${UNUSED} ${SHORT}`,
    },
    {
      when: "the window is narrow",
      approver: editor,
      runningId: inUseId,
      narrow: true,
      says: `The ${UNUSED} ${SHORT}`,
    },
    {
      when: "an earlier image of it is in use",
      approver: editor,
      runningId: versionId,
      narrow: false,
      says: "The last image of this setup is still in use.",
    },
  ])(
    "says what a failed image leaves when $when",
    async ({ approver, runningId, narrow, says }) => {
      if (narrow) {
        const media = window.matchMedia.bind(window);
        vi.spyOn(window, "matchMedia").mockImplementation((query) => {
          const list = media(query);
          Object.defineProperty(list, "matches", {
            value: query === "(width < 768px)",
          });
          return list;
        });
        onTestFinished(() => {
          vi.restoreAllMocks();
        });
      }
      renderSaved({
        build: failed,
        approver,
        runningId,
        card: {},
        savedId: versionId,
      });
      // A failed image opens its line.
      await screen.findByRole("region", { name: /^Setup for / });

      await vi.waitFor(
        () =>
          expect(
            within(card()).getByText(/^(The|Your) /, { selector: "p" })
              .textContent,
          ).toBe(says),
        { timeout: 1_000 },
      );
    },
  );

  const replaced = {
    ...here,
    state: "approved" as const,
    approver: editor,
    versionNumber: 3,
    replacedBy: {
      versionId: "66666666-6666-4666-8666-666666666666",
      versionNumber: 4,
    },
  };

  it.each([
    { reads: "can", hidesContent: false },
    { reads: "cannot", hidesContent: true },
  ])(
    "keeps the failed image of a replaced setup the viewer $reads read, with its log",
    async ({ hidesContent }) => {
      state.hidesContent = hidesContent;
      // An editor, with a newer setup saved and an earlier one that built.
      state.approved = {
        versionId: replaced.replacedBy.versionId,
        repositories,
        approvalNumber: 3,
        approvedAt: new Date(MINUTE).toISOString(),
        approver: editor,
        script: null,
      };
      state.builds = [failed, built("earlier", 6, 12, { approvalNumber: 1 })];
      renderProposal({}, replaced);

      const shut = await screen.findByRole("button", { name: /^Setup v3/ });
      expect(shut.textContent).toBe(
        "Setup v3 · saved, then replaced by v4 · api",
      );
      fireEvent.click(shut);

      expect(
        (await within(card()).findByRole("button", { name: /^Image/ }))
          .textContent,
      ).toBe("ImageFailed");
      for (const name of [
        "Rebuild",
        "Ask the bot to fix",
        "Go back to the previous setup",
      ])
        expect(button(name)).toBeNull();
      expect(
        screen.queryByText(
          /nothing uses it|still in use|New sandboxes|running sandboxes/i,
        ),
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Open log" }));
      expect(
        await within(screen.getByRole("dialog")).findByText("install failed"),
      ).toBeTruthy();
    },
  );

  it("gives a discarded proposal no image, though a build of it is listed", async () => {
    state.builds = [failed];
    // Makes the render part of the answer, so none is left to draw after it.
    notifyManager.setScheduler((callback) => callback());
    onTestFinished(() => {
      notifyManager.setScheduler(defaultScheduler);
    });
    const { client } = renderProposal(
      {},
      {
        ...here,
        state: "discarded",
        versionNumber: 3,
        discarder: editor,
        discardedAt: new Date(MINUTE).toISOString(),
      },
    );

    fireEvent.click(await screen.findByRole("button", { name: /^Setup v3/ }));
    await vi.waitFor(() => expect(client.isFetching()).toBe(0));

    expect(card()).toBeTruthy();
    expect(within(card()).queryByRole("button", { name: /^Image/ })).toBeNull();
  });
});

describe("which tools a save changes on running sandboxes", () => {
  const card = (
    installed: SandboxSetupToolsCard["installed"],
  ): SandboxSetupToolsCard => ({ installed });
  const node = { tool: "node", version: "24" };
  const jq = { tool: "jq", version: "1", onSandbox: null };
  const from = (version: string): SandboxSetupRunningChanges => ({
    kind: "replaces",
    tools: [{ tool: "node", from: version, to: "24" }],
  });

  it.each<{
    readonly when: string;
    readonly proposed: SandboxSetupToolsCard["installed"];
    readonly inUse: SandboxSetupToolsCard | null | undefined;
    readonly changes: SandboxSetupRunningChanges;
  }>([
    {
      when: "the sandbox has another version",
      proposed: [{ ...node, onSandbox: "26" }],
      inUse: null,
      changes: from("26"),
    },
    {
      when: "the setup in use holds one",
      proposed: [{ ...node, onSandbox: "26" }],
      inUse: card([{ tool: "node", version: "22" }]),
      changes: from("22"),
    },
    {
      when: "the version stays",
      proposed: [{ ...node, onSandbox: "24" }],
      inUse: null,
      changes: { kind: "adds", count: 0 },
    },
    {
      when: "tools are only added",
      proposed: [jq, { ...jq, tool: "rg" }],
      inUse: null,
      changes: { kind: "adds", count: 2 },
    },
    {
      when: "nothing says what the sandbox has",
      proposed: [node],
      inUse: null,
      changes: { kind: "unknown" },
    },
    {
      when: "a tool is removed",
      proposed: [jq],
      inUse: card([node]),
      changes: { kind: "unknown" },
    },
    {
      when: "one of a tool's two versions goes",
      proposed: [node],
      inUse: card([{ tool: "node", version: "22" }, node]),
      changes: { kind: "unknown" },
    },
    {
      when: "the setup in use was edited in Settings, which lists no tools",
      proposed: [{ ...node, onSandbox: "24" }],
      inUse: card([]),
      changes: { kind: "unknown" },
    },
    {
      when: "the setup in use is unread",
      proposed: [jq],
      inUse: undefined,
      changes: { kind: "unknown" },
    },
  ])("answers when $when", ({ proposed, inUse, changes }) => {
    expect(sandboxSetupRunningChanges(card(proposed), inUse)).toEqual(changes);
  });
});
