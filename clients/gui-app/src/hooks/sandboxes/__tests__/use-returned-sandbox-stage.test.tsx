/**
 * A message given back to a task's new-agent composer keeps its sandbox on
 * the draft: the composer stages it again after a reload, never over a pick
 * of its own, and a deleted draft takes it along.
 */
import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { draftTestWritePress } from "@/lib/drafts/__tests__/draft-test-request-methods";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import {
  deleteLandingDraftRow,
  deleteNewChatDraftRow,
} from "@/lib/drafts/draft-inventory-actions";
import {
  chooseAcme,
  ACME_ACCOUNT,
} from "@/hooks/sandboxes/__tests__/sandbox-payer-fixture";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import {
  markReturnedSandboxRestored,
  parseReturnedSandbox,
  returnedSandboxToJson,
  type ReturnedSandbox,
  type StoredReturnedSandbox,
} from "@/lib/sandboxes/returned-sandbox";
import {
  handPendingSandboxSend,
  returnPendingSandboxSendOnItsSandbox,
  stagedSandboxDestination,
} from "@/lib/sandboxes/pending-sandbox-send";
import { runStagedSandbox } from "@/lib/sandboxes/staged-sandbox-run";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import {
  created,
  deferredCreateHarness,
  harness as sandboxRunHarness,
  PERSONAL_NEW,
  SANDBOX_ID,
} from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";
import { EpicSessionLifecycleBridge } from "@/providers/auth-lifecycle-bridge";
import {
  holdHandoffOwner,
  readStagedSandbox,
  ownerGoneOnUnmount,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  applyNewChatHostDocument,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import {
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { budgetCatalogue } from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  useLandingReturnedSandbox,
  useNewConversationReturnedSandbox,
} from "../use-returned-sandbox-stage";

const EPIC_ID = "epic-1";
const SURFACE = newConversationSurfaceKey(EPIC_ID);

const MESSAGE: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "fix the login bug" }],
    },
  ],
};

const RETURNED: ReturnedSandbox = {
  target: {
    kind: "existing",
    hostId: "sbx-host",
    sandboxId: "sbx-1",
    name: "build-box",
    configuration: { kind: "personal" },
    verb: "resume",
  },
  clientRequestId: null,
};

/** As a draft keeps it: under the account that was signed in. */
function stored(returned: ReturnedSandbox): StoredReturnedSandbox {
  return { ...returned, userId: "user-a" };
}

const LOCAL_PICK: StagedSandboxTarget = {
  kind: "existing",
  hostId: "other-host",
  sandboxId: "sbx-2",
  name: "other-box",
  configuration: { kind: "personal" },
  verb: "start",
};

/** The draft a give-back leaves: the message, with its sandbox. */
function giveBack(): void {
  const drafts = useNewConversationModalStore.getState();
  drafts.setContent(EPIC_ID, MESSAGE);
  drafts.setReturnedSandbox(EPIC_ID, RETURNED);
}

/** A reload: the composer's stage is gone with the window, drafts are read back. */
async function reload(): Promise<void> {
  cleanup();
  const key = recordMapStorageKey(
    recordMapStorageKey(persistKey(STORE_KEYS.newConversationDraft), "user-a"),
    JSON.stringify(["draftPatchesByEpicId", stampDraftKey("user-a", EPIC_ID)]),
  );
  const saved = localStorage.getItem(key);
  useStagedSandboxStore.getState().clear(SURFACE);
  useNewConversationModalStore.setState({ draftPatchesByEpicId: {} });
  if (saved === null) localStorage.removeItem(key);
  else localStorage.setItem(key, saved);
  await useNewConversationModalStore.persist.rehydrate();
}

function mountComposer(): void {
  renderHook(() => useNewConversationReturnedSandbox(EPIC_ID, null));
}

function returnedOnDraft(): StoredReturnedSandbox | undefined {
  return useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
    ?.returnedSandbox;
}

beforeEach(installDraftStorageLock);

beforeEach(() => {
  localStorage.clear();
  useNewConversationModalStore.getState().resetForTests();
  useStagedSandboxStore.setState({ bySurface: {} });
  signInAs("user-a");
});

afterEach(() => {
  cleanup();
  useNewConversationModalStore.getState().resetForTests();
  useStagedSandboxStore.setState({ bySurface: {} });
  usePendingSandboxSendStore.setState({ sends: {} });
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  localStorage.clear();
});

describe("useNewConversationReturnedSandbox", () => {
  it("leaves this window's own pick when another window gives a message back to the same draft", () => {
    mountComposer();
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, LOCAL_PICK);
    });

    // The other window's give-back reaches this window's draft.
    act(() => {
      giveBack();
    });

    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "staged",
      target: LOCAL_PICK,
      clientRequestId: null,
    });
    expect(returnedOnDraft()).toEqual(stored(RETURNED));
  });

  it("stages nothing after the draft is deleted from Drafts and the window reloads", async () => {
    giveBack();
    const draftId =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
        ?.draftId ?? null;
    if (draftId === null) throw new Error("expected a draft id");

    deleteNewChatDraftRow(
      { epicId: EPIC_ID, draftId, ownerHostId: null },
      null,
      draftTestWritePress(),
    );
    await reload();
    mountComposer();

    expect(readStagedSandbox(SURFACE)).toBeNull();
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID],
    ).toBeUndefined();
  });
});

describe("a restored stage leaves with its draft", () => {
  it("clears the task composer's restored stage when it closes, and restores it with its key when it reopens", () => {
    const keyed: ReturnedSandbox = { ...RETURNED, clientRequestId: "key-1" };
    act(() => {
      const drafts = useNewConversationModalStore.getState();
      drafts.setContent(EPIC_ID, MESSAGE);
      drafts.setReturnedSandbox(EPIC_ID, keyed);
    });
    const composer = renderHook(() =>
      useNewConversationReturnedSandbox(EPIC_ID, null),
    );
    expect(readStagedSandbox(SURFACE)?.clientRequestId).toBe("key-1");

    composer.unmount();

    expect(readStagedSandbox(SURFACE)).toBeNull();
    expect(returnedOnDraft()).toEqual(stored(keyed));

    mountComposer();

    expect(readStagedSandbox(SURFACE)).toMatchObject({
      target: keyed.target,
      clientRequestId: "key-1",
    });
  });
});

describe("a task draft deleted while its composer shows it", () => {
  it("takes its restored stage with it", () => {
    act(() => {
      const drafts = useNewConversationModalStore.getState();
      drafts.setContent(EPIC_ID, MESSAGE);
      drafts.setReturnedSandbox(EPIC_ID, {
        ...RETURNED,
        clientRequestId: "key-1",
      });
    });
    mountComposer();
    const draftId =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
        ?.draftId ?? null;
    if (draftId === null) throw new Error("expected a draft id");
    expect(readStagedSandbox(SURFACE)?.clientRequestId).toBe("key-1");

    act(() => {
      deleteNewChatDraftRow(
        { epicId: EPIC_ID, draftId, ownerHostId: null },
        null,
        draftTestWritePress(),
      );
    });

    expect(readStagedSandbox(SURFACE)).toBeNull();
  });
});

describe("a task draft the host replaces with another line while its composer shows it", () => {
  it("takes its restored stage with it, so the new line holds none", () => {
    act(() => {
      const drafts = useNewConversationModalStore.getState();
      drafts.setContent(EPIC_ID, MESSAGE);
      drafts.setReturnedSandbox(EPIC_ID, {
        ...RETURNED,
        clientRequestId: "key-1",
      });
      // The draft's text has reached the host: its next document lands.
      useNewConversationModalStore.setState((state) => {
        const patch = state.draftPatchesByEpicId[EPIC_ID];
        if (patch === undefined) throw new Error("expected the draft");
        return {
          draftPatchesByEpicId: {
            [EPIC_ID]: { ...patch, syncedGeneration: patch.generation },
          },
        };
      });
    });
    mountComposer();
    expect(readStagedSandbox(SURFACE)?.clientRequestId).toBe("key-1");

    act(() => {
      applyNewChatHostDocument({
        ...newLineDocument("draft-other-line"),
        supersedes:
          useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
            ?.draftId ?? null,
      });
    });

    expect(returnedOnDraft()).toBeUndefined();
    expect(readStagedSandbox(SURFACE)).toBeNull();
  });
});

describe("a draft's record written while no composer shows it", () => {
  it("is staged when the composer opens, and leaves when it closes", () => {
    giveBack();
    expect(readStagedSandbox(SURFACE)).toBeNull();

    const composer = renderHook(() =>
      useNewConversationReturnedSandbox(EPIC_ID, null),
    );
    expect(readStagedSandbox(SURFACE)?.target).toEqual(RETURNED.target);

    composer.unmount();
    expect(readStagedSandbox(SURFACE)).toBeNull();
    expect(returnedOnDraft()).toEqual(stored(RETURNED));
  });

  it("stages nothing when the draft is deleted before its composer ever opens", () => {
    giveBack();
    const draftId =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
        ?.draftId ?? null;
    if (draftId === null) throw new Error("expected a draft id");
    deleteNewChatDraftRow(
      { epicId: EPIC_ID, draftId, ownerHostId: null },
      null,
      draftTestWritePress(),
    );

    mountComposer();

    expect(readStagedSandbox(SURFACE)).toBeNull();
  });

  it("keeps the restored create key when its replay is replaced after unmount", async () => {
    chooseAcme();
    const requestId = "restored-create-key";
    const returned: ReturnedSandbox = {
      target: PERSONAL_NEW,
      clientRequestId: requestId,
    };
    act(() => {
      const drafts = useNewConversationModalStore.getState();
      drafts.setContent(EPIC_ID, MESSAGE);
      drafts.setReturnedSandbox(EPIC_ID, returned);
    });
    const composer = renderHook(() =>
      useNewConversationReturnedSandbox(EPIC_ID, null),
    );
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      clientRequestId: requestId,
      keptCreateRequestId: requestId,
    });

    const pending = deferredCreateHarness(Date.now(), "creating");
    const stop = vi.spyOn(pending.auth, "runSandboxVerb");
    const running = runStagedSandbox(
      SURFACE,
      false,
      { taskId: null, resume: false },
      pending.deps,
    );
    await pending.createDispatched;
    composer.unmount();
    await useStagedSandboxStore.getState().pick(SURFACE, LOCAL_PICK, null);
    pending.resolveCreate(created);
    await running;

    expect(pending.auth.requests[0]?.clientRequestId).toBe(requestId);
    expect(pending.auth.requests[0]).not.toHaveProperty("accountContext");
    expect(stop).not.toHaveBeenCalled();
  });
});

describe("a newer destination marked while an older one is shown", () => {
  it("keeps the newer mark when the older stage is released, so the newer one leaves with its draft", () => {
    giveBack();
    const composer = renderHook(() =>
      useNewConversationReturnedSandbox(EPIC_ID, null),
    );
    expect(readStagedSandbox(SURFACE)?.target).toEqual(RETURNED.target);
    const stopped: ReturnedSandbox = {
      target: {
        kind: "existing",
        hostId: "sbx-host",
        sandboxId: "sbx-1",
        name: "build-box",
        configuration: { kind: "personal" },
        verb: "start",
      },
      clientRequestId: null,
    };

    // The draft's destination moves to the same sandbox, now stopped, and
    // the newer one is on the surface and marked before the older releases.
    act(() => {
      useNewConversationModalStore
        .getState()
        .setReturnedSandbox(EPIC_ID, stopped);
      useStagedSandboxStore.getState().stage(SURFACE, stopped.target);
      markReturnedSandboxRestored(SURFACE, stopped);
    });
    expect(readStagedSandbox(SURFACE)?.target).toEqual(stopped.target);

    composer.unmount();

    expect(readStagedSandbox(SURFACE)).toBeNull();
  });
});

describe("a teardown that clears every stage", () => {
  it("puts the shown draft's stage back, and never forgets its record", () => {
    mountComposer();
    act(() => giveBack());
    expect(readStagedSandbox(SURFACE)?.target).toEqual(RETURNED.target);

    act(() => useStagedSandboxStore.getState().clearAll());

    expect(returnedOnDraft()).toEqual(stored(RETURNED));
    expect(readStagedSandbox(SURFACE)?.target).toEqual(RETURNED.target);
  });
});

describe("a returned sandbox across an account switch", () => {
  it("is never restored into the next account's task composer", () => {
    signInAs("user-a");
    giveBack();
    // The switch clears every stage (`auth-lifecycle-bridge`); the draft stays.
    signInAs("user-b");
    useStagedSandboxStore.getState().clearAll();

    mountComposer();

    expect(readStagedSandbox(SURFACE)).toBeNull();
    act(() => signInAs("user-a"));
    expect(readStagedSandbox(SURFACE)?.target).toEqual(RETURNED.target);
  });
});

describe("a restored stage a send has taken up", () => {
  it.each(["creating", "handoff"] as const)(
    "stays on the surface when the composer closes in %s",
    (phase) => {
      act(() => {
        const drafts = useNewConversationModalStore.getState();
        drafts.setContent(EPIC_ID, MESSAGE);
        drafts.setReturnedSandbox(EPIC_ID, RETURNED);
      });
      const composer = renderHook(() =>
        useNewConversationReturnedSandbox(EPIC_ID, null),
      );
      act(() => {
        const staged = useStagedSandboxStore.getState();
        staged.begin(SURFACE, false, Date.now(), true);
        if (phase === "handoff") staged.report(SURFACE, { phase: "handoff" });
      });
      expect(readStagedSandbox(SURFACE)?.phase).toBe(phase);

      composer.unmount();

      expect(readStagedSandbox(SURFACE)).toMatchObject({
        phase,
        target: RETURNED.target,
      });
      expect(returnedOnDraft()).toEqual(stored(RETURNED));
    },
  );
});

describe("useLandingReturnedSandbox", () => {
  const WINDOW_SURFACE = "landing:window-test";
  const STORED_CREATE_KEY = "returned-create-key";

  function installReturnedDraft(
    id: string,
    returned: ReturnedSandbox | null,
  ): void {
    const drafts = useLandingDraftStore.getState();
    drafts.installLandingDraft({
      id,
      content: MESSAGE,
      selection: null,
      lastTouchedAt: Date.now(),
      settings: null,
      workspace: emptyLandingDraftWorkspaceSnapshot(),
      closed: false,
      returnedSandbox: null,
      namedHostId: null,
      durability: "saved",
    });
    drafts.setDraftReturnedSandbox(id, returned);
  }

  beforeEach(() => {
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  });

  afterEach(() => {
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  });

  async function handDraftToTask(
    epicId: string,
    epicConfirmed: boolean,
  ): Promise<string> {
    const { request, content, text, settings } = pendingSend({});
    const id = handPendingSandboxSend({
      fromSurfaceKey: WINDOW_SURFACE,
      epicId,
      request,
      content,
      text,
      settings,
      epicConfirmed,
      landingMode: "browser",
      now: 2_000,
    });
    if (id === null) throw new Error("Task did not take the staged create");
    const owner = holdPendingSandboxSendOwnership(id);
    onTestFinished(owner.release);
    expect(await owner.ready).toBe(true);
    return id;
  }

  it("reuses the pre-task key when an unconfirmed task returns the message to Drafts", async () => {
    const previous = useAuthStore.getState();
    onTestFinished(() => useAuthStore.setState(previous));
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-a", userName: "A", email: "a@example.com" },
        { userId: "user-a", username: "A" },
        [],
      );
    const store = useStagedSandboxStore.getState();
    chooseAcme();
    store.stage(WINDOW_SURFACE, PERSONAL_NEW);
    store.report(WINDOW_SURFACE, {
      draftStart: true,
      ownerId: "landing-draft",
    });
    const requestId = store.begin(WINDOW_SURFACE, false, 1_000, false);
    if (requestId === null) throw new Error("Pre-task create did not start");
    useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
    const failedId = await handDraftToTask("failed-task", false);
    const returned = returnPendingSandboxSendOnItsSandbox(failedId);
    if (returned.kind !== "landing-draft")
      throw new Error(`Failed task return was ${returned.kind}`);

    renderHook(() =>
      useLandingReturnedSandbox(WINDOW_SURFACE, returned.draftId, true),
    );
    const newEpicId = "epic-retry-new-task";
    const id = await handDraftToTask(newEpicId, true);
    const key = pendingSendSurfaceKey(id);
    onTestFinished(holdHandoffOwner(key, null, ownerGoneOnUnmount));
    const built = sandboxRunHarness({}, true, 1_000_000);
    onTestFinished(() => built.directory.dispose());
    vi.spyOn(built.auth, "getSandboxCatalogue").mockResolvedValue({
      kind: "ok",
      catalogue: budgetCatalogue(480_000),
    });
    await runStagedSandbox(
      key,
      false,
      { taskId: newEpicId, resume: true },
      { ...built.deps, windowSurfaceKey: () => WINDOW_SURFACE },
    );
    expect(built.auth.requests).toMatchObject([
      {
        clientRequestId: requestId,
        createdByTaskId: null,
        accountContext: ACME_ACCOUNT,
      },
    ]);
    expect(readStagedSandbox(key)?.createdSandboxId).toBe(SANDBOX_ID);
    expect(usePendingSandboxSendStore.getState().sends[id]?.epicId).toBe(
      newEpicId,
    );
  });

  it("refuses a returned draft whose sandbox settings have a malformed payer", () => {
    expect(
      parseReturnedSandbox({
        ...stored({ target: PERSONAL_NEW, clientRequestId: null }),
        target: { ...PERSONAL_NEW, account: { type: "TEAM", teamId: "" } },
      }),
    ).toBeNull();
  });

  it("refuses a saved create with a malformed team instead of charging the owner", () => {
    const saved = stored({
      target: PERSONAL_NEW,
      clientRequestId: STORED_CREATE_KEY,
    });
    expect(
      parseReturnedSandbox({
        ...saved,
        createAccount: { type: "TEAM", teamId: "" },
      }),
    ).toBeNull();
  });

  it("takes a deleted draft's restored stage off the composer, so the next draft shown holds none", () => {
    installReturnedDraft("draft-a", { ...RETURNED, clientRequestId: "key-a" });
    installReturnedDraft("draft-b", null);
    const composer = renderHook<void, { readonly draftId: string }>(
      (props) => useLandingReturnedSandbox(WINDOW_SURFACE, props.draftId, true),
      { initialProps: { draftId: "draft-a" } },
    );
    expect(readStagedSandbox(WINDOW_SURFACE)?.clientRequestId).toBe("key-a");
    const shown = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === "draft-a");
    if (shown === undefined) throw new Error("expected draft A");

    act(() => {
      deleteLandingDraftRow(shown, null, null);
    });
    composer.rerender({ draftId: "draft-b" });

    expect(readStagedSandbox(WINDOW_SURFACE)).toBeNull();
    expect(
      Object.values(useStagedSandboxStore.getState().bySurface).map(
        (stage) => stage?.clientRequestId,
      ),
    ).not.toContain("key-a");
  });

  it("never restores another account's returned sandbox into this window's composer", () => {
    signInAs("user-a");
    installReturnedDraft("draft-a", RETURNED);
    signInAs("user-b");
    useStagedSandboxStore.getState().clearAll();

    renderHook(() =>
      useLandingReturnedSandbox(WINDOW_SURFACE, "draft-a", true),
    );

    expect(readStagedSandbox(WINDOW_SURFACE)).toBeNull();
  });

  it("holds the owner's draft and stage only while the owner is signed in, and restores both when the owner returns", () => {
    installReturnedDraft("draft-a", RETURNED);
    function Composer(): null {
      useLandingReturnedSandbox(WINDOW_SURFACE, "draft-a", true);
      return null;
    }
    render(
      <EpicSessionLifecycleBridge>
        <Composer />
      </EpicSessionLifecycleBridge>,
    );
    expect(readStagedSandbox(WINDOW_SURFACE)?.target).toEqual(RETURNED.target);

    act(() => signInAs("user-b"));
    expect(readStagedSandbox(WINDOW_SURFACE)).toBeNull();
    expect(landingDraftIds()).not.toContain("draft-a");

    act(() => signInAs("user-a"));
    expect(landingDraftContent("draft-a")).toEqual(MESSAGE);
    expect(landingReturned("draft-a")).toEqual(stored(RETURNED));
    expect(readStagedSandbox(WINDOW_SURFACE)?.target).toEqual(RETURNED.target);

    act(() =>
      useAuthStore.setState({ status: "signed-out", contextMetadata: null }),
    );
    expect(readStagedSandbox(WINDOW_SURFACE)).toBeNull();
    expect(landingDraftIds()).not.toContain("draft-a");

    act(() => signInAs("user-a"));
    expect(landingDraftContent("draft-a")).toEqual(MESSAGE);
    expect(landingReturned("draft-a")).toEqual(stored(RETURNED));
    expect(readStagedSandbox(WINDOW_SURFACE)?.target).toEqual(RETURNED.target);
  });

  it.each([719, 720.5, 2147483648, "720", null])(
    "rejects a returned draft with an invalid Linux period %j",
    (keepProgramsMinutes) => {
      const target = {
        ...STAGED_NEW_TARGET,
        shape: { ...STAGED_NEW_TARGET.shape, keepProgramsMinutes },
      };
      expect(
        parseReturnedSandbox({
          target,
          userId: "user-a",
          clientRequestId: null,
        }),
      ).toBeNull();
    },
  );

  it("rejects a returned Windows draft with a Linux program period", () => {
    const target = {
      ...STAGED_NEW_TARGET,
      shape: {
        ...STAGED_NEW_TARGET.shape,
        os: "windows",
        keepProgramsMinutes: 720,
      },
    };
    expect(
      parseReturnedSandbox({ target, userId: "user-a", clientRequestId: null }),
    ).toBeNull();
  });

  it("never writes the window's host pin when it restores", () => {
    installReturnedDraft("draft-a", RETURNED);
    const before = useSurfaceHostSelectionStore.getState().selections;

    renderHook(() =>
      useLandingReturnedSandbox(WINDOW_SURFACE, "draft-a", true),
    );

    expect(readStagedSandbox(WINDOW_SURFACE)?.target).toEqual(RETURNED.target);
    expect(useSurfaceHostSelectionStore.getState().selections).toBe(before);
  });

  it.each([
    { name: "legacy record", task: {} },
    ...[720, 4320].map((keepProgramsMinutes) => ({
      name: `Linux sandbox with ${keepProgramsMinutes} minutes`,
      task: {
        target: {
          ...STAGED_NEW_TARGET,
          shape: { ...STAGED_NEW_TARGET.shape, keepProgramsMinutes },
        },
      },
    })),
    {
      name: "choice before the first create",
      task: {
        target: { ...PERSONAL_NEW, account: ACME_ACCOUNT },
        clientRequestId: null,
      },
    },
    {
      name: "pre-task create",
      task: { createTaskId: null, createAccount: ACME_ACCOUNT },
    },
    { name: "New bot create", task: { createTaskId: EPIC_ID } },
  ])(
    "preserves the original task of a $name through local storage and restore",
    ({ task }) => {
      const destination = {
        target: PERSONAL_NEW,
        clientRequestId: STORED_CREATE_KEY,
        ...task,
      };
      const json = returnedSandboxToJson({ ...destination, userId: "user-a" });
      localStorage.setItem("returned-sandbox-test", JSON.stringify(json));
      const restored = parseReturnedSandbox(
        JSON.parse(localStorage.getItem("returned-sandbox-test") ?? "null"),
      );
      if (restored === null)
        throw new Error("Returned sandbox JSON was rejected");
      installReturnedDraft("draft-a", restored);
      renderHook(() =>
        useLandingReturnedSandbox(WINDOW_SURFACE, "draft-a", true),
      );
      const stage = readStagedSandbox(WINDOW_SURFACE);
      if (stage === null) throw new Error("Returned sandbox was not staged");
      expect(stagedSandboxDestination(stage)).toStrictEqual(destination);
    },
  );

  it("stages only the shown draft's sandbox when a hidden draft's composer is also mounted", () => {
    const shown: ReturnedSandbox = {
      target: {
        kind: "existing",
        hostId: "sbx-shown-host",
        sandboxId: "sbx-shown",
        name: "shown-box",
        configuration: { kind: "personal" },
        verb: "resume",
      },
      clientRequestId: null,
    };
    installReturnedDraft("draft-hidden", RETURNED);
    installReturnedDraft("draft-shown", shown);

    renderHook(() =>
      useLandingReturnedSandbox(WINDOW_SURFACE, "draft-hidden", false),
    );
    renderHook(() =>
      useLandingReturnedSandbox(WINDOW_SURFACE, "draft-shown", true),
    );

    expect(readStagedSandbox(WINDOW_SURFACE)?.target).toEqual(shown.target);
  });

  // The landing composer either changes its draft, or a retained composer
  // hides while another shows.
  it.each<LandingShape>([
    "one composer changing its draft",
    "two composers trading places",
  ])(
    "stages each draft's own sandbox as the shown draft changes: %s",
    (shape) => {
      const first: ReturnedSandbox = { ...RETURNED, clientRequestId: "key-a" };
      const second: ReturnedSandbox = {
        target: {
          kind: "existing",
          hostId: "sbx-b-host",
          sandboxId: "sbx-b",
          name: "b-box",
          configuration: { kind: "personal" },
          verb: "start",
        },
        clientRequestId: null,
      };
      installReturnedDraft("draft-a", first);
      installReturnedDraft("draft-b", second);
      const show = mountLanding(shape, WINDOW_SURFACE);

      show("draft-a");
      expect(readStagedSandbox(WINDOW_SURFACE)).toMatchObject({
        target: first.target,
        clientRequestId: "key-a",
      });

      show("draft-b");
      expect(readStagedSandbox(WINDOW_SURFACE)).toMatchObject({
        target: second.target,
        clientRequestId: null,
      });
      expect(landingReturned("draft-a")).toEqual(stored(first));
      expect(landingReturned("draft-b")).toEqual(stored(second));

      show("draft-a");
      expect(readStagedSandbox(WINDOW_SURFACE)).toMatchObject({
        target: first.target,
        clientRequestId: "key-a",
      });
      expect(landingReturned("draft-b")).toEqual(stored(second));
    },
  );
});

/**
 * Mounts the window's landing composer(s) and returns a way to show a draft:
 * one composer whose draft changes, or one retained composer per draft with
 * only the shown one active.
 */
type LandingShape =
  | "one composer changing its draft"
  | "two composers trading places";

function mountLanding(
  shape: LandingShape,
  surfaceKey: string,
): (draftId: "draft-a" | "draft-b") => void {
  if (shape === "one composer changing its draft") {
    const composer = renderHook<void, { readonly draftId: string | null }>(
      (props) => useLandingReturnedSandbox(surfaceKey, props.draftId, true),
      { initialProps: { draftId: null } },
    );
    return (draftId) => composer.rerender({ draftId });
  }
  const composers = renderHook<void, { readonly shown: string | null }>(
    (props) => {
      useLandingReturnedSandbox(
        surfaceKey,
        "draft-a",
        props.shown === "draft-a",
      );
      useLandingReturnedSandbox(
        surfaceKey,
        "draft-b",
        props.shown === "draft-b",
      );
    },
    { initialProps: { shown: null } },
  );
  return (draftId) => composers.rerender({ shown: draftId });
}

function landingDraftIds(): readonly string[] {
  return useLandingDraftStore.getState().drafts.map((draft) => draft.id);
}

function landingDraftContent(draftId: string): unknown {
  return useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId)?.content;
}

function landingReturned(
  draftId: string,
): StoredReturnedSandbox | null | undefined {
  return useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId)?.returnedSandbox;
}

function signInAs(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId, username: userId },
  });
}

/** The host's document for another draft line in this task's composer. */
function newLineDocument(draftId: string): DraftDocument {
  return {
    draftId,
    kind: "new-chat",
    target: { epicId: EPIC_ID, chatId: null, blockId: null },
    revision: 1,
    lastTouchedAt: 1,
    workspace: null,
    ownerHostId: "owner-host",
    origin: "own",
    adoption: { state: "adopted", hostId: "owner-host" },
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    supersedes: null,
    portable: {
      content: MESSAGE,
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}
