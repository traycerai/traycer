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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { sandboxSetupProposalStamp } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import { useSandboxSetupTab } from "@/hooks/sandbox-setup/use-sandbox-setup-tab";
import { sandboxSetupReviewAnchor } from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { SandboxSetupSettingsSection } from "../sandbox-setup-settings";

const state = vi.hoisted(() => ({
  auth: null as object | null,
  accountResponses: new Map<string, object>(),
  accountReads: 0,
}));

vi.mock("@/hooks/sandbox-setup/use-open-sandbox-setup-draft", () => ({
  useOpenSandboxSetupDraft: () => () => null,
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ auth: state.auth }),
  useOptionalHostClient: () => null,
}));

vi.mock("@/stores/auth/auth-store", () => {
  const value = {
    contextMetadata: { userId: "setup-user" },
    status: "signed-in",
  };
  return {
    useAuthStore: Object.assign(
      (selector: (held: typeof value) => unknown) => selector(value),
      { getState: () => value, subscribe: () => () => undefined },
    ),
  };
});

vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    isSuccess: true,
    data: { environments: [] },
  }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostMutation: () => ({ mutateAsync: () => Promise.resolve(null) }),
}));

const environmentId = "setup-environment";
const versionId = "11111111-1111-4111-8111-111111111111";
const author = {
  userId: "22222222-2222-4222-8222-222222222222",
  displayName: "Owner",
};
const listed = {
  setup: { enabled: true, turnOnCount: 4 },
  canEdit: true,
  waiting: [
    {
      versionId,
      author,
      repositories: [{ owner: "org", repo: "private-project" }],
      sentAt: "2026-11-28T00:00:00.000Z",
    },
  ],
  approved: null,
  running: null,
  history: [],
};
const unlisted = { ...listed, waiting: [] };
const off = { ...unlisted, setup: { enabled: false, turnOnCount: 4 } };
const proposalRepositories = sandboxSetupProposalStamp.repositories.map(
  ({ owner, repo }) => ({ owner, repo, path: `/workspace/${repo}` }),
);
const proposal = {
  setup: listed.setup,
  version: {
    versionId,
    os: "linux",
    state: "sent",
    current: true,
    replaced: false,
    sender: author,
    approver: null,
    discarder: null,
    baseVersionId: null,
    sourceHostId: null,
    author,
    proposalRepositories,
    baseScript: "#!/bin/sh\necho base\n",
    content: {
      script: "#!/bin/sh\necho proposed\n",
      needsSecrets: false,
      repositories: proposalRepositories,
      repositoryVersions: [],
      card: {
        summary: "Install tools",
        installed: [{ tool: "node", version: "22" }],
        checks: [],
        toCommit: [],
        updates: [],
        downloadUrls: [],
      },
    },
  },
};

function makeCloud(): EnvironmentCloud {
  return {
    authnBaseUrl: "https://auth.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "sandbox-setup-test-token" },
    onOriginSignIn: () => true,
    transport: (request) => {
      state.accountReads += 1;
      const operation = new URL(request.url).pathname.split("/").at(-1) ?? "";
      const body = request.body;
      const os =
        typeof body === "object" && body !== null && "os" in body
          ? body.os
          : null;
      const answer = state.accountResponses.get(
        operation === "settings" && (os === "windows" || os === "macos")
          ? `${os}-settings`
          : operation,
      );
      if (operation === "settings" && os === "macos" && answer === undefined)
        return Promise.resolve({
          status: 400,
          text: JSON.stringify({
            error: "Sandbox setup request is invalid",
            statusCode: 400,
          }),
        });
      return Promise.resolve({
        status: answer === undefined ? 404 : 200,
        text: JSON.stringify(answer ?? { code: "setup_request_unavailable" }),
      });
    },
  };
}

function makeAuth(cloud: EnvironmentCloud) {
  return {
    environmentCloud: () => cloud,
    listSandboxSetupBuilds: () =>
      Promise.resolve({ kind: "ok" as const, value: { builds: [] } }),
  };
}

/** Stands for the page, which holds the tab above the section. */
function SettingsPage() {
  const setup = useSandboxSetupTab(environmentId);
  return (
    <SandboxSetupSettingsSection
      environmentId={environmentId}
      setup={setup}
      onNewTask={{ linux: null, windows: null }}
      beforeFixOpen={null}
    />
  );
}

/** Resolves once no reveal is pending, checked at once and on every change. */
function revealCleared(): Promise<void> {
  return new Promise((resolve) => {
    if (useSettingsSearchStore.getState().pendingReveal === null) {
      resolve();
      return;
    }
    const unsubscribe = useSettingsSearchStore.subscribe((store) => {
      if (store.pendingReveal !== null) return;
      unsubscribe();
      resolve();
    });
  });
}

/** Renders over held answers, so a later request is newer than all of them. */
async function renderHolding(held: object): Promise<QueryClient> {
  vi.useFakeTimers({ toFake: ["Date"] });
  state.accountResponses.set("settings", held);
  state.accountResponses.set("windows-settings", unlisted);
  state.accountResponses.set("macos-settings", unlisted);
  state.accountResponses.set("version", proposal);
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  render(
    <QueryClientProvider client={client}>
      <SettingsPage />
    </QueryClientProvider>,
  );
  await screen.findByRole("tab", { name: "Windows" });
  vi.setSystemTime(Date.now() + 1_000);
  return client;
}

function askForReview(): void {
  act(() => {
    useSettingsSearchStore
      .getState()
      .requestReveal("sandboxes", sandboxSetupReviewAnchor(versionId));
  });
}

beforeEach(() => {
  state.accountResponses.clear();
  state.accountReads = 0;
  state.auth = makeAuth(makeCloud());
});

afterEach(() => {
  cleanup();
  useSettingsSearchStore.setState({ pendingReveal: null });
  notifyManager.setScheduler(defaultScheduler);
  vi.useRealTimers();
});

describe("a review Settings is asked to open", () => {
  it("opens a Mac proposal even when neither image platform lists it", async () => {
    await renderHolding(unlisted);
    state.accountResponses.set("macos-settings", listed);
    state.accountResponses.set("version", {
      ...proposal,
      version: { ...proposal.version, os: "macos" },
    });
    askForReview();
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("macOS")).toBeTruthy();
  });

  it("reads the setup again and opens Review on the version that answer has, staying closed once closed", async () => {
    const client = await renderHolding(unlisted);
    expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
    state.accountResponses.set("settings", listed);

    askForReview();

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/^Setup for /)).toBeTruthy();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    const row = within(
      screen.getByRole("region", { name: "Waiting for you" }),
    ).getByRole("listitem");
    expect(row.getAttribute("data-settings-anchor")).toBe(
      sandboxSetupReviewAnchor(versionId),
    );
    // The answer renders inside the refetch, so the absence below is of it.
    notifyManager.setScheduler((callback) => callback());
    await act(() => client.refetchQueries({ queryKey: ["sandbox-setup"] }));
    expect(screen.getByRole("button", { name: "Review" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    ["no longer has the version", unlisted],
    ["is for a person who may not save", { ...listed, canEdit: false }],
  ])("ends the request quietly when the answer %s", async (_label, answer) => {
    await renderHolding(unlisted);
    state.accountResponses.set("settings", answer);
    const readsBefore = state.accountReads;

    askForReview();
    await act(() => revealCleared());

    expect(state.accountReads).toBeGreaterThan(readsBefore);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ends a request made while the section has no platform to show", async () => {
    const client = await renderHolding(unlisted);
    state.accountResponses.set("settings", off);
    state.accountResponses.set("windows-settings", off);
    state.accountResponses.delete("macos-settings");
    notifyManager.setScheduler((callback) => callback());
    await act(() => client.refetchQueries({ queryKey: ["sandbox-setup"] }));
    expect(screen.queryByRole("region", { name: "Setup" })).toBeNull();
    vi.setSystemTime(Date.now() + 1_000);
    const readsBefore = state.accountReads;

    askForReview();
    await act(() => revealCleared());

    expect(state.accountReads).toBeGreaterThan(readsBefore);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
