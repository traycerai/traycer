import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render as renderWithLibrary,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import type {
  WorktreeBinding,
  WorktreeEntryScripts,
  WorktreeIntent,
  WorktreeWorkspaceSummaryV14,
} from "@traycer/protocol/host/worktree-schemas";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import { resolveRememberedFolderIntent } from "@/lib/worktree/worktree-intent-seeding";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";

// Keep the real staging store and modal. Record writes at the mutation
// boundary so a host switch can check both the payload and the client.
const mocks = vi.hoisted(() => ({
  setRepoScriptsMutate:
    vi.fn<
      (
        variables: unknown,
        client: WorktreeScriptsContext["hostClient"],
      ) => Promise<{ updated: boolean }> | undefined
    >(),
  setRepoBranchPrefixMutate:
    vi.fn<(variables: unknown, options: unknown) => void>(),
  // Flips a test's `mutateAsync` to reject, exercising the dialog's failed-save
  // path (must NOT show "Saved").
  rejectSave: { current: false },
  scriptsUpdated: { current: true },
  // Host method gate for the repo-prefix section Save button.
  supportsSetRepoBranchPrefix: { current: true },
  // The mutation's simulated RPC response - `false` reproduces the host's
  // non-git / vanished-checkout no-op (`{ updated: false }`).
  repoBranchPrefixUpdated: { current: true },
  picked: vi.fn<
    (params: unknown) => {
      readonly data: { workspaces: WorktreeWorkspaceSummaryV14[] } | undefined;
      readonly isPending: boolean;
      readonly isError: boolean;
    }
  >(),
  listAllForHost: vi.fn<
    () => {
      readonly data:
        | {
            readonly worktrees: ReadonlyArray<{
              readonly worktreePath: string;
              readonly scripts: WorktreeEntryScripts | null;
            }>;
          }
        | undefined;
      readonly isSuccess: boolean;
      readonly error: Error | null;
    }
  >(() => ({ data: undefined, isSuccess: false, error: null })),
  // The source-branch scripts read. Defaults to "settled, no committed scripts"
  // so most tests fall through to summary.scripts exactly as the create path does.
  // The dialog now fetches this via `worktree.listByWorkspacePaths` v1.1; the
  // useHostQuery mock below adapts this single-ref fixture into that shape.
  readScriptsAtRef: vi.fn<
    () => {
      readonly data:
        | { readonly scripts: WorktreeEntryScripts | null }
        | undefined;
      readonly isSuccess: boolean;
      readonly isError: boolean;
    }
  >(() => ({ data: { scripts: null }, isSuccess: true, isError: false })),
  // Captures the git ref the dialog requests in its `scriptRefs` point-read, so
  // tests can pin that the SOURCE branch (new) / checkout branch is read - not
  // just that the query fired.
  lastReadScriptsRef: { current: "" },
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSchemaVersion: () => null,
  useHostSupportsMethod: () => mocks.supportsSetRepoBranchPrefix.current,
}));

vi.mock("@/hooks/worktree/use-worktree-set-repo-scripts-mutation", () => ({
  useWorktreeSetRepoScriptsFor: (
    client: WorktreeScriptsContext["hostClient"],
  ) => ({
    mutate: mocks.setRepoScriptsMutate,
    // The dialog now drives its success state off `mutateAsync`'s promise; route
    // it through the same spy so the per-target call assertions still hold.
    mutateAsync: (variables: unknown) => {
      const pending = mocks.setRepoScriptsMutate(variables, client);
      if (pending) return pending;
      return mocks.rejectSave.current
        ? Promise.reject(new Error("save failed"))
        : Promise.resolve({ updated: mocks.scriptsUpdated.current });
    },
    isPending: false,
  }),
}));
vi.mock(
  "@/hooks/worktree/use-worktree-set-repo-branch-prefix-mutation",
  () => ({
    useWorktreeSetRepoBranchPrefixFor: () => ({
      mutate: (
        variables: unknown,
        options: { readonly onSuccess: (data: { updated: boolean }) => void },
      ) => {
        mocks.setRepoBranchPrefixMutate(variables, options);
        options.onSuccess({ updated: mocks.repoBranchPrefixUpdated.current });
      },
      isPending: false,
    }),
  }),
);
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: (opts: {
    readonly method: string;
    // `scriptRefs` is required: the v1.1 request always carries it (empty when
    // there is no source ref). Reading it without optional chaining below makes a
    // regression where the dialog stops sending the field fail loudly instead of
    // silently degrading to an empty request.
    readonly params: {
      readonly workspacePaths: ReadonlyArray<string>;
      readonly scriptRefs: ReadonlyArray<{
        readonly workspacePath: string;
        readonly ref: string;
      }>;
    };
    readonly options: { readonly enabled: boolean };
  }) => {
    // The source-branch preview rides `worktree.listByWorkspacePaths` v1.1 as a
    // point-read (`scriptRefs: [{ workspacePath, ref }]` -> `scriptsAtRefs`).
    // Adapt the single-ref `readScriptsAtRef` fixture into that response shape so
    // the existing per-test fixtures keep working unchanged.
    if (opts.method === "worktree.listByWorkspacePaths") {
      if (opts.params.workspacePaths.length > 0) {
        if (!opts.options.enabled) {
          return { data: undefined, isPending: true, isError: false };
        }
        return mocks.picked(opts.params);
      }
      // `.at(0)` (not `[0]`) so an empty `scriptRefs` yields `undefined` while a
      // missing `scriptRefs` field still throws - the required-field assertion.
      const entry = opts.params.scriptRefs.at(0);
      mocks.lastReadScriptsRef.current = entry?.ref ?? "";
      const result = mocks.readScriptsAtRef();
      if (result.data === undefined) {
        return {
          data: undefined,
          isSuccess: result.isSuccess,
          isError: result.isError,
        };
      }
      const scriptsAtRefs =
        entry === undefined
          ? []
          : [
              {
                workspacePath: entry.workspacePath,
                ref: entry.ref,
                scripts: result.data.scripts,
              },
            ];
      return {
        data: { workspaces: [], scriptsAtRefs },
        isSuccess: result.isSuccess,
        isError: result.isError,
      };
    }
    const listing = mocks.listAllForHost();
    return {
      ...listing,
      // Every list here is asked for after the window opened.
      dataUpdatedAt: listing.data === undefined ? 0 : Infinity,
      refetch: () => Promise.resolve(),
      isPending: !listing.isSuccess && listing.error === null,
    };
  },
}));

interface Shell {
  readonly children: ReactNode;
}
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { readonly open: boolean } & Shell) =>
    open ? <div data-testid="scripts-dialog">{children}</div> : null,
  DialogContent: ({ children }: Shell) => <div>{children}</div>,
  DialogHeader: ({ children }: Shell) => <div>{children}</div>,
  DialogFooter: ({ children }: Shell) => <div>{children}</div>,
  DialogTitle: ({ children }: Shell) => <h2>{children}</h2>,
  DialogDescription: ({ children }: Shell) => <p>{children}</p>,
}));

import {
  WorktreeScriptsDialog,
  type WorktreeScriptsContext,
} from "@/components/home/worktree/worktree-scripts-dialog";

const WORKSPACE = "/tmp/a";
const STAGING_KEY: WorktreeStagingKey = {
  surface: "landing",
  hostId: "host-a",
  draftId: null,
};
const KEY_STRING = worktreeStagingKeyString(STAGING_KEY);

function render(ui: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderWithLibrary(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

function osScript(value: string): WorktreeEntryScripts["setup"] {
  return { default: value, macos: null, windows: null, linux: null };
}

const initialWorktreeScripts = {
  updatedAt: 0,
  setup: { ...osScript("make setup"), linux: "linux only" },
  teardown: osScript("make clean"),
};

function answerListing(scripts: WorktreeEntryScripts | null): void {
  mocks.listAllForHost.mockReturnValue({
    data: { worktrees: [{ worktreePath: "/wt/a", scripts }] },
    isSuccess: true,
    error: null,
  });
}

function summaryWith(
  scripts: WorktreeWorkspaceSummaryV14["scripts"],
): WorktreeWorkspaceSummaryV14 {
  return {
    workspacePath: WORKSPACE,
    isGitRepo: true,
    repoIdentifier: null,
    mainBranch: "main",
    worktrees: [],
    scripts,
    repoBranchPrefix: { status: "absent" },
    resolvedAt: 1,
  };
}

function pickWorktree(worktreePath: string): void {
  useWorktreeIntentStagingStore.getState().setIntent(STAGING_KEY, {
    entries: [
      {
        kind: "import",
        workspacePath: WORKSPACE,
        worktreePath,
        repoIdentifier: null,
        isPrimary: true,
      },
    ],
  });
}

function gitRow(worktreePath: string, isMain: boolean) {
  return { worktreePath, isMain, isLocked: false, branch: "topic", head: null };
}

function pickedSummary(path: string): WorktreeWorkspaceSummaryV14 {
  return {
    ...summaryWith(initialWorktreeScripts),
    worktrees: [gitRow(WORKSPACE, true), gitRow(path, false)],
  };
}

function answerPicked(path: string, scripts: WorktreeEntryScripts | null) {
  const data = {
    workspaces: [
      {
        ...summaryWith(scripts === null ? null : { ...scripts, updatedAt: 0 }),
        workspacePath: path,
        worktrees: [gitRow(WORKSPACE, false), gitRow(path, true)],
      },
    ],
  };
  mocks.picked.mockReturnValue({ data, isPending: false, isError: false });
  return data;
}

function stagedWorktreeIntent(
  scripts: WorktreeEntryScripts | null,
): WorktreeIntent {
  return {
    entries: [
      {
        kind: "worktree",
        workspacePath: WORKSPACE,
        repoIdentifier: null,
        isPrimary: true,
        branch: {
          type: "new",
          name: "feat/login",
          source: "main",
          carryUncommittedChanges: false,
        },
        scripts,
      },
    ],
  };
}

function stagedLocalIntent(): WorktreeIntent {
  return {
    entries: [
      {
        kind: "local",
        workspacePath: WORKSPACE,
        repoIdentifier: null,
        isPrimary: true,
      },
    ],
  };
}

function stagedCheckoutIntent(): WorktreeIntent {
  return {
    entries: [
      {
        kind: "worktree",
        workspacePath: WORKSPACE,
        repoIdentifier: null,
        isPrimary: true,
        branch: { type: "existing", name: "release/2.0" },
        scripts: null,
      },
    ],
  };
}

function liveWorktreeBinding(): WorktreeBinding {
  return {
    entries: [
      {
        workspacePath: WORKSPACE,
        mode: "worktree",
        repoIdentifier: null,
        worktreePath: "/wt/a",
        branch: "feat/login",
        isPrimary: true,
        isImported: false,
        setupState: "failed",
        setupTerminalSessionId: null,
        setupExitCode: 1,
        setupFailedAt: 0,
        createdAt: 0,
        ownedSubmodules: [],
      },
    ],
  };
}

const PRE_CREATE_CONTEXT: WorktreeScriptsContext = {
  epicId: "",
  ownerId: null,
  ownerKind: null,
  binding: null,
  stagingKey: STAGING_KEY,
  hostClient: null,
  regenerateBranchNameForWorkspace: () => null,
};

const IN_EPIC_CONTEXT: WorktreeScriptsContext = {
  epicId: "epic-1",
  ownerId: "chat-1",
  ownerKind: "chat",
  binding: liveWorktreeBinding(),
  stagingKey: STAGING_KEY,
  hostClient: null,
  regenerateBranchNameForWorkspace: () => null,
};

function onComputer(hostId: string): WorktreeScriptsContext {
  return {
    ...IN_EPIC_CONTEXT,
    stagingKey: {
      surface: "owner",
      hostId,
      epicId: IN_EPIC_CONTEXT.epicId,
      ownerId: "chat-1",
      ownerKind: "chat",
    },
    hostClient: buildEnvironmentClient({ hostId, handlers: {} }).client,
  };
}

function renderDialog(
  context: WorktreeScriptsContext,
  summary: WorktreeWorkspaceSummaryV14,
) {
  const onOpenChange = vi.fn();
  const dialog = (
    current: WorktreeScriptsContext,
    shown: WorktreeWorkspaceSummaryV14,
  ) => (
    <TooltipProvider>
      <WorktreeScriptsDialog
        open
        onOpenChange={onOpenChange}
        target={{ workspacePath: WORKSPACE, summary: shown }}
        context={current}
      />
    </TooltipProvider>
  );
  const { rerender, container } = render(dialog(context, summary));
  return {
    container,
    onOpenChange,
    refreshTo: (next: WorktreeWorkspaceSummaryV14) =>
      rerender(dialog(context, next)),
    rerender: () => rerender(dialog(context, summary)),
    moveTo: (next: WorktreeScriptsContext) => rerender(dialog(next, summary)),
  };
}

function applyRepoPrefixOverride(): void {
  fireEvent.click(screen.getByRole("button", { name: "Save prefix" }));
}

function enableCustomPrefixAndType(value: string): void {
  // Layered Branch naming UI: choose "Override for this repository", then type.
  fireEvent.click(screen.getByTestId("repo-branch-prefix-choice-override"));
  fireEvent.change(screen.getByLabelText("Prefix"), {
    target: { value },
  });
}

function setupDefaultField(): HTMLTextAreaElement {
  const field = screen.getByLabelText("Setup script (Default)");
  if (!(field instanceof HTMLTextAreaElement)) {
    throw new Error("expected the setup default textarea");
  }
  return field;
}

function saveScriptsButton(): HTMLElement {
  return screen.getByRole("button", { name: "Save" });
}

describe("<WorktreeScriptsDialog />", () => {
  beforeEach(() => {
    useWorktreeIntentStagingStore.setState({ intentByKey: {} });
    mocks.setRepoScriptsMutate.mockReset();
    mocks.setRepoBranchPrefixMutate.mockReset();
    mocks.rejectSave.current = false;
    mocks.scriptsUpdated.current = true;
    mocks.supportsSetRepoBranchPrefix.current = true;
    mocks.repoBranchPrefixUpdated.current = true;
    mocks.picked.mockReset().mockReturnValue({
      data: undefined,
      isPending: true,
      isError: false,
    });
    mocks.listAllForHost.mockReset();
    answerListing(null);
    mocks.readScriptsAtRef.mockReset();
    mocks.readScriptsAtRef.mockReturnValue({
      data: { scripts: null },
      isSuccess: true,
      isError: false,
    });
    mocks.lastReadScriptsRef.current = "";
  });
  afterEach(() => {
    cleanup();
  });

  it.each(["pending", "cached"])(
    "never saves the other computer's draft at the same path with a %s list",
    (state) => {
      answerListing(initialWorktreeScripts);
      const { moveTo } = renderDialog(onComputer("host-a"), summaryWith(null));
      fireEvent.change(setupDefaultField(), {
        target: { value: "private to A" },
      });
      const next = onComputer("host-b");
      if (state === "pending") {
        mocks.listAllForHost.mockReturnValue({
          data: undefined,
          isSuccess: false,
          error: null,
        });
        moveTo(next);
        expect(screen.queryByLabelText("Setup script (Default)")).toBeNull();
      }
      answerListing({ setup: osScript("setup B"), teardown: osScript("") });
      moveTo(next);
      fireEvent.click(saveScriptsButton());
      expect(mocks.setRepoScriptsMutate).not.toHaveBeenCalled();
      expect(setupDefaultField().value).toBe("setup B");
      fireEvent.change(setupDefaultField(), { target: { value: "edit B" } });
      fireEvent.click(saveScriptsButton());
      expect(mocks.setRepoScriptsMutate.mock.calls[0][1]).toBe(next.hostClient);
      expect(mocks.setRepoScriptsMutate.mock.calls[0][0]).toMatchObject({
        setup: { default: "edit B" },
      });
    },
  );

  it("keeps a pending save on the first computer without confirming it on the next", async () => {
    const save = Promise.withResolvers<{ updated: boolean }>();
    mocks.setRepoScriptsMutate.mockReturnValueOnce(save.promise);
    const first = onComputer("host-a");
    answerListing(initialWorktreeScripts);
    const { moveTo, onOpenChange } = renderDialog(first, summaryWith(null));
    fireEvent.change(setupDefaultField(), {
      target: { value: "private to A" },
    });
    fireEvent.click(saveScriptsButton());
    answerListing({ setup: osScript("setup B"), teardown: osScript("") });
    moveTo(onComputer("host-b"));
    await act(async () => {
      save.resolve({ updated: true });
      await save.promise;
    });
    expect(mocks.setRepoScriptsMutate).toHaveBeenCalledTimes(1);
    expect(mocks.setRepoScriptsMutate.mock.calls[0][1]).toBe(first.hostClient);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(setupDefaultField().value).toBe("setup B");
    expect(screen.queryByText("Saved")).toBeNull();
  });

  it.each([
    { kind: "new branch", intent: stagedWorktreeIntent(null) },
    { kind: "checkout", intent: stagedCheckoutIntent() },
  ])(
    "does not carry staged $kind edits to another computer at the same path",
    ({ intent }) => {
      const next = { ...STAGING_KEY, hostId: "host-b" };
      const store = useWorktreeIntentStagingStore.getState();
      store.setIntent(STAGING_KEY, intent);
      store.setIntent(next, intent);
      const { moveTo } = renderDialog(PRE_CREATE_CONTEXT, summaryWith(null));
      fireEvent.change(setupDefaultField(), {
        target: { value: "private to A" },
      });
      moveTo({ ...PRE_CREATE_CONTEXT, stagingKey: next });
      expect(setupDefaultField().value).toBe("");
      fireEvent.click(saveScriptsButton());
      expect(
        useWorktreeIntentStagingStore.getState().intentByKey[
          worktreeStagingKeyString(next)
        ],
      ).toEqual(intent);
    },
  );

  it("stages onto the worktree intent (no setRepoScripts) for a staged new worktree", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, stagedWorktreeIntent(null));

    renderDialog(PRE_CREATE_CONTEXT, summaryWith(null));

    // A new worktree reads scripts at its fork SOURCE, not the new branch name.
    expect(mocks.lastReadScriptsRef.current).toBe("main");

    fireEvent.change(setupDefaultField(), { target: { value: "bun install" } });
    fireEvent.click(saveScriptsButton());

    const staged =
      useWorktreeIntentStagingStore.getState().intentByKey[KEY_STRING];
    const entry = staged?.entries[0];
    expect(entry?.kind).toBe("worktree");
    expect(
      entry?.kind === "worktree" ? entry.scripts?.setup.default : null,
    ).toBe("bun install");
    // A staged new-worktree edit rides the intent - it must never write a file.
    expect(mocks.setRepoScriptsMutate).not.toHaveBeenCalled();
  });

  it("shows the 'Existing branch' header and stages a checked-out branch (no setRepoScripts)", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, stagedCheckoutIntent());

    renderDialog(PRE_CREATE_CONTEXT, summaryWith(null));

    // A checked-out existing branch is distinct from a new branch and has no
    // path yet, so it reads "Existing branch · <branch>", not a worktree path.
    expect(screen.getByText("Existing branch")).toBeTruthy();
    expect(screen.getByText("release/2.0")).toBeTruthy();
    // A checked-out branch reads scripts at that branch's committed ref.
    expect(mocks.lastReadScriptsRef.current).toBe("release/2.0");

    fireEvent.change(setupDefaultField(), { target: { value: "echo co" } });
    fireEvent.click(saveScriptsButton());

    const staged =
      useWorktreeIntentStagingStore.getState().intentByKey[KEY_STRING];
    const entry = staged?.entries[0];
    expect(entry?.kind).toBe("worktree");
    expect(
      entry?.kind === "worktree" ? entry.scripts?.setup.default : null,
    ).toBe("echo co");
    // Like a new branch, it rides the intent - it must never write a file.
    expect(mocks.setRepoScriptsMutate).not.toHaveBeenCalled();
  });

  it("writes an existing in-epic worktree's own env via setRepoScripts(worktreePath)", () => {
    renderDialog(IN_EPIC_CONTEXT, summaryWith(null));

    fireEvent.change(setupDefaultField(), { target: { value: "make build" } });
    fireEvent.click(saveScriptsButton());

    expect(mocks.setRepoScriptsMutate).toHaveBeenCalledTimes(1);
    const [variables] = mocks.setRepoScriptsMutate.mock.calls[0];
    expect(variables).toMatchObject({
      epicId: "epic-1",
      // The live worktree's own toplevel, never the source checkout.
      workspacePath: "/wt/a",
      requireWorktreeRoot: true,
      // A Traycer-made worktree saves on an older host as before.
      refuseOlderHost: false,
      setup: { default: "make build" },
    });
  });

  it("writes the source repo's env via setRepoScripts(source) in Local mode", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, stagedLocalIntent());

    renderDialog(PRE_CREATE_CONTEXT, summaryWith(initialWorktreeScripts));
    expect(setupDefaultField().value).toBe("make setup");

    fireEvent.change(setupDefaultField(), { target: { value: "echo local" } });
    fireEvent.click(saveScriptsButton());

    expect(mocks.setRepoScriptsMutate).toHaveBeenCalledTimes(1);
    const [variables] = mocks.setRepoScriptsMutate.mock.calls[0];
    expect(variables).toMatchObject({
      epicId: "",
      // Local runs in the checkout, so the repo's own toplevel - committable.
      workspacePath: WORKSPACE,
      setup: { default: "echo local" },
      refuseOlderHost: false,
    });
    expect(variables).not.toHaveProperty("requireWorktreeRoot");
  });

  it("does not show 'Saved' (and keeps the dialog open) when the write fails", async () => {
    // Regression: the dialog used to animate to "Saved" + close on a fixed timer
    // regardless of the mutation outcome, so a failed setRepoScripts read as a
    // false success. It must stay on "Save" when the write rejects.
    mocks.rejectSave.current = true;
    renderDialog(IN_EPIC_CONTEXT, summaryWith(null));

    fireEvent.change(setupDefaultField(), { target: { value: "make build" } });
    fireEvent.click(saveScriptsButton());
    expect(mocks.setRepoScriptsMutate).toHaveBeenCalledTimes(1);

    // Let the rejected save promise settle.
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole("button", { name: "Saved" })).toBeNull();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
  });

  it("waits for the first listing before offering to replace a saved Setup", () => {
    mocks.listAllForHost.mockReturnValue({
      data: undefined,
      isSuccess: false,
      error: null,
    });
    const { rerender } = renderDialog(IN_EPIC_CONTEXT, summaryWith(null));
    expect(screen.getByRole("status").textContent).toContain("Loading scripts");
    expect(screen.queryByLabelText("Setup script (Default)")).toBeNull();
    expect(saveScriptsButton().hasAttribute("disabled")).toBe(true);

    answerListing(initialWorktreeScripts);
    rerender();
    expect(setupDefaultField().value).toBe("make setup");
  });

  it("keeps the draft through a successful listing that briefly omits this worktree", () => {
    answerListing(initialWorktreeScripts);
    const { rerender } = renderDialog(IN_EPIC_CONTEXT, summaryWith(null));
    const field = setupDefaultField();
    fireEvent.change(field, { target: { value: "draft" } });
    mocks.listAllForHost.mockReturnValue({
      data: { worktrees: [] },
      isSuccess: true,
      error: null,
    });
    rerender();
    expect(setupDefaultField()).toBe(field);
    expect(saveScriptsButton().hasAttribute("disabled")).toBe(false);
    answerListing(initialWorktreeScripts);
    rerender();
    expect(setupDefaultField().value).toBe("draft");
  });

  it("keeps typed Setup when a refresh fails after a good listing", () => {
    answerListing(initialWorktreeScripts);
    const { rerender } = renderDialog(IN_EPIC_CONTEXT, summaryWith(null));
    fireEvent.change(setupDefaultField(), { target: { value: "bun i" } });
    mocks.listAllForHost.mockReturnValue({
      data: {
        worktrees: [{ worktreePath: "/wt/a", scripts: initialWorktreeScripts }],
      },
      isSuccess: false,
      error: new Error("offline"),
    });
    rerender();
    expect(setupDefaultField().value).toBe("bun i");
    fireEvent.click(saveScriptsButton());
    expect(mocks.setRepoScriptsMutate.mock.calls[0][0]).toMatchObject({
      setup: { default: "bun i", linux: "linux only" },
      teardown: { default: "make clean" },
    });
  });

  it("keeps Branch naming available after a failed first listing and opens the scripts on recovery", async () => {
    mocks.listAllForHost.mockReturnValue({
      data: undefined,
      isSuccess: false,
      error: new Error("offline"),
    });
    const { rerender } = renderDialog(IN_EPIC_CONTEXT, summaryWith(null));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Couldn't load this worktree's scripts.",
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByLabelText("Setup script (Default)")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Close" }).hasAttribute("disabled"),
    ).toBe(false);
    enableCustomPrefixAndType("topic");
    expect(screen.getByDisplayValue("topic")).toBe(
      screen.getByLabelText("Prefix"),
    );
    answerListing(initialWorktreeScripts);
    rerender();
    expect(setupDefaultField().value).toBe("make setup");
    expect(screen.getByDisplayValue("topic")).toBe(
      screen.getByLabelText("Prefix"),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    { source: "empty", scripts: null },
    { source: "populated", scripts: initialWorktreeScripts },
  ])(
    "blocks an unlisted worktree when the checkout is $source",
    ({ scripts }) => {
      mocks.listAllForHost.mockReturnValue({
        data: { worktrees: [] },
        isSuccess: true,
        error: null,
      });
      const { rerender } = renderDialog(IN_EPIC_CONTEXT, summaryWith(scripts));
      expect(screen.getByRole("alert").textContent).toContain(
        "Couldn't load this worktree's scripts.",
      );
      expect(screen.queryByLabelText("Setup script (Default)")).toBeNull();
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
      answerListing({ setup: osScript("own setup"), teardown: osScript("") });
      rerender();
      expect(setupDefaultField().value).toBe("own setup");
    },
  );

  it("starts a listed worktree without scripts blank and saves only its own commands", () => {
    answerListing(null);
    renderDialog(IN_EPIC_CONTEXT, summaryWith(initialWorktreeScripts));
    expect(setupDefaultField().value).toBe("");
    fireEvent.change(setupDefaultField(), { target: { value: "build" } });
    fireEvent.click(saveScriptsButton());
    expect(mocks.setRepoScriptsMutate.mock.calls[0][0]).toMatchObject({
      workspacePath: "/wt/a",
      setup: osScript("build"),
      teardown: osScript(""),
    });
  });

  describe("scripts that change while the window is open", () => {
    const outside = "/outside/Topic";
    const newScripts = {
      updatedAt: 1,
      setup: osScript("new setup"),
      teardown: osScript("new teardown"),
    };
    const closeButton = () => screen.getByText("Close", { selector: "button" });

    // Opens one kind of target. The result delivers the host's next answer.
    function openTarget(
      kind: string,
      scripts: typeof newScripts | null,
    ): {
      readonly onOpenChange: Mock;
      readonly arrive: (next: typeof newScripts | null) => void;
    } {
      if (kind === "Local") {
        useWorktreeIntentStagingStore
          .getState()
          .setIntent(STAGING_KEY, stagedLocalIntent());
        const local = renderDialog(PRE_CREATE_CONTEXT, summaryWith(scripts));
        return {
          onOpenChange: local.onOpenChange,
          arrive: (next) => local.refreshTo(summaryWith(next)),
        };
      }
      if (kind === "a listed worktree") {
        answerListing(scripts);
        const listed = renderDialog(IN_EPIC_CONTEXT, summaryWith(null));
        return {
          onOpenChange: listed.onOpenChange,
          arrive: (next) => {
            answerListing(next);
            listed.rerender();
          },
        };
      }
      pickWorktree(outside);
      mocks.listAllForHost.mockReturnValue({
        data: { worktrees: [] },
        isSuccess: true,
        error: null,
      });
      answerPicked(outside, scripts);
      const picked = renderDialog(PRE_CREATE_CONTEXT, pickedSummary(outside));
      return {
        onOpenChange: picked.onOpenChange,
        arrive: (next) => {
          answerPicked(outside, next);
          picked.rerender();
        },
      };
    }

    describe.each(["Local", "a listed worktree", "an outside worktree"])(
      "%s",
      (kind) => {
        it("shows them in an untouched form, with Save off and nothing to discard", () => {
          const { arrive, onOpenChange } = openTarget(kind, null);
          expect(setupDefaultField().value).toBe("");
          arrive(newScripts);
          expect(setupDefaultField().value).toBe("new setup");
          expect(saveScriptsButton().hasAttribute("disabled")).toBe(true);
          fireEvent.click(closeButton());
          expect(onOpenChange).toHaveBeenCalledWith(false);
        });

        it("keeps shown scripts when an answer has none, then follows the next ones", () => {
          const { arrive } = openTarget(kind, initialWorktreeScripts);
          arrive(null);
          expect(setupDefaultField().value).toBe("make setup");
          expect(saveScriptsButton().hasAttribute("disabled")).toBe(true);
          arrive(newScripts);
          expect(setupDefaultField().value).toBe("new setup");
          expect(saveScriptsButton().hasAttribute("disabled")).toBe(true);
        });

        it("keeps typed text, and asks before discarding it", () => {
          const { arrive, onOpenChange } = openTarget(
            kind,
            initialWorktreeScripts,
          );
          fireEvent.change(setupDefaultField(), { target: { value: "mine" } });
          arrive(newScripts);
          expect(setupDefaultField().value).toBe("mine");
          fireEvent.click(closeButton());
          expect(onOpenChange).not.toHaveBeenCalled();
          // Back at the text the window opened with, nothing is typed.
          fireEvent.change(setupDefaultField(), {
            target: { value: "make setup" },
          });
          expect(setupDefaultField().value).toBe("new setup");
          expect(saveScriptsButton().hasAttribute("disabled")).toBe(true);
        });
      },
    );

    it.each([
      ["Local", initialWorktreeScripts],
      ["Local", null],
      ["a listed worktree", initialWorktreeScripts],
      ["a listed worktree", null],
      ["an outside worktree", initialWorktreeScripts],
      ["an outside worktree", null],
    ])(
      "sends what the form of %s opened with, on every try",
      async (kind, opened) => {
        const { arrive } = openTarget(kind, opened);
        fireEvent.change(setupDefaultField(), { target: { value: "mine" } });
        arrive(newScripts);
        mocks.scriptsUpdated.current = false;
        const user = userEvent.setup();
        await user.click(saveScriptsButton());
        await user.click(saveScriptsButton());
        const { calls } = mocks.setRepoScriptsMutate.mock;
        expect(calls).toHaveLength(2);
        for (const [variables] of calls) {
          expect(variables).toMatchObject({
            openedWith: opened && {
              setup: opened.setup,
              teardown: opened.teardown,
            },
          });
        }
        expect(setupDefaultField().value).toBe("mine");
      },
    );

    it("tells the host that it opened blank when the list is older than the file", async () => {
      const { arrive } = openTarget("a listed worktree", null);
      // The file gets its commands now. No newer list has arrived.
      fireEvent.change(setupDefaultField(), { target: { value: "one word" } });
      mocks.scriptsUpdated.current = false;
      await userEvent.setup().click(saveScriptsButton());
      expect(mocks.setRepoScriptsMutate.mock.calls[0][0]).toMatchObject({
        workspacePath: "/wt/a",
        openedWith: null,
      });
      expect(setupDefaultField().value).toBe("one word");
      // The refusal reads the list again. Opened again, the window shows them.
      arrive(newScripts);
      cleanup();
      renderDialog(IN_EPIC_CONTEXT, summaryWith(null));
      expect(setupDefaultField().value).toBe("new setup");
    });

    it("fills an untouched Local form that opened before its folder was read", () => {
      useWorktreeIntentStagingStore
        .getState()
        .setIntent(STAGING_KEY, stagedLocalIntent());
      const { refreshTo } = renderDialog(PRE_CREATE_CONTEXT, {
        ...summaryWith(null),
        resolvedAt: null,
      });
      refreshTo(summaryWith(newScripts));
      expect(setupDefaultField().value).toBe("new setup");
      expect(saveScriptsButton().hasAttribute("disabled")).toBe(true);
    });

    it("asks before discarding typed text while a failed branch read runs again", () => {
      useWorktreeIntentStagingStore
        .getState()
        .setIntent(STAGING_KEY, stagedWorktreeIntent(null));
      const answerBranch = (isError: boolean) =>
        mocks.readScriptsAtRef.mockReturnValue({
          data: undefined,
          isSuccess: false,
          isError,
        });
      answerBranch(true);
      const { rerender, onOpenChange } = renderDialog(
        PRE_CREATE_CONTEXT,
        summaryWith(null),
      );
      fireEvent.change(setupDefaultField(), { target: { value: "mine" } });
      answerBranch(false);
      rerender();
      expect(setupDefaultField().value).toBe("mine");
      expect(saveScriptsButton().hasAttribute("disabled")).toBe(true);
      fireEvent.click(closeButton());
      expect(onOpenChange).not.toHaveBeenCalled();
    });

    it("keeps an untouched form through a gap in the list, then follows the next answer", () => {
      answerListing(initialWorktreeScripts);
      const { rerender } = renderDialog(IN_EPIC_CONTEXT, summaryWith(null));
      const field = setupDefaultField();
      mocks.listAllForHost.mockReturnValue({
        data: { worktrees: [] },
        isSuccess: true,
        error: null,
      });
      rerender();
      expect(setupDefaultField()).toBe(field);
      expect(field.value).toBe("make setup");
      answerListing(newScripts);
      rerender();
      expect(field.value).toBe("new setup");
    });

    it("shows one window's save in another, and only where nothing was typed", async () => {
      answerListing(initialWorktreeScripts);
      const [saving, untouched, typing] = [0, 1, 2].map(() => {
        const opened = renderDialog(IN_EPIC_CONTEXT, summaryWith(null));
        const inside = within(opened.container);
        return {
          rerender: opened.rerender,
          field: inside.getByLabelText<HTMLTextAreaElement>(
            "Setup script (Default)",
          ),
          save: inside.getByRole("button", { name: "Save" }),
        };
      });
      fireEvent.change(typing.field, { target: { value: "mine" } });
      fireEvent.change(saving.field, { target: { value: "new setup" } });
      await userEvent.setup().click(saving.save);
      expect(mocks.setRepoScriptsMutate).toHaveBeenCalledTimes(1);
      answerListing(newScripts);
      for (const each of [untouched, typing]) each.rerender();
      expect(untouched.field.value).toBe("new setup");
      expect(untouched.save.hasAttribute("disabled")).toBe(true);
      expect(typing.field.value).toBe("mine");
    });
  });

  describe("existing worktrees outside the managed listing", () => {
    const path = "/outside/Topic";
    beforeEach(() => {
      pickWorktree(path);
      mocks.listAllForHost.mockReturnValue({
        data: { worktrees: [] },
        isSuccess: true,
        error: null,
      });
    });

    it("waits for the picked checkout and preserves its Setup when only Teardown changes", () => {
      const { rerender } = renderDialog(
        PRE_CREATE_CONTEXT,
        pickedSummary(path),
      );
      expect(mocks.picked).toHaveBeenCalledWith({
        workspacePaths: [path],
        forceRefresh: true,
        scriptRefs: [],
      });
      expect(screen.getByRole("status").textContent).toContain(
        "Loading scripts",
      );
      expect(screen.queryByLabelText("Setup script (Default)")).toBeNull();
      const data = answerPicked(path, {
        setup: { ...osScript("outside"), windows: "win.cmd" },
        teardown: osScript("old"),
      });
      rerender();
      expect(setupDefaultField().value).toBe("outside");
      fireEvent.change(screen.getByDisplayValue("old"), {
        target: { value: "clean" },
      });
      mocks.picked.mockReturnValue({ data, isPending: false, isError: true });
      mocks.listAllForHost.mockReturnValue({
        data: { worktrees: [] },
        isSuccess: false,
        error: new Error("offline"),
      });
      rerender();
      fireEvent.click(saveScriptsButton());
      expect(mocks.setRepoScriptsMutate.mock.calls[0][0]).toMatchObject({
        workspacePath: path,
        setup: { ...osScript("outside"), windows: "win.cmd" },
        teardown: osScript("clean"),
        requireWorktreeRoot: true,
        refuseOlderHost: true,
      });
    });

    it("treats absent and unreadable scripts alike and starts blank", () => {
      answerPicked(path, null);
      renderDialog(PRE_CREATE_CONTEXT, pickedSummary(path));
      expect(setupDefaultField().value).toBe("");
      fireEvent.change(setupDefaultField(), { target: { value: "outside" } });
      fireEvent.click(saveScriptsButton());
      expect(mocks.setRepoScriptsMutate.mock.calls[0][0]).toMatchObject({
        workspacePath: path,
        teardown: osScript(""),
      });
    });

    it("uses the exact physical path Git offered even when the list names the link", () => {
      answerListing(initialWorktreeScripts);
      const physical = "/physical/a";
      pickWorktree(physical);
      answerPicked(physical, {
        setup: osScript("physical"),
        teardown: osScript(""),
      });
      renderDialog(PRE_CREATE_CONTEXT, pickedSummary(physical));
      expect(setupDefaultField().value).toBe("physical");
    });

    it("does not ask about a differently cased path or the source checkout", () => {
      pickWorktree("/outside/topic");
      const { rerender } = renderDialog(
        PRE_CREATE_CONTEXT,
        pickedSummary(path),
      );
      act(() => pickWorktree(WORKSPACE));
      rerender();
      expect(mocks.picked).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    });

    it("reads a bound checkout in an idle chat after the staged import is gone", () => {
      useWorktreeIntentStagingStore.setState({ intentByKey: {} });
      answerPicked("/wt/a", {
        setup: osScript("bound"),
        teardown: osScript(""),
      });
      renderDialog(IN_EPIC_CONTEXT, pickedSummary("/wt/a"));
      expect(setupDefaultField().value).toBe("bound");
    });

    it("keeps a prefix typed while a remembered import is loading", () => {
      const summary = pickedSummary(path);
      const folder = {
        workspacePath: WORKSPACE,
        repoIdentifier: null,
        isPrimary: true,
        isGitRepo: true,
        hasCommit: true,
        currentBranch: "main",
        defaultNewBranchName: "new",
        summary,
      };
      const entry = resolveRememberedFolderIntent({
        remembered: {
          kind: "import",
          workspacePath: WORKSPACE,
          worktreePath: path,
          repoIdentifier: null,
          isPrimary: true,
        },
        folder,
        branches: null,
      });
      if (!entry) throw new Error("Expected a remembered checkout");
      useWorktreeIntentStagingStore
        .getState()
        .setIntent(STAGING_KEY, { entries: [entry] });
      const { rerender } = renderDialog(PRE_CREATE_CONTEXT, summary);
      enableCustomPrefixAndType("remembered/");
      const prefix = screen.getByLabelText("Prefix");
      answerPicked(path, null);
      rerender();
      expect(screen.getByDisplayValue("remembered/")).toBe(prefix);
      expect(setupDefaultField().value).toBe("");
    });

    it("does not widen an unlisted binding or a failed inventory read into a lookup", async () => {
      useWorktreeIntentStagingStore.setState({ intentByKey: {} });
      const { rerender } = renderDialog(IN_EPIC_CONTEXT, pickedSummary(path));
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
      mocks.listAllForHost.mockReturnValue({
        data: undefined,
        isSuccess: false,
        error: new Error("offline"),
      });
      act(() => pickWorktree(path));
      rerender();
      await screen.findByRole("alert");
      expect(mocks.picked).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    });

    it("opens on the last good list when its refresh has failed", () => {
      mocks.listAllForHost.mockReturnValue({
        data: { worktrees: [] },
        isSuccess: false,
        error: new Error("offline"),
      });
      answerPicked(path, {
        setup: osScript("outside"),
        teardown: osScript(""),
      });
      renderDialog(PRE_CREATE_CONTEXT, pickedSummary(path));
      expect(mocks.picked).toHaveBeenCalled();
      expect(setupDefaultField().value).toBe("outside");
    });

    it.each([
      [path + "/", path],
      ["/outside//Topic", path],
      ["C:/outside/Topic/", "C:\\outside\\Topic"],
    ])("reads %s, typed by hand, as the checkout Git names", (typed, named) => {
      pickWorktree(typed);
      answerPicked(named, {
        setup: osScript("outside"),
        teardown: osScript(""),
      });
      renderDialog(PRE_CREATE_CONTEXT, pickedSummary(named));
      expect(mocks.picked).toHaveBeenCalledWith(
        expect.objectContaining({ workspacePaths: [named] }),
      );
      expect(setupDefaultField().value).toBe("outside");
      fireEvent.change(setupDefaultField(), { target: { value: "new" } });
      fireEvent.click(saveScriptsButton());
      expect(mocks.setRepoScriptsMutate.mock.calls[0][0]).toMatchObject({
        workspacePath: typed,
        requireWorktreeRoot: true,
        refuseOlderHost: true,
      });
    });

    it("uses the listed row for a managed pick without a second lookup", () => {
      pickWorktree("/wt/a");
      answerListing({ setup: osScript("managed"), teardown: osScript("") });
      renderDialog(PRE_CREATE_CONTEXT, pickedSummary("/wt/a"));
      expect(setupDefaultField().value).toBe("managed");
      expect(mocks.picked).not.toHaveBeenCalled();
    });

    it.each([{ resolvedAt: null }, { isGitRepo: false, worktrees: [] }])(
      "retains the edit through a transient checkout answer %j",
      (change) => {
        const data = answerPicked(path, initialWorktreeScripts);
        const { rerender } = renderDialog(
          PRE_CREATE_CONTEXT,
          pickedSummary(path),
        );
        fireEvent.change(setupDefaultField(), { target: { value: "draft" } });
        mocks.picked.mockReturnValue({
          data: { workspaces: [{ ...data.workspaces[0], ...change }] },
          isPending: false,
          isError: false,
        });
        rerender();
        expect(setupDefaultField().value).toBe("draft");
        expect(saveScriptsButton().hasAttribute("disabled")).toBe(false);
        answerPicked(path, initialWorktreeScripts);
        rerender();
        expect(setupDefaultField().value).toBe("draft");
      },
    );

    it("keeps text to copy if the checkout disappears and Save is refused", async () => {
      answerPicked(path, initialWorktreeScripts);
      const { rerender, onOpenChange } = renderDialog(
        PRE_CREATE_CONTEXT,
        pickedSummary(path),
      );
      fireEvent.change(setupDefaultField(), { target: { value: "draft" } });
      mocks.picked.mockReturnValue({
        data: { workspaces: [] },
        isPending: false,
        isError: false,
      });
      rerender();
      mocks.scriptsUpdated.current = false;
      await userEvent.setup().click(saveScriptsButton());
      expect(mocks.setRepoScriptsMutate.mock.calls[0][0]).toMatchObject({
        workspacePath: path,
        setup: { default: "draft" },
      });
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(setupDefaultField().value).toBe("draft");
      expect(saveScriptsButton().hasAttribute("disabled")).toBe(false);
    });

    it("blocks a host without the scoped read", () => {
      mocks.picked.mockReturnValue({
        data: undefined,
        isPending: false,
        isError: true,
      });
      renderDialog(PRE_CREATE_CONTEXT, pickedSummary(path));
      expect(screen.getByRole("alert").textContent).toContain("Couldn't load");
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    });

    it.each([
      { workspacePath: "/previous" },
      { isGitRepo: false },
      { resolvedAt: null },
      { worktrees: [gitRow(path, false), gitRow(WORKSPACE, true)] },
    ])("refuses an unverified checkout %j", (change) => {
      const row = answerPicked(path, initialWorktreeScripts).workspaces[0];
      mocks.picked.mockReturnValue({
        data: { workspaces: [{ ...row, ...change }] },
        isPending: false,
        isError: false,
      });
      renderDialog(PRE_CREATE_CONTEXT, pickedSummary(path));
      expect(screen.getByRole("alert").textContent).toContain("Couldn't load");
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    });
  });

  it("opens with cached source scripts after a failed refresh", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, stagedWorktreeIntent(null));
    mocks.readScriptsAtRef.mockReturnValue({
      data: { scripts: initialWorktreeScripts },
      isSuccess: false,
      isError: true,
    });
    renderDialog(PRE_CREATE_CONTEXT, summaryWith(null));
    expect(setupDefaultField().value).toBe("make setup");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the source scripts when a background refresh fails", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, stagedWorktreeIntent(null));
    const data = { scripts: initialWorktreeScripts };
    mocks.readScriptsAtRef.mockReturnValue({
      data,
      isSuccess: true,
      isError: false,
    });
    const { rerender } = renderDialog(PRE_CREATE_CONTEXT, summaryWith(null));
    fireEvent.change(setupDefaultField(), { target: { value: "make build" } });

    mocks.readScriptsAtRef.mockReturnValue({
      data,
      isSuccess: false,
      isError: true,
    });
    rerender();
    fireEvent.click(saveScriptsButton());

    expect(
      useWorktreeIntentStagingStore.getState().intentByKey[KEY_STRING]
        ?.entries[0],
    ).toMatchObject({
      scripts: {
        setup: { default: "make build", linux: "linux only" },
        teardown: { default: "make clean" },
      },
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps edits to a staged override when the source branch read settles", () => {
    useWorktreeIntentStagingStore.getState().setIntent(
      STAGING_KEY,
      stagedWorktreeIntent({
        setup: osScript("echo staged"),
        teardown: osScript(""),
      }),
    );

    mocks.readScriptsAtRef.mockReturnValue({
      data: undefined,
      isSuccess: false,
      isError: false,
    });
    const { rerender } = renderDialog(PRE_CREATE_CONTEXT, summaryWith(null));
    expect(setupDefaultField().value).toBe("echo staged");
    fireEvent.change(setupDefaultField(), { target: { value: "echo edited" } });
    mocks.readScriptsAtRef.mockReturnValue({
      data: { scripts: null },
      isSuccess: true,
      isError: false,
    });
    rerender();
    fireEvent.click(saveScriptsButton());
    const staged =
      useWorktreeIntentStagingStore.getState().intentByKey[KEY_STRING];
    expect(staged?.entries[0]).toMatchObject({
      scripts: { setup: { default: "echo edited" } },
    });
  });

  it("prefills from the SOURCE branch's committed scripts for a new worktree (not the primary checkout)", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, stagedWorktreeIntent(null));
    mocks.readScriptsAtRef.mockReturnValue({
      data: {
        scripts: { setup: osScript("echo branch"), teardown: osScript("") },
      },
      isSuccess: true,
      isError: false,
    });

    // summary.scripts is the primary checkout's value - it must NOT win over the
    // source branch's committed scripts.
    renderDialog(
      PRE_CREATE_CONTEXT,
      summaryWith({
        setup: osScript("echo primary"),
        teardown: osScript(""),
        updatedAt: 0,
      }),
    );

    expect(setupDefaultField().value).toBe("echo branch");
    expect(mocks.lastReadScriptsRef.current).toBe("main");
  });

  it("shows a spinner (no fields) until the source branch read settles", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, stagedWorktreeIntent(null));
    mocks.readScriptsAtRef.mockReturnValue({
      data: undefined,
      isSuccess: false,
      isError: false,
    });

    renderDialog(PRE_CREATE_CONTEXT, summaryWith(null));

    // No flash of the primary checkout: the editable field is withheld behind a
    // spinner until the source-branch read resolves.
    expect(screen.queryByLabelText("Setup script (Default)")).toBeNull();
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("on a failed source-branch read, starts blank with an error note (never the primary checkout)", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, stagedWorktreeIntent(null));
    mocks.readScriptsAtRef.mockReturnValue({
      data: undefined,
      isSuccess: false,
      isError: true,
    });

    // summary.scripts is the stale primary-checkout value — it must NOT be
    // seeded when the source-branch read fails.
    renderDialog(
      PRE_CREATE_CONTEXT,
      summaryWith({
        setup: osScript("echo primary"),
        teardown: osScript(""),
        updatedAt: 0,
      }),
    );

    expect(setupDefaultField().value).toBe("");
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  it.each(["C:/folder", "C:/folder/"])(
    "preserves the selected worktree's scripts when editing %s on Windows",
    (worktreePath) => {
      useWorktreeIntentStagingStore.getState().setIntent(STAGING_KEY, {
        entries: [
          {
            kind: "import",
            workspacePath: WORKSPACE,
            worktreePath,
            repoIdentifier: null,
            isPrimary: true,
          },
        ],
      });
      const own = {
        setup: osScript("echo setup"),
        teardown: osScript("echo clean"),
      };
      const main = {
        setup: osScript("echo main"),
        teardown: osScript("echo main clean"),
        updatedAt: 0,
      };
      mocks.listAllForHost.mockReturnValue({
        data: {
          worktrees: [
            { worktreePath: "C:\\Folder", scripts: main },
            { worktreePath: "C:\\folder", scripts: own },
          ],
        },
        error: null,
        isSuccess: true,
      });
      renderDialog(PRE_CREATE_CONTEXT, summaryWith(main));

      const setup = setupDefaultField();
      fireEvent.change(setup, { target: { value: setup.value + "!" } });
      fireEvent.click(saveScriptsButton());

      expect(mocks.setRepoScriptsMutate).toHaveBeenCalledTimes(1);
      expect(mocks.setRepoScriptsMutate.mock.calls[0][0]).toMatchObject({
        workspacePath: worktreePath,
        setup: osScript("echo setup!"),
        teardown: own.teardown,
      });
    },
  );

  it("prefills from the worktree's own env for an existing worktree", () => {
    answerListing({ setup: osScript("echo wt-own"), teardown: osScript("") });

    renderDialog(IN_EPIC_CONTEXT, summaryWith(null));

    expect(setupDefaultField().value).toBe("echo wt-own");
  });

  it.each([
    { target: "local", context: PRE_CREATE_CONTEXT },
    { target: "existing worktree", context: IN_EPIC_CONTEXT },
  ])(
    "keeps the $target script draft open when the host reports updated false",
    async ({ context }) => {
      mocks.scriptsUpdated.current = false;
      renderDialog(context, summaryWith(null));
      fireEvent.change(setupDefaultField(), {
        target: { value: "make build" },
      });
      await userEvent.setup().click(saveScriptsButton());

      expect(mocks.setRepoScriptsMutate).toHaveBeenCalledTimes(1);
      expect(setupDefaultField().value).toBe("make build");
      const save = screen.getByRole("button", { name: /^(Save|Saved)$/ });
      expect(save.textContent.trim()).toBe("Save");
      expect(save.hasAttribute("disabled")).toBe(false);
    },
  );

  it("renders scripts, then Branch naming, and titles the dialog Repository settings", () => {
    renderDialog(PRE_CREATE_CONTEXT, summaryWith(null));
    expect(
      screen.getByRole("heading", { name: "Repository settings" }),
    ).toBeTruthy();
    expect(
      screen.getByText(/Identity, lifecycle scripts, and branch prefix for a/),
    ).toBeTruthy();
    expect(screen.getByTestId("repo-branch-prefix-section")).toBeTruthy();
    expect(screen.getByText("Branch prefix")).toBeTruthy();
    expect(screen.getByText("Setup & teardown scripts")).toBeTruthy();
    // Information hierarchy: setup/teardown before branch naming.
    const scriptsEyebrow = screen.getByText("Setup & teardown scripts");
    const branchNaming = screen.getByText("Branch prefix");
    expect(
      scriptsEyebrow.compareDocumentPosition(branchNaming) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    // New-branch worktree: no disconnected top-level branch path block.
    expect(screen.queryByText("New worktree branch")).toBeNull();
  });

  it("never renders Branch naming (or the scripts eyebrow) for a non-Git folder", () => {
    renderDialog(PRE_CREATE_CONTEXT, {
      ...summaryWith(null),
      isGitRepo: false,
    });
    expect(screen.queryByTestId("repo-branch-prefix-section")).toBeNull();
    expect(screen.queryByText("Branch prefix")).toBeNull();
    // Without a Branch naming slot, the scripts section has no divider eyebrow
    // (single unlabeled section - same as before the redesign).
    expect(screen.queryByText("Setup & teardown scripts")).toBeNull();
    expect(screen.getByText(/Configure lifecycle scripts for a/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
  });

  it("keeps Branch naming Apply and scripts Save as independent actions", () => {
    renderDialog(IN_EPIC_CONTEXT, summaryWith(initialWorktreeScripts));
    expect(setupDefaultField().value).toBe("");
    expect(saveScriptsButton().hasAttribute("disabled")).toBe(true);
    fireEvent.click(saveScriptsButton());

    enableCustomPrefixAndType("team/");
    applyRepoPrefixOverride();
    expect(saveScriptsButton().hasAttribute("disabled")).toBe(true);
    expect(mocks.setRepoBranchPrefixMutate).toHaveBeenCalledTimes(1);
    expect(mocks.setRepoScriptsMutate).not.toHaveBeenCalled();

    fireEvent.change(setupDefaultField(), { target: { value: "bun install" } });
    fireEvent.click(saveScriptsButton());
    expect(mocks.setRepoScriptsMutate).toHaveBeenCalledTimes(1);
    // Scripts save must not re-fire the branch-prefix mutation.
    expect(mocks.setRepoBranchPrefixMutate).toHaveBeenCalledTimes(1);
    expect(mocks.setRepoScriptsMutate.mock.calls[0][0]).toMatchObject({
      epicId: "epic-1",
      workspacePath: "/wt/a",
      setup: { default: "bun install" },
    });
  });

  it("does not offer regenerate when the mutation resolves with updated: false", () => {
    // A non-git no-op, or a checkout that vanished between render and click -
    // either way the RPC call resolved, but nothing was actually persisted,
    // so the offer (and any "saved" state) must not appear.
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, stagedWorktreeIntent(null));
    mocks.repoBranchPrefixUpdated.current = false;
    const regenerate = vi.fn(
      (
        _path: string,
        prefixState: { readonly status: string; readonly value?: string },
        suffix: string,
      ) =>
        prefixState.status === "present" &&
        typeof prefixState.value === "string"
          ? `${prefixState.value}${suffix}`
          : `traycer/${suffix}`,
    );
    renderDialog(
      {
        ...PRE_CREATE_CONTEXT,
        regenerateBranchNameForWorkspace: regenerate,
      },
      summaryWith(null),
    );

    enableCustomPrefixAndType("team/");
    applyRepoPrefixOverride();

    expect(mocks.setRepoBranchPrefixMutate).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
    ).toBeNull();
    // Composition may run for the live preview, but onSaved must not fire so
    // the offer stays hidden.
  });

  it("does not show the regenerate offer until a repo-prefix save succeeds", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, stagedWorktreeIntent(null));

    renderDialog(PRE_CREATE_CONTEXT, summaryWith(null));

    expect(
      screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
    ).toBeNull();
  });

  it("offers regenerate only for a staged type:new branch after a successful prefix save", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, stagedWorktreeIntent(null));
    const regenerate = vi.fn(
      (
        _path: string,
        prefixState: { readonly status: string; readonly value?: string },
        suffix: string,
      ) =>
        prefixState.status === "present" &&
        typeof prefixState.value === "string"
          ? `${prefixState.value}${suffix}`
          : `traycer/${suffix}`,
    );
    renderDialog(
      {
        ...PRE_CREATE_CONTEXT,
        regenerateBranchNameForWorkspace: regenerate,
      },
      summaryWith(null),
    );

    enableCustomPrefixAndType("team/");
    applyRepoPrefixOverride();

    expect(mocks.setRepoBranchPrefixMutate).toHaveBeenCalledTimes(1);
    expect(
      screen.getByTestId("repo-branch-prefix-regenerate-offer"),
    ).toBeTruthy();
    // Composition runs for the live preview + Apply capture; the offer itself
    // is still pure UI until the user opts in (staging happens on click).
    expect(regenerate).toHaveBeenCalled();
  });

  it("does not offer regenerate for a staged existing-branch checkout", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, stagedCheckoutIntent());

    renderDialog(PRE_CREATE_CONTEXT, summaryWith(null));
    enableCustomPrefixAndType("team/");
    applyRepoPrefixOverride();

    expect(mocks.setRepoBranchPrefixMutate).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
    ).toBeNull();
  });

  it("does not offer regenerate for a local-mode staged folder", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, stagedLocalIntent());

    renderDialog(PRE_CREATE_CONTEXT, summaryWith(null));
    enableCustomPrefixAndType("team/");
    applyRepoPrefixOverride();

    expect(
      screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
    ).toBeNull();
  });

  it("does not offer regenerate for an already-created in-epic worktree", () => {
    renderDialog(IN_EPIC_CONTEXT, summaryWith(null));
    enableCustomPrefixAndType("team/");
    applyRepoPrefixOverride();

    expect(mocks.setRepoBranchPrefixMutate).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
    ).toBeNull();
  });

  it("Keep current dismisses the offer without staging a new branch name", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, stagedWorktreeIntent(null));
    const regenerate = vi.fn(
      (
        _path: string,
        prefixState: { readonly status: string; readonly value?: string },
        suffix: string,
      ) =>
        prefixState.status === "present" &&
        typeof prefixState.value === "string"
          ? `${prefixState.value}${suffix}`
          : `traycer/${suffix}`,
    );
    renderDialog(
      {
        ...PRE_CREATE_CONTEXT,
        regenerateBranchNameForWorkspace: regenerate,
      },
      summaryWith(null),
    );
    enableCustomPrefixAndType("team/");
    applyRepoPrefixOverride();

    fireEvent.click(screen.getByRole("button", { name: "Keep current" }));

    expect(
      screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
    ).toBeNull();
    const staged =
      useWorktreeIntentStagingStore.getState().intentByKey[KEY_STRING];
    const entry = staged?.entries[0];
    expect(entry?.kind === "worktree" ? entry.branch.name : null).toBe(
      "feat/login",
    );
  });

  it("Use new prefix stages the exact captured candidate (no second random pick)", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, stagedWorktreeIntent(null));
    // Track whether "Use new prefix" ever asked for a NEW composition with a
    // different suffix than the one already captured at Apply time. Preview
    // re-renders may still call regenerate with the same stable suffix - that
    // is fine; the regression is staging a freshly-picked different name.
    const suffixesSeen = new Set<string>();
    const regenerate = vi.fn(
      (
        _path: string,
        prefixState: { readonly status: string; readonly value?: string },
        suffix: string,
      ) => {
        suffixesSeen.add(suffix);
        return prefixState.status === "present" &&
          typeof prefixState.value === "string"
          ? `${prefixState.value}${suffix}`
          : `traycer/${suffix}`;
      },
    );
    renderDialog(
      {
        ...PRE_CREATE_CONTEXT,
        regenerateBranchNameForWorkspace: regenerate,
      },
      summaryWith(null),
    );
    enableCustomPrefixAndType("team/");
    // Capture the live Effective branch shown during editing - the same
    // composition inputs Apply will freeze into regenerateCandidate.
    const shownWhileEditing = readEffectiveBranchValue();
    applyRepoPrefixOverride();

    expect(regenerate).toHaveBeenCalled();
    // Apply's capture must have used the present draft + a suffix.
    expect(regenerate).toHaveBeenCalledWith(
      WORKSPACE,
      { status: "present", value: "team/" },
      expect.any(String),
    );
    const suffixesAtApply = new Set(suffixesSeen);

    fireEvent.click(screen.getByRole("button", { name: "Use new prefix" }));

    // Staging uses the frozen candidate string - equal to what editing showed.
    // Even if preview re-renders compose again, they must reuse the same suffix
    // (stable per mount); a second random pick would enlarge suffixesSeen.
    expect(suffixesSeen.size).toBe(suffixesAtApply.size);
    const staged =
      useWorktreeIntentStagingStore.getState().intentByKey[KEY_STRING];
    const entry = staged?.entries[0];
    expect(entry?.kind === "worktree" ? entry.branch.name : null).toBe(
      shownWhileEditing,
    );
    expect(
      screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
    ).toBeNull();
  });

  it("single-repo: Effective branch during editing equals the staged Use new prefix value", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, stagedWorktreeIntent(null));
    const regenerate = vi.fn(
      (
        _path: string,
        prefixState: { readonly status: string; readonly value?: string },
        suffix: string,
      ) =>
        prefixState.status === "present" &&
        typeof prefixState.value === "string"
          ? `${prefixState.value}${suffix}`
          : `traycer/${suffix}`,
    );
    renderDialog(
      {
        ...PRE_CREATE_CONTEXT,
        regenerateBranchNameForWorkspace: regenerate,
      },
      summaryWith(null),
    );
    enableCustomPrefixAndType("feat/");
    const shown = readEffectiveBranchValue();
    expect(shown.startsWith("feat/")).toBe(true);
    applyRepoPrefixOverride();
    fireEvent.click(screen.getByRole("button", { name: "Use new prefix" }));
    const staged =
      useWorktreeIntentStagingStore.getState().intentByKey[KEY_STRING];
    const entry = staged?.entries[0];
    expect(entry?.kind === "worktree" ? entry.branch.name : null).toBe(shown);
  });

  it("multi-repo: Effective branch during editing equals the staged Use new prefix value (slug inserted)", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, stagedWorktreeIntent(null));
    // Simulates the host wiring when 2+ git workspaces are staged: composition
    // inserts the repository slug between prefix and suffix.
    const regenerate = vi.fn(
      (
        _path: string,
        prefixState: { readonly status: string; readonly value?: string },
        suffix: string,
      ) =>
        prefixState.status === "present" &&
        typeof prefixState.value === "string"
          ? `${prefixState.value}app-${suffix}`
          : `traycer/app-${suffix}`,
    );
    renderDialog(
      {
        ...PRE_CREATE_CONTEXT,
        regenerateBranchNameForWorkspace: regenerate,
      },
      {
        ...summaryWith(null),
        repoIdentifier: { owner: "acme", repo: "app" },
      },
    );
    enableCustomPrefixAndType("team/");
    const shown = readEffectiveBranchValue();
    expect(shown).toMatch(/^team\/app-/);
    applyRepoPrefixOverride();
    fireEvent.click(screen.getByRole("button", { name: "Use new prefix" }));
    const staged =
      useWorktreeIntentStagingStore.getState().intentByKey[KEY_STRING];
    const entry = staged?.entries[0];
    expect(entry?.kind === "worktree" ? entry.branch.name : null).toBe(shown);
  });

  it("shows the picker's real staged proposal as Effective branch when one exists", () => {
    // Opening Environment after the picker already staged type:new "feat/login"
    // must show that exact name - not a fresh random composed candidate.
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, stagedWorktreeIntent(null));
    const regenerate = vi.fn(
      (
        _path: string,
        _prefixState: { readonly status: string; readonly value?: string },
        suffix: string,
      ) => `traycer/${suffix}`,
    );
    renderDialog(
      {
        ...PRE_CREATE_CONTEXT,
        regenerateBranchNameForWorkspace: regenerate,
      },
      summaryWith(null),
    );

    expect(readEffectiveBranchValue()).toBe("feat/login");
  });

  // Item 5 (layered-settings): while the post-save
  // regeneration offer is active, Effective branch must show the CAPTURED
  // candidate (not the old staged proposal), the offer must name that old
  // proposal separately, Use new prefix stages exactly the visible candidate,
  // and Keep current resumes ordinary proposal display. Apply and Remove
  // share this shape.
  describe("post-save regeneration offer display identity (item 5)", () => {
    function presentCompose(
      prefixState: { readonly status: string; readonly value?: string },
      suffix: string,
    ): string {
      return prefixState.status === "present" &&
        typeof prefixState.value === "string"
        ? `${prefixState.value}${suffix}`
        : `traycer/${suffix}`;
    }

    it("Apply: offer shows previous proposal; Effective branch is the captured candidate; Use new prefix stages that same visible value", () => {
      useWorktreeIntentStagingStore
        .getState()
        .setIntent(STAGING_KEY, stagedWorktreeIntent(null));
      const regenerate = vi.fn(
        (
          _path: string,
          prefixState: { readonly status: string; readonly value?: string },
          suffix: string,
        ) => presentCompose(prefixState, suffix),
      );
      renderDialog(
        {
          ...PRE_CREATE_CONTEXT,
          regenerateBranchNameForWorkspace: regenerate,
        },
        summaryWith(null),
      );

      // Pre-condition: picker already proposed feat/login.
      expect(readEffectiveBranchValue()).toBe("feat/login");

      enableCustomPrefixAndType("team/");
      const shownWhileEditing = readEffectiveBranchValue();
      expect(shownWhileEditing.startsWith("team/")).toBe(true);
      applyRepoPrefixOverride();

      // While the offer is active, Branch naming shows the CAPTURED candidate
      // (not the old staged proposal).
      const offer = screen.getByTestId("repo-branch-prefix-regenerate-offer");
      expect(offer.textContent).toMatch(/This picker already proposed/);
      expect(offer.textContent).toContain("feat/login");
      const visibleDuringOffer = readEffectiveBranchValue();
      expect(visibleDuringOffer).toBe(shownWhileEditing);
      expect(visibleDuringOffer).not.toBe("feat/login");

      // Use new prefix stages exactly what was rendered as Effective branch.
      fireEvent.click(screen.getByRole("button", { name: "Use new prefix" }));
      const staged =
        useWorktreeIntentStagingStore.getState().intentByKey[KEY_STRING];
      const entry = staged?.entries[0];
      expect(entry?.kind === "worktree" ? entry.branch.name : null).toBe(
        visibleDuringOffer,
      );
      expect(
        screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
      ).toBeNull();
    });

    it("Apply: Keep current dismisses the offer and resumes showing the old staged proposal", () => {
      useWorktreeIntentStagingStore
        .getState()
        .setIntent(STAGING_KEY, stagedWorktreeIntent(null));
      const regenerate = vi.fn(
        (
          _path: string,
          prefixState: { readonly status: string; readonly value?: string },
          suffix: string,
        ) => presentCompose(prefixState, suffix),
      );
      renderDialog(
        {
          ...PRE_CREATE_CONTEXT,
          regenerateBranchNameForWorkspace: regenerate,
        },
        summaryWith(null),
      );

      enableCustomPrefixAndType("team/");
      applyRepoPrefixOverride();

      // Offer active: candidate shown, previous named separately.
      expect(readEffectiveBranchValue()).not.toBe("feat/login");
      expect(
        screen.getByTestId("repo-branch-prefix-regenerate-offer").textContent,
      ).toContain("feat/login");

      fireEvent.click(screen.getByRole("button", { name: "Keep current" }));

      expect(
        screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
      ).toBeNull();
      // Nothing staged - ordinary currentProposedBranchName precedence resumes.
      expect(readEffectiveBranchValue()).toBe("feat/login");
      const staged =
        useWorktreeIntentStagingStore.getState().intentByKey[KEY_STRING];
      const entry = staged?.entries[0];
      expect(entry?.kind === "worktree" ? entry.branch.name : null).toBe(
        "feat/login",
      );
    });

    it("Remove: offer shows previous proposal; Effective branch is the inherited candidate; Use new prefix stages that same visible value", () => {
      useWorktreeIntentStagingStore
        .getState()
        .setIntent(STAGING_KEY, stagedWorktreeIntent(null));
      const regenerate = vi.fn(
        (
          _path: string,
          prefixState: { readonly status: string; readonly value?: string },
          suffix: string,
        ) => presentCompose(prefixState, suffix),
      );
      renderDialog(
        {
          ...PRE_CREATE_CONTEXT,
          regenerateBranchNameForWorkspace: regenerate,
        },
        {
          ...summaryWith(null),
          repoBranchPrefix: { status: "present", value: "team/" },
        },
      );

      // Saved override open: staged proposal still wins before Remove.
      expect(readEffectiveBranchValue()).toBe("feat/login");

      fireEvent.click(screen.getByRole("button", { name: "Remove prefix" }));
      fireEvent.click(screen.getByTestId("confirm-action"));

      const offer = screen.getByTestId("repo-branch-prefix-regenerate-offer");
      expect(offer.textContent).toMatch(/This picker already proposed/);
      expect(offer.textContent).toContain("feat/login");

      // After remove, captured candidate uses the inherited (global) prefix.
      const visibleDuringOffer = readEffectiveBranchValue();
      expect(visibleDuringOffer.startsWith("traycer/")).toBe(true);
      expect(visibleDuringOffer).not.toBe("feat/login");

      fireEvent.click(screen.getByRole("button", { name: "Use new prefix" }));
      const staged =
        useWorktreeIntentStagingStore.getState().intentByKey[KEY_STRING];
      const entry = staged?.entries[0];
      expect(entry?.kind === "worktree" ? entry.branch.name : null).toBe(
        visibleDuringOffer,
      );
      expect(
        screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
      ).toBeNull();
    });

    it("Remove: Keep current dismisses the offer and resumes showing the old staged proposal", () => {
      useWorktreeIntentStagingStore
        .getState()
        .setIntent(STAGING_KEY, stagedWorktreeIntent(null));
      const regenerate = vi.fn(
        (
          _path: string,
          prefixState: { readonly status: string; readonly value?: string },
          suffix: string,
        ) => presentCompose(prefixState, suffix),
      );
      renderDialog(
        {
          ...PRE_CREATE_CONTEXT,
          regenerateBranchNameForWorkspace: regenerate,
        },
        {
          ...summaryWith(null),
          repoBranchPrefix: { status: "present", value: "team/" },
        },
      );

      fireEvent.click(screen.getByRole("button", { name: "Remove prefix" }));
      fireEvent.click(screen.getByTestId("confirm-action"));

      expect(readEffectiveBranchValue()).not.toBe("feat/login");
      expect(
        screen.getByTestId("repo-branch-prefix-regenerate-offer").textContent,
      ).toContain("feat/login");

      fireEvent.click(screen.getByRole("button", { name: "Keep current" }));

      expect(
        screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
      ).toBeNull();
      expect(readEffectiveBranchValue()).toBe("feat/login");
      const staged =
        useWorktreeIntentStagingStore.getState().intentByKey[KEY_STRING];
      const entry = staged?.entries[0];
      expect(entry?.kind === "worktree" ? entry.branch.name : null).toBe(
        "feat/login",
      );
    });
  });

  // Item 6 (layered-settings): starting another repository-
  // prefix edit while a regeneration offer is active must dismiss that stale
  // offer immediately (before any draft typing). Dismissal is silent - not an
  // implicit "Keep current" / stage. A later successful Apply may create a
  // fresh offer; two actionable candidates must never coexist.
  describe("re-entry dismisses stale regeneration offer (item 6)", () => {
    interface StageCall {
      readonly key: WorktreeStagingKey;
      readonly workspacePath: string;
      readonly name: string;
    }

    interface StageCallTracker {
      readonly calls: StageCall[];
      readonly notCalled: () => void;
    }

    let stageTracker: StageCallTracker;
    let originalStageBranchName: (
      key: WorktreeStagingKey,
      workspacePath: string,
      name: string,
    ) => void;

    function presentCompose(
      prefixState: { readonly status: string; readonly value?: string },
      suffix: string,
    ): string {
      return prefixState.status === "present" &&
        typeof prefixState.value === "string"
        ? `${prefixState.value}${suffix}`
        : `traycer/${suffix}`;
    }

    beforeEach(() => {
      const calls: StageCall[] = [];
      originalStageBranchName =
        useWorktreeIntentStagingStore.getState().stageBranchName;
      useWorktreeIntentStagingStore.setState({
        stageBranchName: (key, workspacePath, name) => {
          calls.push({ key, workspacePath, name });
          originalStageBranchName(key, workspacePath, name);
        },
      });
      stageTracker = {
        calls,
        notCalled: () => {
          expect(calls).toHaveLength(0);
        },
      };
    });

    afterEach(() => {
      useWorktreeIntentStagingStore.setState({
        stageBranchName: originalStageBranchName,
      });
    });

    function renderWithRegenerate(): void {
      useWorktreeIntentStagingStore
        .getState()
        .setIntent(STAGING_KEY, stagedWorktreeIntent(null));
      const regenerate = vi.fn(
        (
          _path: string,
          prefixState: { readonly status: string; readonly value?: string },
          suffix: string,
        ) => presentCompose(prefixState, suffix),
      );
      renderDialog(
        {
          ...PRE_CREATE_CONTEXT,
          regenerateBranchNameForWorkspace: regenerate,
        },
        summaryWith(null),
      );
    }

    function applyAndShowOffer(prefix: string): string {
      enableCustomPrefixAndType(prefix);
      const candidate = readEffectiveBranchValue();
      applyRepoPrefixOverride();
      expect(
        screen.getByTestId("repo-branch-prefix-regenerate-offer"),
      ).toBeTruthy();
      return candidate;
    }

    function prefixInput(): HTMLInputElement {
      const field = screen.getByLabelText("Prefix");
      if (!(field instanceof HTMLInputElement)) {
        throw new Error("expected repository prefix input");
      }
      return field;
    }

    it("re-entry with a changed valid draft dismisses the offer immediately and keeps it gone", () => {
      renderWithRegenerate();
      const firstCandidate = applyAndShowOffer("team/");
      expect(readEffectiveBranchValue()).toBe(firstCandidate);

      // Enter editing BEFORE any typing - offer must already be gone.
      fireEvent.click(screen.getByRole("button", { name: "Edit prefix" }));
      expect(
        screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
      ).toBeNull();
      stageTracker.notCalled();

      // Type a different valid prefix - offer stays dismissed.
      fireEvent.change(prefixInput(), { target: { value: "eng/" } });
      expect(
        screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
      ).toBeNull();
      expect(readEffectiveBranchValue().startsWith("eng/")).toBe(true);
      stageTracker.notCalled();
    });

    it("re-entry with an unchanged draft still dismisses the offer (unconditional on entry)", () => {
      renderWithRegenerate();
      applyAndShowOffer("team/");

      fireEvent.click(screen.getByRole("button", { name: "Edit prefix" }));
      expect(
        screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
      ).toBeNull();
      // Seeded draft is the just-saved value; leave it alone.
      expect(prefixInput().value).toBe("team/");
      expect(
        screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
      ).toBeNull();
      stageTracker.notCalled();
    });

    it("re-entry with an invalid draft keeps the offer absent and shows Current effective branch fallback", () => {
      renderWithRegenerate();
      applyAndShowOffer("team/");

      fireEvent.click(screen.getByRole("button", { name: "Edit prefix" }));
      expect(
        screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
      ).toBeNull();

      fireEvent.change(prefixInput(), { target: { value: "has spaces" } });
      expect(
        screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
      ).toBeNull();
      expect(screen.getByText("Current staged")).toBeTruthy();
      // Invalid draft must not surface the bad prefix as a composed candidate;
      // the staged proposal still wins ordinary precedence once the offer is gone.
      expect(readEffectiveBranchValue()).toBe("feat/login");
      expect(screen.queryByText(/has spaces/)).toBeNull();
      stageTracker.notCalled();
    });

    it("subsequent Apply after re-entry yields a single fresh offer with item-5 identity", () => {
      renderWithRegenerate();
      const firstCandidate = applyAndShowOffer("team/");
      expect(
        screen.getByTestId("repo-branch-prefix-regenerate-offer").textContent,
      ).toContain("feat/login");

      fireEvent.click(screen.getByRole("button", { name: "Edit prefix" }));
      expect(
        screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
      ).toBeNull();
      stageTracker.notCalled();

      fireEvent.change(prefixInput(), { target: { value: "eng/" } });
      const secondCandidate = readEffectiveBranchValue();
      expect(secondCandidate.startsWith("eng/")).toBe(true);
      expect(secondCandidate).not.toBe(firstCandidate);
      applyRepoPrefixOverride();

      // Exactly one offer; previous proposal is what is still staged for THIS
      // save (feat/login), not a ghost of the first-round candidate.
      const offers = screen.getAllByTestId(
        "repo-branch-prefix-regenerate-offer",
      );
      expect(offers).toHaveLength(1);
      expect(offers[0]?.textContent).toContain("feat/login");
      expect(offers[0]?.textContent).toMatch(/This picker already proposed/);
      // Effective branch shows the NEW captured candidate for this save.
      expect(readEffectiveBranchValue()).toBe(secondCandidate);
      expect(readEffectiveBranchValue()).not.toBe(firstCandidate);

      fireEvent.click(screen.getByRole("button", { name: "Use new prefix" }));
      expect(stageTracker.calls).toEqual([
        {
          key: STAGING_KEY,
          workspacePath: WORKSPACE,
          name: secondCandidate,
        },
      ]);
      const staged =
        useWorktreeIntentStagingStore.getState().intentByKey[KEY_STRING];
      const entry = staged?.entries[0];
      expect(entry?.kind === "worktree" ? entry.branch.name : null).toBe(
        secondCandidate,
      );
      expect(
        screen.queryByTestId("repo-branch-prefix-regenerate-offer"),
      ).toBeNull();
    });
  });
});

function readEffectiveBranchValue(): string {
  const label = screen.getByText(
    /^(Example|Staged branch|Current example|Current staged)$/,
  );
  const row = label.closest("div");
  if (row === null) {
    throw new Error("expected effective branch row");
  }
  const code = row.querySelector("code");
  if (code === null) {
    throw new Error("expected effective branch code value");
  }
  return code.textContent;
}
