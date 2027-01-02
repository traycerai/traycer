import { createElement, type ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { authorizedHomes } from "@/components/environments/authorized-homes";
import { TaskEnvironmentContext } from "@/components/environments/task-environment-context";
import {
  suggestDraftHome,
  useLiveDraftTarget,
} from "@/components/environments/use-live-draft-target";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scopedBytes } from "@traycer/protocol/environment/__tests__/environment-operations-fixtures";
import { spendSummarySchema } from "@traycer/protocol/environment/operation-codecs";
import {
  draftCreateTarget,
  replayDraftTarget,
  showDraftPreview,
} from "@/hooks/environment/draft-preview";
import { useAuthStore } from "@/stores/auth/auth-store";
import type {
  SendPreview,
  TaskCreate,
} from "@traycer/protocol/environment/environment-operations";
import type { DirectoryPage } from "@traycer/protocol/environment/directory";
import type { EnvironmentBinding } from "@traycer/protocol/environment/standing";
import type { DesktopPerWindowStatePatch } from "@/lib/windows/types";
import { setMobileApp } from "@/lib/mobile-app";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import { createDesktopWindowsBridgeForTests } from "@/lib/windows/test-support/desktop-windows-bridge";
import {
  readDraftEnvironment,
  reconcileLandingDraftEnvironment,
  writeDraftEnvironment,
} from "@/stores/home/landing-draft-environment";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

vi.mock("@/hooks/auth/use-host-ownership", () => ({
  useHostOwnership: () => ({
    data: { environmentId: DEFAULT_ID, owner: DEFAULT.owner },
  }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth: { environmentCloud: () => ({}) } }),
}));
vi.mock("@/hooks/environment/computer-placement", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/environment/computer-placement")
  >()),
  environmentBindings: (_cloud: unknown, _identity: unknown, id: string) =>
    Promise.resolve(
      id === PRODUCTION_ID
        ? ["east", "west"].map((hostId) => ({ kind: "personal", hostId }))
        : [],
    ),
}));

const ACCOUNT = "phone-account";
const DRAFT_ID = "old-phone-home-draft";
const TASK_ID = "legacy-production-task";
const TEAM_ID = "team-acme";
const DEFAULT_ID = "env_01HZY8M0J7N6K5P4Q3R2S1T0VW";
const PRODUCTION_ID = "env_01HZY8M0J7N6K5P4Q3R2S1T0VX";
const HOST_ID = "phone-host";

const DEFAULT: DirectoryPage["authorized"][number] = {
  owner: { kind: "team", teamId: TEAM_ID },
  environmentId: DEFAULT_ID,
  generation: "4",
  directoryRevision: "8",
  rosterRevision: "3",
  audienceRevision: "2",
  accessRevision: "9",
  name: "Acme",
  isDefault: true,
  role: "Editor",
  capabilities: ["read", "createWork", "useComputer"],
  audience: "everyone",
  orderKey: "a",
};

const PRODUCTION: DirectoryPage["authorized"][number] = {
  ...DEFAULT,
  environmentId: PRODUCTION_ID,
  generation: "1",
  directoryRevision: "8",
  name: "Production",
  isDefault: false,
  orderKey: "b",
};

const DIRECTORY: DirectoryPage = {
  authorized: [DEFAULT, PRODUCTION],
  owners: [
    {
      owner: DEFAULT.owner,
      total: 2,
      directoryRevision: DEFAULT.directoryRevision,
      capabilities: [],
      seatId: "seat-1",
    },
  ],
  nextCursor: null,
};

const DEFAULT_BINDING: EnvironmentBinding = {
  owner: DEFAULT.owner,
  environmentId: DEFAULT.environmentId,
  generation: DEFAULT.generation,
  hostId: HOST_ID,
  kind: "sandbox",
  mode: "team",
  boundEnvironmentId: DEFAULT.environmentId,
  sharingGeneration: 1,
  remoteAccessEpoch: 0,
  movingAcceptanceId: null,
};

const LEGACY_CREATE: TaskCreate = {
  operation: {
    operationId: "operation-old-draft",
    fingerprint: "fingerprint-old-draft",
    actor: { personId: ACCOUNT, seatId: "seat-1", actingAs: null },
    target: {
      owner: DEFAULT.owner,
      environmentId: DEFAULT_ID,
      generation: DEFAULT.generation,
      directoryRevision: DEFAULT.directoryRevision,
      rosterRevision: DEFAULT.rosterRevision,
      audienceRevision: DEFAULT.audienceRevision,
      accessRevision: DEFAULT.accessRevision,
    },
  },
  itemId: "item-old-draft",
  taskId: TASK_ID,
  type: "epic",
  parent: null,
  execution: DEFAULT_BINDING,
  payerId: TEAM_ID,
  confirmationRef: "reviewed",
  creationId: "create-old-draft",
  receiverNamespace: null,
  restoreEpoch: null,
};

function oldPhoneDraft() {
  const store = useLandingDraftStore.getState();
  const id = store.createDraft(null);
  store.setDraftIntro(id, {
    kind: "task",
    badgeColor: null,
    openedAt: 1,
    accountId: ACCOUNT,
    hostId: HOST_ID,
    environment: {
      bucket: "team",
      id: DEFAULT_ID,
      ownerId: TEAM_ID,
      hostId: null,
    },
  });
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((candidate) => candidate.id === id);
  if (draft === undefined) throw new Error("Expected the legacy phone draft");
  return draft;
}

describe("phone landing draft environment recovery", () => {
  afterEach(() => {
    setMobileApp(false);
    setDesktopEpicOwnershipBridge(null);
    window.localStorage.clear();
    useLandingDraftStore.setState(useLandingDraftStore.getInitialState());
  });

  it("keeps an old desktop or phone task target scoped to its account and draft", () => {
    setMobileApp(true);
    writeDraftEnvironment(ACCOUNT, DRAFT_ID, LEGACY_CREATE);

    expect(readDraftEnvironment(ACCOUNT, DRAFT_ID)).toEqual(LEGACY_CREATE);
    expect(readDraftEnvironment("another-account", DRAFT_ID)).toBeNull();
    expect(readDraftEnvironment(ACCOUNT, "another-draft")).toBeNull();
  });

  it("does not restore a desktop draft placement into another window", () => {
    const calls = {
      claims: [] as string[],
      releases: [] as string[],
      focusRequests: [] as string[],
      perWindowUpdates: [] as DesktopPerWindowStatePatch[],
    };
    const firstWindow = createDesktopWindowsBridgeForTests(calls, {
      ok: true,
    });
    setDesktopEpicOwnershipBridge(firstWindow);
    writeDraftEnvironment(ACCOUNT, DRAFT_ID, LEGACY_CREATE);
    setDesktopEpicOwnershipBridge({ ...firstWindow, windowId: "window-b" });

    expect(readDraftEnvironment(ACCOUNT, DRAFT_ID)).toBeNull();
  });

  it("reconciles a legacy Default marker while a sibling environment exists", () => {
    setMobileApp(true);
    const draft = oldPhoneDraft();

    expect(
      reconcileLandingDraftEnvironment(
        draft,
        ACCOUNT,
        DIRECTORY,
        DEFAULT_BINDING,
      ),
    ).toEqual({ kind: "default", home: DEFAULT });
  });

  const unresolvedCases: Array<{
    readonly label: string;
    readonly directory: DirectoryPage;
    readonly binding: EnvironmentBinding | null;
    readonly outcome: "unavailable" | "unresolved";
  }> = [
    {
      label: "when Default is not authorized",
      directory: { ...DIRECTORY, authorized: [PRODUCTION] },
      binding: DEFAULT_BINDING,
      outcome: "unavailable",
    },
    {
      label: "when Default cannot create work",
      directory: {
        ...DIRECTORY,
        authorized: [
          { ...DEFAULT, capabilities: ["read", "useComputer"] },
          PRODUCTION,
        ],
      },
      binding: DEFAULT_BINDING,
      outcome: "unavailable",
    },
    {
      label: "when a replacement computer is not authorized",
      directory: {
        ...DIRECTORY,
        authorized: [
          { ...DEFAULT, capabilities: ["read", "createWork"] },
          PRODUCTION,
        ],
      },
      binding: DEFAULT_BINDING,
      outcome: "unavailable",
    },
    {
      label: "when the phone is bound to a sibling",
      directory: DIRECTORY,
      binding: {
        ...DEFAULT_BINDING,
        environmentId: PRODUCTION_ID,
        boundEnvironmentId: PRODUCTION_ID,
      },
      outcome: "unavailable",
    },
    {
      label: "until the directory has finished paging",
      directory: { ...DIRECTORY, authorized: [PRODUCTION], nextCursor: "next" },
      binding: DEFAULT_BINDING,
      outcome: "unresolved",
    },
    {
      label: "until the marked phone host has a binding",
      directory: DIRECTORY,
      binding: null,
      outcome: "unresolved",
    },
  ];

  it.each(unresolvedCases)(
    "does not restore old intent $label",
    ({ directory, binding, outcome }) => {
      setMobileApp(true);
      const draft = oldPhoneDraft();

      expect(
        reconcileLandingDraftEnvironment(draft, ACCOUNT, directory, binding),
      ).toEqual({ kind: outcome });
    },
  );
});

describe("phone draft dispatch", () => {
  const press = {
    draftId: DRAFT_ID,
    taskId: TASK_ID,
    hostId: HOST_ID,
    teamId: TEAM_ID,
  };
  const original = useAuthStore.getState();
  const changed = "Check the environment and computer before sending.";
  let hide: (() => void) | undefined;

  afterEach(() => {
    hide?.();
    hide = undefined;
    useAuthStore.setState(original);
    setMobileApp(false);
    writeDraftEnvironment(ACCOUNT, DRAFT_ID, null);
    window.localStorage.clear();
  });

  function signIn(directory: DirectoryPage) {
    setMobileApp(true);
    const identity = { userId: ACCOUNT, username: "Meera", directory };
    useAuthStore.setState({ status: "signed-in", contextMetadata: identity });
    return identity;
  }

  function offer(directory: DirectoryPage, expiresAtMs: number) {
    const { operation, payerId } = LEGACY_CREATE;
    const preview: SendPreview = {
      operation,
      payerId,
      selected: operation.target,
      implied: operation.target,
      execution: { ...DEFAULT_BINDING, registrationGen: 0 },
      hostName: "Computer",
      location: "Office",
      audience: DEFAULT.audience,
      readerCount: 2,
      readers: "everyone",
      payerName: DEFAULT.name,
      quote: null,
      totals: spendSummarySchema.parse(JSON.parse(scopedBytes.billing)).spend,
      remaining: null,
      expiresAtMs,
      confirmationRef: "shown",
    };
    hide?.();
    hide = showDraftPreview(DRAFT_ID, { identity: signIn(directory), preview });
    return preview;
  }

  function mountTarget(page: DirectoryPage) {
    const client = new QueryClient();
    const joined = authorizedHomes(
      page,
      [{ teamId: TEAM_ID, slug: "acme", avatarUrl: null }],
      ACCOUNT,
    );
    const pin = vi.fn();
    suggestDraftHome(DRAFT_ID, joined[0]);
    const mounted = renderHook(
      () =>
        useLiveDraftTarget({
          draftId: DRAFT_ID,
          placement: {
            target: { resolvedHostId: HOST_ID },
            pin: { setSelection: pin },
          },
          staged: null,
        }),
      {
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(
            QueryClientProvider,
            { client },
            createElement(
              TaskEnvironmentContext.Provider,
              { value: { joined, byTask: new Map() } },
              children,
            ),
          ),
      },
    );
    return { ...mounted, pin };
  }

  it("keeps a focused task suggestion in the sole Personal Default on the ordinary Send path", () => {
    const owner = { kind: "personal" as const, userId: ACCOUNT };
    const page: DirectoryPage = {
      authorized: [{ ...DEFAULT, owner, role: "owner" }],
      owners: [{ ...DIRECTORY.owners[0], owner, total: 1 }],
      nextCursor: null,
    };
    signIn(page);
    const view = mountTarget(page);
    expect(view.result.current).toEqual({
      target: null,
      blocked: false,
      scoped: false,
    });
    view.unmount();
  });

  it("restores a pre-Send Production choice with exactly its two computers and no automatic pin", async () => {
    signIn(DIRECTORY);
    const view = mountTarget(DIRECTORY);
    const target = view.result.current.target;
    if (!target) throw new Error("Missing destination menu");
    act(() => target.choose(PRODUCTION_ID));
    view.unmount();
    expect(readDraftEnvironment(ACCOUNT, DRAFT_ID)).toBeNull();
    const reopened = mountTarget(DIRECTORY);
    expect(reopened.result.current.target?.preview.home.id).toBe(PRODUCTION_ID);
    await waitFor(() =>
      expect(reopened.result.current.target?.candidateHostIds).toEqual(
        new Set(["east", "west"]),
      ),
    );
    expect(reopened.pin).not.toHaveBeenCalled();
    expect(reopened.result.current.blocked).toBe(true);
    reopened.unmount();
  });

  it("blocks both unscoped paths while another owner page may follow", () => {
    const page = {
      ...DIRECTORY,
      authorized: [DEFAULT],
      owners: [{ ...DIRECTORY.owners[0], total: 1 }],
    };
    signIn(page);
    expect(draftCreateTarget(press, null, false)).toBeUndefined();
    expect(replayDraftTarget(press)).toBeUndefined();
    signIn({ ...page, nextCursor: "more" });
    expect(() => draftCreateTarget(press, null, false)).toThrow(changed);
    expect(() => replayDraftTarget(press)).toThrow(changed);
  });

  it("requires a scoped target while sign-in holds back a partial directory", () => {
    setMobileApp(true);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: {
        userId: ACCOUNT,
        username: "Meera",
        directoryIncomplete: true,
      },
    });
    expect(() => draftCreateTarget(press, null, false)).toThrow(changed);
    expect(() => replayDraftTarget(press)).toThrow(changed);
  });

  it("stores and replays the exact reviewed operation with registration generation zero", () => {
    const preview = offer(DIRECTORY, Date.now() + 60000);
    const expected = {
      ...LEGACY_CREATE,
      itemId: TASK_ID,
      confirmationRef: "shown",
      creationId: preview.operation.operationId,
      execution: preview.execution,
    };
    expect(draftCreateTarget(press, preview, false)).toEqual(expected);
    hide?.();
    expect(replayDraftTarget(press)).toEqual(expected);
    expect(() =>
      replayDraftTarget({ ...press, hostId: "replacement" }),
    ).toThrow(changed);
  });

  it("refuses expired and superseded previews before saving a target", () => {
    const expired = offer(DIRECTORY, Date.now() - 1);
    expect(() => draftCreateTarget(press, expired, false)).toThrow(changed);
    const previous = offer(DIRECTORY, Date.now() + 60000);
    offer(DIRECTORY, Date.now() + 60000);
    expect(() => draftCreateTarget(press, previous, false)).toThrow(changed);
    expect(readDraftEnvironment(ACCOUNT, DRAFT_ID)).toBeNull();
  });

  it.each(["createWork", "useComputer"])(
    "rechecks %s on a saved target",
    (lost) => {
      const preview = offer(DIRECTORY, Date.now() + 60000);
      draftCreateTarget(press, preview, false);
      const next = offer(
        {
          ...DIRECTORY,
          authorized: [
            {
              ...DEFAULT,
              capabilities: DEFAULT.capabilities.filter(
                (right) => right !== lost,
              ),
            },
            PRODUCTION,
          ],
        },
        Date.now() + 60000,
      );
      expect(() => draftCreateTarget(press, next, false)).toThrow(changed);
      expect(() => replayDraftTarget(press)).toThrow(changed);
    },
  );
});
