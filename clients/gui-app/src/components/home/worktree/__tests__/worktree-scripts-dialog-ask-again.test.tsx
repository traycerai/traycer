import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  WorkspaceScripts,
  WorktreeFolderIntent,
} from "@traycer/protocol/host/worktree-schemas";
import {
  WorktreeScriptsDialog,
  type WorktreeScriptsContext,
} from "@/components/home/worktree/worktree-scripts-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  useWorktreeListByWorkspacePathsForClient,
  worktreeListByWorkspacePathsParams,
} from "@/hooks/worktree/use-worktree-list-by-workspace-paths-query";
import {
  useWorktreeHostListingForClient,
  WORKTREE_HOST_LISTING_PARAMS,
} from "@/hooks/worktree/use-worktree-host-listing";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import {
  computerWorktreeEntryAt16,
  computerWorktreePageAt17,
} from "@/lib/history-composition/test-support/history-wire-fixtures";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";

const HOST = "host-a";
const WORKSPACE = "/tmp/a";
const WORKTREE = "/trees/one";
const STAGING_KEY = {
  surface: "landing",
  hostId: HOST,
  draftId: null,
} as const;

const script = (command: string) => ({
  default: command,
  macos: null,
  windows: null,
  linux: null,
});
const commands = {
  setup: script("make"),
  teardown: script("clean"),
  updatedAt: 1,
};

type Scripts = WorkspaceScripts | null;

const listOf = (scripts: Scripts) =>
  computerWorktreePageAt17([
    {
      ...computerWorktreeEntryAt16("epic-1", "topic"),
      worktreePath: WORKTREE,
      scripts,
    },
  ]);

const summariesOf = (scripts: Scripts) => ({
  workspaces: [
    {
      workspacePath: WORKSPACE,
      isGitRepo: true,
      repoIdentifier: null,
      mainBranch: "main",
      worktrees: [],
      scripts,
      repoBranchPrefix: { status: "absent" as const },
      resolvedAt: 1,
      presence: "present" as const,
    },
  ],
  scriptsAtRefs: [],
});

/** Stands in for the picker: it reads both lists and hands over its summary. */
function Picker(props: { readonly client: HostClient<HostRpcRegistry> }) {
  const [open, setOpen] = useState(false);
  const { data } = useWorktreeListByWorkspacePathsForClient(props.client, {
    workspacePaths: [WORKSPACE],
    enabled: true,
  });
  useWorktreeHostListingForClient(props.client, true);
  const context: WorktreeScriptsContext = {
    epicId: "",
    ownerId: null,
    ownerKind: null,
    binding: null,
    stagingKey: STAGING_KEY,
    hostClient: props.client,
    regenerateBranchNameForWorkspace: () => null,
  };
  const summary = data?.workspaces[0];
  return (
    <TooltipProvider>
      <button onClick={() => setOpen(true)}>Open</button>
      <WorktreeScriptsDialog
        open={open}
        onOpenChange={setOpen}
        target={summary ? { workspacePath: WORKSPACE, summary } : null}
        context={context}
      />
    </TooltipProvider>
  );
}

/** Mounts the picker over an old answer that the app still takes as fresh. */
function mountWithOldAnswer(kind: string, old: Scripts) {
  const local = kind === "Local";
  const answer = vi.fn<() => Promise<Scripts>>();
  const saved = vi.fn<(request: { readonly workspacePath: string }) => void>();
  const { client } = buildEnvironmentClient({
    hostId: HOST,
    handlers: {
      "worktree.listAllForHost": async () =>
        listOf(local ? null : await answer()),
      "worktree.listByWorkspacePaths": async () =>
        summariesOf(local ? await answer() : null),
      "worktree.setRepoScripts": (request) => {
        saved(request);
        return { updated: true };
      },
    },
  });
  const entry: WorktreeFolderIntent = {
    workspacePath: WORKSPACE,
    repoIdentifier: null,
    isPrimary: true,
    ...(local
      ? { kind: "local" as const }
      : { kind: "import" as const, worktreePath: WORKTREE }),
  };
  useWorktreeIntentStagingStore
    .getState()
    .setIntent(STAGING_KEY, { entries: [entry] });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const listKey = hostQueryKeys.method<
    HostRpcRegistry,
    "worktree.listAllForHost"
  >(HOST, "worktree.listAllForHost", WORKTREE_HOST_LISTING_PARAMS);
  const summaryKey = hostQueryKeys.method<
    HostRpcRegistry,
    "worktree.listByWorkspacePaths"
  >(
    HOST,
    "worktree.listByWorkspacePaths",
    worktreeListByWorkspacePathsParams([WORKSPACE]),
  );
  queryClient.setQueryData(listKey, listOf(local ? null : old));
  queryClient.setQueryData(summaryKey, summariesOf(local ? old : null));
  render(
    <QueryClientProvider client={queryClient}>
      <Picker client={client} />
    </QueryClientProvider>,
  );
  return {
    answer,
    saved,
    askNow: () =>
      queryClient.refetchQueries({
        queryKey: local ? summaryKey : listKey,
      }),
    settled: () => waitFor(() => expect(queryClient.isFetching()).toBe(0)),
  };
}

const openWindow = () => fireEvent.click(screen.getByText("Open"));
const setupField = () =>
  screen.queryByLabelText<HTMLTextAreaElement>("Setup script (Default)");
const setup = () =>
  screen.getByLabelText<HTMLTextAreaElement>("Setup script (Default)");
const saveIsOff = () =>
  screen.getByRole("button", { name: "Save" }).hasAttribute("disabled");
const newer = { ...commands, setup: script("newer"), updatedAt: 2 };

beforeEach(() => {
  useWorktreeIntentStagingStore.setState({ intentByKey: {} });
});
afterEach(() => {
  cleanup();
});

describe.each(["Local", "a worktree"])(
  "%s, opened over an answer with older commands",
  (kind) => {
    it("shows them at once and follows the new answer", async () => {
      const { answer } = mountWithOldAnswer(kind, commands);
      const reply = Promise.withResolvers<Scripts>();
      answer.mockReturnValue(reply.promise);
      openWindow();
      expect(setup().value).toBe("make");
      await waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
      expect(setup().value).toBe("make");
      reply.resolve(newer);
      await waitFor(() => expect(setup().value).toBe("newer"));
      expect(saveIsOff()).toBe(true);
      expect(answer).toHaveBeenCalledTimes(1);
    });

    it("keeps what was typed before the new answer", async () => {
      const { answer, settled } = mountWithOldAnswer(kind, commands);
      answer.mockResolvedValue(newer);
      openWindow();
      fireEvent.change(setup(), { target: { value: "mine" } });
      await settled();
      expect(answer).toHaveBeenCalledTimes(1);
      expect(setup().value).toBe("mine");
      expect(saveIsOff()).toBe(false);
    });

    it.each(["fails", "has no scripts"])(
      "keeps them when the new answer %s",
      async (how) => {
        const { answer, settled } = mountWithOldAnswer(kind, commands);
        if (how === "fails") answer.mockRejectedValue(new Error("offline"));
        else answer.mockResolvedValue(null);
        openWindow();
        await settled();
        expect(answer).toHaveBeenCalledTimes(1);
        expect(setup().value).toBe("make");
        expect(saveIsOff()).toBe(true);
      },
    );
  },
);

it("fills a blank Local form when the new answer has commands", async () => {
  const { answer } = mountWithOldAnswer("Local", null);
  answer.mockResolvedValue(commands);
  openWindow();
  expect(setup().value).toBe("");
  await waitFor(() => expect(setup().value).toBe("make"));
  expect(saveIsOff()).toBe(true);
});

describe("a worktree that had no scripts in the older answer", () => {
  it("waits for the new answer and shows its commands", async () => {
    const { answer } = mountWithOldAnswer("a worktree", null);
    const reply = Promise.withResolvers<Scripts>();
    answer.mockReturnValue(reply.promise);
    openWindow();
    const waits = () => {
      expect(screen.getByRole("status").textContent).toContain(
        "Loading scripts",
      );
      expect(screen.queryByRole("alert")).toBeNull();
      expect(setupField()).toBeNull();
      expect(saveIsOff()).toBe(true);
    };
    waits();
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
    waits();
    reply.resolve(commands);
    await waitFor(() => expect(setup().value).toBe("make"));
    expect(saveIsOff()).toBe(true);
  });

  it.each([1, 0])(
    "opens blank and saves on a host that speaks 1.%i once the new answer has none either",
    async (minor) => {
      const { answer, settled, saved } = mountWithOldAnswer("a worktree", null);
      recordNegotiatedHostManifest(HOST, {
        "worktree.setRepoScripts": { major: 1, minor },
      });
      answer.mockResolvedValue(null);
      openWindow();
      await settled();
      expect(setup().value).toBe("");
      expect(saveIsOff()).toBe(true);
      fireEvent.change(setup(), { target: { value: "first" } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
      expect(saved.mock.calls[0][0]).toMatchObject({
        workspacePath: WORKTREE,
        setup: script("first"),
      });
    },
  );

  it("says that they can't be loaded when the request fails, and asks again on reopening", async () => {
    const { answer } = mountWithOldAnswer("a worktree", null);
    answer.mockRejectedValueOnce(new Error("offline"));
    openWindow();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Couldn't load this worktree's scripts.",
    );
    expect(setupField()).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    fireEvent.click(screen.getByText("Close", { selector: "button" }));
    expect(screen.queryByTestId("worktree-scripts-dialog")).toBeNull();
    answer.mockResolvedValue(commands);
    openWindow();
    await waitFor(() => expect(setup().value).toBe("make"));
  });

  it("doesn't settle for a request that was already under way", async () => {
    const { answer, askNow } = mountWithOldAnswer("a worktree", null);
    const older = Promise.withResolvers<Scripts>();
    const asked = Promise.withResolvers<Scripts>();
    answer
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(asked.promise);
    act(() => {
      void askNow();
    });
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
    openWindow();
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(2));
    await act(async () => {
      older.resolve(null);
      await older.promise;
    });
    expect(setupField()).toBeNull();
    asked.resolve(commands);
    await waitFor(() => expect(setup().value).toBe("make"));
  });
});
