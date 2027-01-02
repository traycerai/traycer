import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import { SettingsDirectoryRefresh } from "../settings-directory-refresh";
import {
  environmentDeleteSchema,
  environmentRenameSchema,
  environmentCreateDraftSchema,
  statusRequestSchema,
  environmentCreateSchema,
} from "@traycer/protocol/environment/operation-codecs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitForElementToBeRemoved,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { directoryPageSchema } from "@traycer/protocol/environment/directory";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import {
  ACCESS_HOST_ID,
  fakeEnvironmentCloud,
  type FakeEnvironmentCloudResponder,
} from "@/components/settings/host-scope/__tests__/host-access-test-support";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { version } from "@/hooks/environment/environment-version";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { toast } from "sonner";
import {
  CLOUD_UNAVAILABLE_MESSAGE,
  SECRETS_NO_ANSWER_MESSAGE,
} from "@traycer-clients/shared/environment/environment-cloud";
import { useEnvironmentsPageStore } from "@/stores/settings/environments-page-store";
import {
  CreatedEnvironmentRefresh,
  CreatedEnvironmentRows,
} from "../created-environment-refresh";
import { LiveEnvironmentDirectory } from "../live-environment-directory";
import { use } from "react";
import { SettingsPickerContext } from "../settings-picker-context";
import { NamedSettingsProvider } from "../named-settings-provider";

const personal = { kind: "personal", userId: "person" } as const;
const original = {
  ...directory.authorized[0],
  owner: personal,
  role: "owner",
  audience: "personal",
  capabilities: ["read", "useComputer", "moveComputerOut"],
};
const destination = {
  ...directory.authorized[0],
  environmentId: "env_00000000000000000000000002",
  name: "Engineering",
  role: "editor",
  capabilities: ["read", "useComputer", "moveComputerIn"],
};
const page = directoryPageSchema.parse({
  ...directory,
  owners: [
    { ...directory.owners[0], owner: personal, seatId: null, total: 1 },
    { ...directory.owners[0], total: 1 },
  ],
  authorized: [original, destination],
});

const auth = {
  currentAuthEra: () => ({
    identity: personal.userId,
    credentialGeneration: 1,
  }),
  readHostOwnership: (hostId: string): Promise<HostOwnershipResult> =>
    Promise.resolve({
      kind: "ok",
      host: {
        hostId,
        owner: { kind: "user", id: personal.userId },
        kind: "personal",
        sharingGeneration: 1,
        environmentId: null,
      },
    }),
  fetchAuthenticatedUser: vi.fn<() => Promise<null>>(),
  environmentCloud: vi.fn<() => EnvironmentCloud>(),
  revalidateCurrentContextAfterInvalidation:
    vi.fn<() => Promise<{ kind: string }>>(),
};

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth }),
  useAuthService: () => auth,
}));

const initialAuth = useAuthStore.getState();
const initialPick = useSettingsEnvironmentPickStore.getState();
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useEnvironmentsPageStore.getState().reset();
  useAuthStore.setState(initialAuth, true);
  useSettingsEnvironmentPickStore.setState(initialPick, true);
  auth.environmentCloud.mockReset();
  auth.revalidateCurrentContextAfterInvalidation.mockReset();
  auth.fetchAuthenticatedUser.mockReset();
});

it("keeps an unbound computer in Personal during Move and clears its label when placement no longer matches", async () => {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: {
      userId: personal.userId,
      username: "Meera",
      directory: page,
      scopedMethods: new Map([
        ["scoped.host.directory", { major: 1, minor: 0 }],
      ]),
    },
    shareableTeams: [{ teamId: "team", slug: "Acme", avatarUrl: null }],
  });
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: destination.environmentId },
  });
  const binding = {
    owner: personal,
    environmentId: original.environmentId,
    generation: original.generation,
    hostId: ACCESS_HOST_ID,
    kind: "personal",
    mode: "local",
    boundEnvironmentId: null,
    registrationGen: 0,
    sharingGeneration: 1,
    remoteAccessEpoch: 0,
    movingAcceptanceId: "pending-move",
  };
  const service = fakeEnvironmentCloud(() => ({
    status: 200,
    body: { bindings: [binding] },
  }));
  auth.environmentCloud.mockReturnValue(service.cloud);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <NamedSettingsProvider>
          <LiveEnvironmentDirectory
            controls={{
              query: "",
              preview: vi.fn(),
              localRow: null,
              remainingLocal: () => null,
            }}
            computer={{ hostId: ACCESS_HOST_ID, localLabel: "This computer" }}
          />
        </NamedSettingsProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );

  expect(
    await screen.findByText("This computer is in Personal"),
  ).not.toBeNull();
  expect(service.requests).toMatchObject([
    {
      method: "GET",
      url:
        service.cloud.authnBaseUrl +
        "/api/v3/hosts/placements?environmentId=" +
        original.environmentId,
    },
  ]);
  const home = within(screen.getByRole("group", { name: "Default" }));
  expect(home.getByText("Only you · This computer")).not.toBeNull();
  const team = screen.getByRole("group", { name: destination.name });
  expect(within(team).getByRole("button", { pressed: true })).not.toBeNull();
  expect(team.textContent).not.toContain("This computer");
  expect(screen.queryByText("Local")).toBeNull();

  binding.generation = String(Number(original.generation) + 1);
  await act(() => client.invalidateQueries());
  expect(await screen.findByText("Only you")).not.toBeNull();
  expect(service.requests).toHaveLength(2);
  expect(screen.queryByText(/This computer/)).toBeNull();
});

function DraftSetting() {
  const picker = use(SettingsPickerContext);
  return <input aria-label={picker?.selected.name ?? "Loading"} />;
}

it("keeps unsaved settings when the remaining directory pages arrive", () => {
  const account = { userId: personal.userId, username: "Meera" };
  useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { ...account, directoryIncomplete: true },
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NamedSettingsProvider>
        <DraftSetting />
      </NamedSettingsProvider>
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Edited while loading" },
  });
  act(() => {
    useAuthStore.setState({
      contextMetadata: {
        ...account,
        directory: page,
        scopedMethods: new Map([
          ["scoped.directory.list", { major: 1, minor: 0 }],
        ]),
      },
    });
  });
  expect(screen.getByRole("textbox", { name: original.name })).toBe(
    screen.getByDisplayValue("Edited while loading"),
  );
});

function CurrentSelection() {
  const picker = use(SettingsPickerContext);
  if (!picker) return null;
  return (
    <button type="button" onClick={() => picker.onSelect(picker.selected.id)}>
      {picker.selected.name}
    </button>
  );
}
it("keeps the local Shell source when the checked Personal placement is pressed", () => {
  const pick = {
    kind: "local",
    hostId: ACCESS_HOST_ID,
    hostName: "My computer",
  } as const;
  useSettingsEnvironmentPickStore.setState({ pick });
  const metadata = {
    userId: personal.userId,
    username: "Meera",
    directory: page,
  };
  useAuthStore.setState({ status: "signed-in", contextMetadata: metadata });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NamedSettingsProvider>
        <CurrentSelection />
      </NamedSettingsProvider>
    </QueryClientProvider>,
  );
  expect(screen.queryByRole("button")).toBeNull();
  act(() => {
    useAuthStore.setState({
      contextMetadata: {
        ...metadata,
        scopedMethods: new Map([
          ["scoped.host.directory", { major: 1, minor: 0 }],
        ]),
      },
    });
  });
  const acts = useSettingsEnvironmentPickStore.getState().acts;
  fireEvent.click(screen.getByRole("button", { name: original.name }));
  expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(pick);
  expect(useSettingsEnvironmentPickStore.getState().acts).toBe(acts);
});

function mountedCreate() {
  const id = "env_00000000000000000000000003";
  const owner = {
    ...page.owners[0],
    capabilities: ["createEnvironment", "manageBilling"],
  };
  const metadata = {
    userId: personal.userId,
    username: "Meera",
    directory: directoryPageSchema.parse({
      ...page,
      owners: [owner],
      authorized: [
        { ...original, capabilities: [...original.capabilities, "shareFrom"] },
      ],
    }),
    scopedMethods: new Map([
      ["scoped.environment.previewCreate", { major: 1, minor: 0 }],
      ["scoped.environment.create", { major: 1, minor: 0 }],
      ["scoped.operation.status", { major: 1, minor: 0 }],
    ]),
  };
  useAuthStore.setState({ status: "signed-in", contextMetadata: metadata });
  useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
  const lost = { create: false, status: false };
  const service = fakeEnvironmentCloud(({ url, body }) => {
    if (url.endsWith("/preview")) {
      const draft = environmentCreateDraftSchema.parse(body);
      return {
        status: 200,
        body: {
          operationId: draft.operationId,
          previewRef: "ref-" + draft.name,
          everywhere: [{ kind: "connector", name: "Shared " + draft.name }],
          shared: draft.copyFrom
            ? [{ kind: "profile", name: "Work sign-in" }]
            : [],
          copied: draft.copyFrom ? ["shell", "setupScript"] : [],
          peopleCount: 1,
          roleCounts: { owner: 1 },
          capabilities: [],
        },
      };
    }
    const lookup = url.endsWith("/status");
    if (lookup ? lost.status : lost.create) return { status: 503, body: null };
    const input = lookup
      ? statusRequestSchema.parse(body)
      : environmentCreateSchema.parse(body);
    return {
      status: 200,
      body: {
        kind: "applied",
        operationId: input.operationId,
        receiptId: input.operationId,
        effectIds: [id],
        environmentId: id,
      },
    };
  });
  auth.environmentCloud.mockReturnValue(service.cloud);
  auth.revalidateCurrentContextAfterInvalidation.mockImplementation(() => {
    useAuthStore.setState({
      contextMetadata: {
        ...metadata,
        directory: directoryPageSchema.parse({
          ...page,
          owners: [{ ...owner, total: 2, directoryRevision: "5" }],
          authorized: [
            { ...original, directoryRevision: "5" },
            {
              ...original,
              environmentId: id,
              name: "Projects",
              isDefault: false,
              orderKey: "b",
              directoryRevision: "5",
            },
          ],
        }),
      },
    });
    return Promise.resolve({ kind: "valid" });
  });
  renderDirectory();
  return { metadata, service, lost };
}

function renderDirectory() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0, retryDelay: 40 } },
  });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <NamedSettingsProvider>
          <CreatedEnvironmentRefresh />
          <CreatedEnvironmentRows />
          <LiveEnvironmentDirectory
            computer={null}
            controls={{
              query: "",
              preview: vi.fn(),
              localRow: null,
              remainingLocal: () => null,
            }}
          />
        </NamedSettingsProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return client;
}
async function openForm() {
  fireEvent.click(screen.getByRole("button", { name: "New environment" }));
  const name = await screen.findByRole("textbox", { name: "Name" });
  const submit = screen.getByRole("button", { name: "Create environment" });
  async function changeName(value: string) {
    vi.useFakeTimers();
    try {
      fireEvent.change(name, { target: { value } });
      expect(submit.hasAttribute("disabled")).toBe(true);
      act(() => {
        vi.advanceTimersByTime(250);
      });
    } finally {
      vi.useRealTimers();
    }
    await screen.findByText("Shared " + value);
  }
  return { submit, changeName };
}
it("requires a fresh preview on edit and refreshes Personal after one confirmed create", async () => {
  const { service } = mountedCreate();
  const { submit, changeName } = await openForm();
  await changeName("Draft");
  expect(screen.queryByText("Work sign-in")).toBeNull();
  fireEvent.click(
    screen.getByRole("radio", { name: "Copy Default’s settings" }),
  );
  expect(submit.hasAttribute("disabled")).toBe(true);
  await changeName("Projects");
  expect(screen.getByText("Work sign-in")).not.toBeNull();
  expect(screen.getByText("Shell · Setup script")).not.toBeNull();
  act(() => {
    submit.click();
    submit.click();
  });
  expect(await screen.findByRole("group", { name: "Projects" })).not.toBeNull();
  expect(auth.revalidateCurrentContextAfterInvalidation).toHaveBeenCalledTimes(
    1,
  );
  const [first, last, commit] = service.requests;
  expect(service.requests).toHaveLength(3);
  expect(first.url).toBe(last.url);
  expect(last.url).toBe(
    service.cloud.authnBaseUrl + "/api/v3/environments/preview",
  );
  expect(commit.url).toBe(service.cloud.authnBaseUrl + "/api/v3/environments");
  expect(commit.body).toEqual({
    ...environmentCreateDraftSchema.parse(last.body),
    previewRef: "ref-Projects",
  });
  expect(commit.body).toMatchObject({
    name: "Projects",
    copyFrom: { environmentId: original.environmentId },
    owner: personal,
    actor: { personId: "person", seatId: null },
    audience: "personal",
    chosen: [],
    initialLimit: null,
  });
});

it("recovers the original receipt after both replies are lost and the form is reopened at a new revision", async () => {
  const { service, lost, metadata } = mountedCreate();
  useEnvironmentsPageStore.getState().setSearchQuery("Default");
  const error = vi.spyOn(toast, "error");
  const first = await openForm();
  await first.changeName("Projects");
  lost.create = true;
  lost.status = true;
  const failed = new Promise<void>((resolve) =>
    error.mockImplementationOnce(() => {
      resolve();
      return "lost";
    }),
  );
  await act(async () => {
    first.submit.click();
    await failed;
  });
  expect(error).toHaveBeenCalledWith(SECRETS_NO_ANSWER_MESSAGE.change);
  const input = environmentCreateSchema.parse(service.requests[1].body);
  act(() =>
    useAuthStore.setState({
      contextMetadata: {
        ...metadata,
        directory: {
          ...metadata.directory,
          owners: metadata.directory.owners.map((owner) => ({
            ...owner,
            directoryRevision: "5",
          })),
          authorized: metadata.directory.authorized.map((home) => ({
            ...home,
            directoryRevision: "5",
          })),
        },
      },
    }),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  lost.status = false;
  const retry = await openForm();
  await retry.changeName("Projects");
  retry.submit.click();
  await screen.findByRole("group", { name: "Projects" });
  expect(useEnvironmentsPageStore.getState().searchQuery).toBe("");
  expect(
    service.requests.filter((req) => req.url.endsWith("/environments")),
  ).toHaveLength(1);
  expect(
    service.requests
      .slice(2)
      .map((req) => statusRequestSchema.strip().parse(req.body)),
  ).toEqual(
    Array(3).fill({
      actor: input.actor,
      operationId: input.operationId,
      fingerprint: input.fingerprint,
    }),
  );
});

it.each([false, true])(
  "retries a valid sign-in lacking the created id without writing again (partial page %s)",
  async (partial) => {
    const { service, metadata } = mountedCreate();
    const retry = Promise.withResolvers<void>();
    const resumed = Promise.withResolvers<void>();
    const refresh = auth.revalidateCurrentContextAfterInvalidation;
    const complete = refresh.getMockImplementation();
    if (!complete) throw new Error("Missing directory reader");
    refresh
      .mockImplementationOnce(() => {
        useAuthStore.setState({
          contextMetadata: {
            ...metadata,
            directory: undefined,
            directoryIncomplete: partial ? true : undefined,
          },
        });
        return Promise.resolve({ kind: "valid" });
      })
      .mockImplementationOnce(async () => {
        retry.resolve();
        await resumed.promise;
        return complete();
      });
    const form = await openForm();
    await form.changeName("Projects");
    form.submit.click();
    await retry.promise;
    const row = screen.getByRole("group", { name: "Projects" });
    expect(within(row).getByRole("button").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(useEnvironmentsPageStore.getState()).toMatchObject({
      selectedEnv: {
        kind: "personal",
        environmentId: "env_00000000000000000000000003",
      },
      mobileDetailOpen: true,
    });
    expect(screen.queryByText(CLOUD_UNAVAILABLE_MESSAGE)).toBeNull();
    resumed.resolve();
    await screen.findByText("Your default");
    expect(screen.getAllByRole("group", { name: "Projects" })).toHaveLength(1);
    expect(screen.queryByText(CLOUD_UNAVAILABLE_MESSAGE)).toBeNull();
    expect(
      auth.revalidateCurrentContextAfterInvalidation,
    ).toHaveBeenCalledTimes(2);
    expect(
      service.requests.filter((req) => req.url.endsWith("/environments")),
    ).toHaveLength(1);
  },
);

function PickerNames() {
  const picker = use(SettingsPickerContext);
  return (
    <output>
      {picker?.groups
        .flatMap((group) => group.choices.map((row) => row.name))
        .join(", ")}
    </output>
  );
}

it("updates open Manage and picker choices after another client creates an environment", async () => {
  vi.useFakeTimers();
  const metadata = {
    userId: personal.userId,
    username: "Meera",
    directory: page,
    scopedMethods: new Map([["scoped.directory.list", { major: 1, minor: 0 }]]),
  };
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: metadata,
    shareableTeams: [{ teamId: "team", slug: "Acme", avatarUrl: null }],
  });
  useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
  const sibling = {
    ...original,
    isDefault: false,
    name: "Side project",
    environmentId: "env_00000000000000000000000003",
  };
  const next = directoryPageSchema.parse({
    ...page,
    authorized: [...page.authorized, sibling],
    owners: page.owners.map((row) =>
      row.owner.kind === "personal" ? { ...row, total: 2 } : row,
    ),
  });
  auth.fetchAuthenticatedUser
    .mockResolvedValueOnce(null)
    .mockImplementationOnce(() => {
      useAuthStore.setState({
        contextMetadata: { ...metadata, directory: next },
      });
      return Promise.resolve(null);
    })
    .mockResolvedValue(null);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  try {
    const view = render(
      <QueryClientProvider client={client}>
        <SettingsDirectoryRefresh />
        <TooltipProvider>
          <NamedSettingsProvider>
            <PickerNames />
            <LiveEnvironmentDirectory
              controls={{
                query: "",
                preview: vi.fn(),
                localRow: null,
                remainingLocal: () => null,
              }}
              computer={null}
            />
          </NamedSettingsProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("group", { name: sibling.name })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(screen.getByRole("group", { name: sibling.name })).not.toBeNull();
    expect(screen.getByRole("status").textContent).toContain(sibling.name);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(auth.fetchAuthenticatedUser).toHaveBeenCalledTimes(3);
    act(() => setDesktopWindowOnScreen(false));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(auth.fetchAuthenticatedUser).toHaveBeenCalledTimes(3);
    act(() => setDesktopWindowOnScreen(true));
    expect(auth.fetchAuthenticatedUser).toHaveBeenCalledTimes(4);
    view.unmount();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(auth.fetchAuthenticatedUser).toHaveBeenCalledTimes(4);
  } finally {
    setDesktopWindowOnScreen(true);
    vi.useRealTimers();
    client.clear();
  }
});

const staging = {
  ...destination,
  environmentId: "env_00000000000000000000000004",
  name: "Staging",
  orderKey: "b",
  isDefault: false,
  capabilities: [
    "read",
    "rename",
    "readHistory",
    "delete",
    "moveComputerOut",
    "moveTaskOut",
    "changeSettings",
  ],
};
const managed = directoryPageSchema.parse({
  ...page,
  owners: [page.owners[0], { ...page.owners[1], total: 2 }],
  authorized: [
    { ...original, capabilities: [...original.capabilities, "moveTaskIn"] },
    {
      ...destination,
      capabilities: [
        ...destination.capabilities,
        "readHistory",
        "delete",
        "moveTaskIn",
      ],
    },
    staging,
  ],
});
const target = version(managed.authorized[2]);
const ready = {
  target,
  revision: "9",
  state: "ready",
  isDefault: false,
  blockers: [],
  survivingShares: [],
};

function manage(respond: FakeEnvironmentCloudResponder) {
  const metadata = {
    userId: personal.userId,
    username: "Meera",
    directory: managed,
    scopedMethods: new Map([
      ["scoped.directory.list", { major: 1, minor: 0 }],
      ["scoped.directory.history", { major: 1, minor: 0 }],
      ["scoped.environment.rename", { major: 1, minor: 0 }],
      ["scoped.environment.previewDelete", { major: 1, minor: 0 }],
      ["scoped.environment.delete", { major: 1, minor: 0 }],
      ["scoped.operation.status", { major: 1, minor: 0 }],
    ]),
  };
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: metadata,
    shareableTeams: [{ teamId: "team", slug: "Acme", avatarUrl: null }],
  });
  useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
  const service = fakeEnvironmentCloud(respond);
  auth.environmentCloud.mockReturnValue(service.cloud);
  auth.revalidateCurrentContextAfterInvalidation.mockResolvedValue({
    kind: "valid",
  });
  const client = renderDirectory();
  const row = within(screen.getByRole("group", { name: staging.name }));
  return { service, metadata, row, client };
}

function applied(operationId: string) {
  return {
    status: 200,
    body: {
      kind: "applied",
      operationId,
      receiptId: operationId,
      effectIds: [staging.environmentId],
    },
  };
}

it("renames the clicked team row once and checks its receipt after a lost reply", async () => {
  const { service, row, metadata } = manage(({ url, body }) => {
    if (url.endsWith("/rename")) return { status: 503, body: null };
    const { operationId } = statusRequestSchema.parse(body);
    return applied(operationId);
  });
  auth.revalidateCurrentContextAfterInvalidation.mockImplementation(() => {
    useAuthStore.setState({
      contextMetadata: {
        ...metadata,
        directory: directoryPageSchema.parse({
          ...managed,
          authorized: managed.authorized.map((entry) =>
            entry.environmentId === staging.environmentId
              ? { ...entry, name: "Pre-release" }
              : entry,
          ),
        }),
      },
    });
    return Promise.resolve({ kind: "valid" });
  });
  fireEvent.click(row.getByRole("button", { name: "Rename" }));
  const input = row.getByRole("textbox", { name: "New name" });
  fireEvent.change(input, { target: { value: "  Pre-release  " } });
  const save = row.getByRole("button", { name: "Save" });
  act(() => {
    save.click();
    save.click();
  });
  await screen.findByRole("group", { name: "Pre-release" });
  expect(service.requests.map((r) => [r.method, r.url])).toEqual([
    [
      "POST",
      service.cloud.authnBaseUrl +
        "/api/v3/environments/" +
        staging.environmentId +
        "/rename",
    ],
    [
      "POST",
      service.cloud.authnBaseUrl + "/api/v3/environments/operations/status",
    ],
  ]);
  const change = environmentRenameSchema.parse(service.requests[0].body);
  expect(change).toMatchObject({
    target,
    name: "Pre-release",
    actor: { seatId: "seat", personId: personal.userId, actingAs: null },
  });
  expect(statusRequestSchema.parse(service.requests[1].body)).toEqual({
    actor: change.actor,
    operationId: change.operationId,
    fingerprint: change.fingerprint,
  });
});

it("filters History by authorized home and drops its entries on lost rights", async () => {
  const { service, row, metadata } = manage(({ url }) => {
    const first = url.endsWith(staging.environmentId + "/activity");
    const environmentId = first
      ? staging.environmentId
      : destination.environmentId;
    return {
      status: 200,
      body: [
        {
          eventId: "event",
          operationId: "change",
          actorRef: "actor",
          atMs: Date.UTC(2027, 0, 1, 14, 35),
          action: first ? "environment.rename" : "setSpendLimit",
          ...(!first && {
            title: "Monthly spending limit changed",
            detail: "50 credits → 20 credits",
          }),
          visibleChanges: [{ environmentId, before: "3", after: "4" }],
        },
        {
          eventId: "older",
          operationId: "earlier-change",
          actorRef: null,
          atMs: Date.UTC(2027, 0, 1, 13, 10),
          action: "setSpendLimit",
          visibleChanges: [{ environmentId, before: "2", after: "3" }],
        },
      ],
    };
  });
  fireEvent.click(row.getByRole("button", { name: "History" }));
  await screen.findByText("Environment renamed");
  fireEvent.click(screen.getByRole("button", { name: "Environment" }));
  expect(screen.queryByRole("option", { name: original.name })).toBeNull();
  fireEvent.click(
    await screen.findByRole("option", { name: destination.name }),
  );
  await screen.findByText("Monthly spending limit changed");
  expect(screen.getByText("Environment changed")).toBeTruthy();
  expect(screen.getByText("1 Jan · 13:10 UTC")).toBeTruthy();
  expect(
    screen.getByText("1 Jan · 14:35 UTC · 50 credits → 20 credits"),
  ).not.toBeNull();
  expect(screen.queryByText("Environment renamed")).toBeNull();
  act(() =>
    useAuthStore.setState({
      contextMetadata: {
        ...metadata,
        directory: directoryPageSchema.parse({
          ...managed,
          authorized: [original, destination, staging],
        }),
      },
    }),
  );
  expect(screen.queryByText("Monthly spending limit changed")).toBeNull();
  expect(service.requests.map((r) => r.url)).toEqual(
    [staging, destination].map(
      (home) =>
        service.cloud.authnBaseUrl +
        "/api/v3/environments/" +
        home.environmentId +
        "/activity",
    ),
  );
});

async function options(name: string) {
  fireEvent.keyDown(screen.getByRole("button", { name: name + " options" }), {
    key: "ArrowDown",
  });
  return within(await screen.findByRole("menu"));
}
async function openChecklist() {
  const menu = await options(staging.name);
  fireEvent.click(menu.getByRole("menuitem", { name: "Delete" }));
}

it("protects the original Default by identity even with delete granted", async () => {
  const { service } = manage(() => ({ status: 503, body: null }));
  const menu = await options(destination.name);
  expect(menu.getByText("Acme must keep Engineering.")).not.toBeNull();
  expect(menu.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  expect(service.requests).toHaveLength(0);
});

it("requires a fresh matching checklist and sends its revision exactly once", async () => {
  let stale = true;
  const { service } = manage(({ url, body }) => {
    if (url.endsWith("/checklist"))
      return {
        status: 200,
        body: stale
          ? { ...ready, target: { ...target, accessRevision: "6" } }
          : ready,
      };
    return applied(environmentDeleteSchema.parse(body).operationId);
  });
  await openChecklist();
  const failed = await screen.findByRole("alert");
  expect(screen.queryByRole("dialog")).toBeNull();
  stale = false;
  fireEvent.click(within(failed).getByRole("button", { name: "Try again" }));
  const modal = await screen.findByRole("dialog", {
    name: "Delete Acme / Staging?",
  });
  const button = within(modal).getByRole("button", { name: "Delete" });
  const dismissed = waitForElementToBeRemoved(modal);
  act(() => {
    button.click();
    button.click();
  });
  await dismissed;
  const base =
    service.cloud.authnBaseUrl +
    "/api/v3/environments/" +
    staging.environmentId;
  expect(service.requests.slice(0, 2)).toMatchObject([
    { method: "GET", url: base + "/checklist" },
    { method: "GET", url: base + "/checklist" },
  ]);
  const writes = service.requests.filter((r) => r.method === "POST");
  expect(writes).toMatchObject([{ url: base + "/delete" }]);
  expect(environmentDeleteSchema.parse(writes[0].body)).toMatchObject({
    target,
    checklistRevision: "9",
  });
});

it("keeps an occupied environment and opens Move only for the computer the server permits", async () => {
  const prior = useOnePlanMoveStore.getState();
  try {
    const { service } = manage(() => ({
      status: 200,
      body: {
        ...ready,
        state: "occupied",
        blockers: [
          {
            kind: "computer",
            dependencyId: "computers",
            count: 2,
            actions: [],
          },
          {
            kind: "computer",
            dependencyId: ACCESS_HOST_ID,
            count: 1,
            actions: ["moveComputer"],
          },
        ],
      },
    }));
    await openChecklist();
    const modal = within(await screen.findByRole("dialog"));
    expect(
      modal.getByRole("button", { name: "Delete" }).hasAttribute("disabled"),
    ).toBe(true);
    const [denied, allowed] = modal.getAllByRole("button", {
      name: "Move computer",
    });
    expect(denied.hasAttribute("disabled")).toBe(true);
    fireEvent.click(allowed);
    expect(useOnePlanMoveStore.getState().request).toMatchObject({
      hostId: ACCESS_HOST_ID,
      sourceEnvironmentId: staging.environmentId,
      from: "team",
      to: null,
    });
    expect(service.requests.map((r) => r.method)).toEqual(["GET"]);
  } finally {
    useOnePlanMoveStore.setState(prior, true);
  }
});

it("recovers an uncertain deletion by receipt even when the checklist is closing", async () => {
  let closing = false;
  let available = false;
  const { service, metadata, client } = manage(({ url, body }) => {
    if (url.endsWith("/checklist"))
      return {
        status: 200,
        body: closing ? { ...ready, state: "closing" } : ready,
      };
    if (url.endsWith("/delete")) closing = true;
    if (!available) return { status: 503, body: null };
    return applied(statusRequestSchema.parse(body).operationId);
  });
  auth.revalidateCurrentContextAfterInvalidation.mockImplementation(() => {
    useAuthStore.setState({
      contextMetadata: { ...metadata, directory: page },
    });
    return Promise.resolve({ kind: "valid" });
  });
  await openChecklist();
  const modal = await screen.findByRole("dialog");
  fireEvent.click(within(modal).getByRole("button", { name: "Delete" }));
  await screen.findByRole("button", { name: "Try again" });
  await act(() => client.invalidateQueries());
  expect(
    service.requests.filter((r) => r.url.endsWith("/checklist")),
  ).toHaveLength(2);
  const retry = screen.getByRole("button", { name: "Try again" });
  const removed = waitForElementToBeRemoved(
    screen.getByRole("group", { name: staging.name }),
  );
  available = true;
  fireEvent.click(retry);
  await removed;
  const writes = service.requests.filter((r) => r.method === "POST");
  const { operationId, fingerprint, actor } = environmentDeleteSchema.parse(
    writes[0].body,
  );
  const status = {
    url: service.cloud.authnBaseUrl + "/api/v3/environments/operations/status",
    body: { operationId, fingerprint, actor },
  };
  expect(writes).toMatchObject([
    {
      url:
        service.cloud.authnBaseUrl +
        "/api/v3/environments/" +
        staging.environmentId +
        "/delete",
    },
    status,
    status,
  ]);
});

it("hands Move a whole task with both homes and excludes direct moves from team to Personal", async () => {
  const previous = useTaskMoveDialogStore.getState();
  try {
    const { service } = manage(() => ({
      status: 200,
      body: {
        ...ready,
        state: "occupied",
        blockers: [
          {
            kind: "task",
            dependencyId: "task",
            count: 1,
            actions: ["moveTask"],
          },
          {
            kind: "sandbox",
            dependencyId: "sandbox",
            count: 1,
            actions: ["deleteSandbox"],
          },
        ],
      },
    }));
    await openChecklist();
    const modal = within(await screen.findByRole("dialog"));
    expect(
      modal
        .getByRole("button", { name: "Delete sandbox" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.keyDown(modal.getByRole("button", { name: "Move tasks" }), {
      key: "ArrowDown",
    });
    const menu = within(await screen.findByRole("menu"));
    expect(menu.queryByRole("menuitem", { name: /Personal/ })).toBeNull();
    fireEvent.click(menu.getByRole("menuitem", { name: "Acme / Engineering" }));
    expect(useTaskMoveDialogStore.getState().target).toMatchObject({
      taskId: "task",
      sourceEnvironmentId: staging.environmentId,
      environmentId: destination.environmentId,
    });
    expect(service.requests.map((r) => r.method)).toEqual(["GET"]);
  } finally {
    useTaskMoveDialogStore.setState(previous, true);
  }
});
