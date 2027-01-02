import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import { SettingsDirectoryRefresh } from "../settings-directory-refresh";
import {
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
} from "@/components/settings/host-scope/__tests__/host-access-test-support";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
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
  return { metadata, service, lost };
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
