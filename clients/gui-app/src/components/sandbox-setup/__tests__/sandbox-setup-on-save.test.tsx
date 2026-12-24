import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { ChatTranscriptProvider } from "@/components/chat/chat-transcript-context";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { SandboxSetupVersion } from "../sandbox-setup-account";
import { SandboxSetupProposalCard } from "../sandbox-setup-proposal-card";
import {
  sandboxSetupRunningChanges,
  type SandboxSetupRunningChanges,
  type SandboxSetupToolsCard,
} from "../sandbox-setup-tool-changes";

type Card = SandboxSetupVersion["content"]["card"];

const state = vi.hoisted(() => ({
  auth: null as object | null,
  version: null as object | null,
  canEdit: true,
  builds: [] as SandboxSetupBuild[],
  sandboxes: [] as SandboxSummary[],
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ auth: state.auth }),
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
const MINUTE = 60_000;
// A proposal names the host it was written on by uuid.
const HERE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function cloud(): EnvironmentCloud {
  return {
    authnBaseUrl: "https://auth.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "token" },
    onOriginSignIn: () => true,
    transport: (request) => {
      const operation = new URL(request.url).pathname.split("/").at(-1);
      const body =
        operation === "settings"
          ? {
              setup: { enabled: true, turnOnCount: 4 },
              canEdit: state.canEdit,
              waiting: [],
              waitingRepositories: [],
              approved: null,
              running: null,
              history: [],
            }
          : state.version;
      return Promise.resolve({ status: 200, text: JSON.stringify(body) });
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

/** Renders a ready proposal in a chat on `HERE`. */
function renderProposal(
  card: Partial<Card>,
  version: { readonly sourceHostId: string; readonly current: boolean },
) {
  const repositories = [{ owner: "acme", repo: "api" }];
  state.version = {
    setup: { enabled: true, turnOnCount: 4 },
    version: {
      versionId,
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
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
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
}

const here = { sourceHostId: HERE, current: true };

/** The text of the "On save" paragraph that starts with `lead`. */
function paragraph(lead: RegExp): string {
  return screen.getByText(lead).closest("p")?.textContent ?? "";
}

beforeEach(() => {
  state.canEdit = true;
  state.builds = [];
  state.sandboxes = [];
  state.auth = {
    environmentCloud: cloud,
    listSandboxes: () =>
      Promise.resolve({
        kind: "ok",
        response: { sandboxes: state.sandboxes },
      }),
    listSandboxSetupBuilds: () =>
      Promise.resolve({ kind: "ok", value: { builds: state.builds } }),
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
      state.canEdit = canEdit;
      state.builds = usualBuilds;
      state.sandboxes = [sandbox("here", { hostId: HERE })];
      const view = renderProposal(moves, here);
      await screen.findByText("Running sandboxes (1)");
      await screen.findByText(/about 6 min, 12 credits/);
      const save = screen.getByRole("button", { name: button });
      const scroller = view.container.firstElementChild;
      const footer = save.parentElement?.parentElement;
      if (!scroller || !footer) throw new Error("Expected a footer");
      // A card taller than its scroller.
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
      const see = (ratio: number) => act(() => intersections.at(-1)?.(ratio));
      const cost = () => screen.queryByText(/^Builds an image/);
      expect(intersections.length).toBeGreaterThan(0);

      see(0);
      expect(cost()?.textContent ?? null).toBe(
        canEdit
          ? "Builds an image: about 6 min, 12 credits. Running sandboxes then switch tools."
          : null,
      );
      const shown = cost();
      if (shown !== null)
        expect(
          shown.compareDocumentPosition(save) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();

      see(1);
      expect(cost()).toBeNull();
    },
  );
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
      when: "the setup in use is unread",
      proposed: [jq],
      inUse: undefined,
      changes: { kind: "unknown" },
    },
  ])("answers when $when", ({ proposed, inUse, changes }) => {
    expect(sandboxSetupRunningChanges(card(proposed), inUse)).toEqual(changes);
  });
});
