import "fake-indexeddb/auto";
import * as receiptModule from "@/lib/sandboxes/personal-create-review";
import { IDBFactory } from "fake-indexeddb";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import type {
  SandboxCreateAccepted,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { ReactNode } from "react";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useDraftSandboxStart } from "@/components/composer/use-draft-sandbox-start";
import { SandboxDetailsDrawerHost } from "@/components/hosts/sandbox-details-drawer";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  createLandingAttachmentFixture,
  type LandingAttachmentFixture,
} from "@/components/home/__tests__/landing-attachment-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { stagedSandboxCreateRequest } from "@traycer-clients/shared/sandboxes/staged-sandbox-request";
import {
  closeSandboxDetails,
  openSandboxDetails,
} from "@/stores/sandboxes/sandbox-details-store";

const runtime = vi.hoisted(() => ({
  binding: null as HostRuntimeBinding<HostRpcRegistry> | null,
}));
const directory = vi.hoisted(() => ({ status: "ready", refetch: vi.fn() }));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: (mode: boolean | "personal") => ({
    data:
      mode === "personal" && directory.status === "ready"
        ? {
            environments: [
              {
                ownerKind: "user",
                ownerId: OWNER,
                environmentId: "personal-env",
              },
            ],
          }
        : undefined,
    isError: directory.status === "error",
    isPending:
      directory.status === "pending" || directory.status === "retrying",
    isFetching:
      directory.status === "pending" || directory.status === "retrying",
    isFetched: directory.status !== "pending",
    refetch: directory.refetch,
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", async () => {
  const { CATALOGUE } =
    await import("@/components/hosts/__tests__/sandbox-shape-sheet.test-fixtures");
  return { useSandboxCatalogue: () => ({ data: CATALOGUE, isError: false }) };
});
const details = vi.hoisted(() => ({ rows: [] as SandboxSummary[] }));

vi.mock("@/providers/windows-bridge-context", () => ({
  useWindowsBridge: () => ({}),
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostBinding: () => runtime.binding,
    getHostBindingSnapshot: () => runtime.binding,
  };
});
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({
    data: { sandboxes: details.rows },
    isError: false,
    isFetching: false,
    refetch: vi.fn(() => Promise.resolve()),
  }),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-configurations")
    >()),
    useSandboxConfigurations: () => ({
      configurations: [{ kind: "personal" as const }],
      teamEnvironmentIds: new Set<string>(),
      complete: true,
      personalEnvironmentId: "personal-env",
    }),
    useSandboxWakeString: () => null,
  }),
);
vi.mock("@/hooks/sandboxes/use-sandbox-costs-query", () => ({
  useSandboxCosts: () => ({ data: undefined }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-cost-query", () => ({
  useSandboxCost: () => ({ data: undefined }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-operation", () => ({
  useSandboxOperation: () => null,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-settings-status", () => ({
  useSandboxSettingsStatus: () => ({ data: undefined }),
}));

const SURFACE = "review-integration";
const OWNER = "user-a";
const PREPARATION = {
  run: vi.fn<(fresh: boolean) => void>(),
  costLine: "$0.12 an hour while awake",
};

function Picker(): ReactNode {
  const input = {
    landing: true,
    surfaceKey: SURFACE,
    ownerId: OWNER,
    eligible: true,
    hasDraft: false,
    preparation: PREPARATION,
  };
  const picker = useDraftSandboxStart(input);
  return <section>{picker.picker}</section>;
}

function renderPicker(client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <Picker />
    </QueryClientProvider>,
  );
}

function detailsView(client: QueryClient) {
  if (attachment === null) throw new Error("Missing runner");
  return (
    <QueryClientProvider client={client}>
      <RunnerHostProvider runnerHost={attachment.runnerHost}>
        <SandboxDetailsDrawerHost />
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

function renderDetails(client: QueryClient) {
  return render(detailsView(client));
}

let attachment: LandingAttachmentFixture | null = null;
let queryClient: QueryClient;

beforeEach(async () => {
  directory.status = "ready";
  directory.refetch.mockReset();
  vi.stubGlobal("indexedDB", new IDBFactory());
  useStagedSandboxStore.setState({ bySurface: {} });
  useStagedSandboxStore.getState().stage(SURFACE, STAGED_NEW_TARGET);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: OWNER, username: OWNER },
    profile: { userId: OWNER, userName: OWNER, email: "user-a@example.test" },
  });
  details.rows = [];
  PREPARATION.run.mockReset();
  attachment = await createLandingAttachmentFixture({
    userId: OWNER,
    token: "integration-token",
    hostId: "host-local",
    teamEnvironments: [],
  });
  runtime.binding = attachment.binding;
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  closeSandboxDetails();
  queryClient.clear();
  attachment?.dispose();
  attachment = null;
  runtime.binding = null;
  details.rows = [];
  useStagedSandboxStore.setState({ bySurface: {} });
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
});

function expectPending(name: string) {
  const button = screen.getByRole("button", { name });
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(button.querySelector('[aria-hidden="true"]')).not.toBeNull();
}

describe("Personal create review from the draft sandbox picker", () => {
  it("accepts an ordinary row without setupBuild and verifies it after Details remounts", async () => {
    const user = userEvent.setup();
    const response = Promise.withResolvers<{
      readonly kind: "ok";
      readonly accepted: SandboxCreateAccepted;
    }>();
    const created = sandboxSummaryFixture({
      displayName: STAGED_NEW_TARGET.name,
      idleMinutes: STAGED_NEW_TARGET.shape.idleMinutes,
      id: "sandbox-reviewed",
      hostId: "host-created",
      environmentId: "personal-env",
      state: "creating",
    });
    if (attachment === null) throw new Error("Auth fixture was not installed");
    const createSandbox = vi
      .spyOn(attachment.auth, "createSandbox")
      .mockReturnValue(response.promise);

    const opened = renderPicker(queryClient);

    await user.click(
      screen.getByRole("button", { name: "Review a separate sandbox" }),
    );
    await screen.findByText(/Request reference [0-9a-f-]{36}/);
    const reviewLine = screen.getByText(
      /Request reference [0-9a-f-]{36}/,
    ).textContent;
    const reference = reviewLine.match(/[0-9a-f-]{36}/)?.[0];
    if (reference === undefined)
      throw new Error("Review did not show its reference");
    expect(createSandbox).not.toHaveBeenCalled();

    const createButton = screen.getByRole("button", {
      name: "Create separately",
    });
    fireEvent.click(createButton);
    fireEvent.click(createButton);
    await waitFor(() => expect(createSandbox).toHaveBeenCalledTimes(1));
    const request = createSandbox.mock.calls[0]?.[0];
    expect(request).toBeDefined();
    expect(Object.isFrozen(request)).toBe(true);
    expect(request).toEqual(
      stagedSandboxCreateRequest(
        STAGED_NEW_TARGET.shape,
        STAGED_NEW_TARGET.name,
        null,
        null,
        reference,
      ),
    );
    response.resolve({
      kind: "ok",
      accepted: {
        sandboxId: created.id,
        hostId: created.hostId,
        sandbox: created,
      },
    });
    await screen.findByText("Accepted. Open it from Sandboxes.");

    opened.unmount();
    details.rows = [created];
    act(() => openSandboxDetails(created.id));
    directory.status = "pending";
    const cold = renderDetails(queryClient);
    await screen.findByText("Checking Personal environment…");
    cold.unmount();
    directory.status = "error";
    const failed = renderDetails(queryClient);
    await user.click(
      await screen.findByRole("button", { name: "Retry Personal environment" }),
    );
    expect(directory.refetch).toHaveBeenCalledTimes(1);
    directory.status = "retrying";
    failed.rerender(detailsView(queryClient));
    expectPending("Retry Personal environment");
    failed.unmount();
    directory.status = "ready";
    const firstMount = renderDetails(queryClient);
    firstMount.unmount();
    closeSandboxDetails();
    act(() => openSandboxDetails(created.id));
    renderDetails(queryClient);
    await user.click(screen.getByText("Check a request reference"));
    await user.type(
      screen.getByRole("textbox", { name: "Request reference" }),
      reference,
    );
    await user.click(screen.getByRole("button", { name: "Check" }));
    await screen.findByText("Matches this sandbox on this computer.");
  });
  it("ignores a late reference check after editing back to the same value", async () => {
    const user = userEvent.setup();
    const earlier = Promise.withResolvers<boolean>();
    const lookup = vi
      .spyOn(receiptModule, "matchesReviewedCreate")
      .mockReturnValueOnce(earlier.promise)
      .mockResolvedValueOnce(true);
    const row = sandboxSummaryFixture({ environmentId: "personal-env" });
    details.rows = [row];
    act(() => openSandboxDetails(row.id));
    renderDetails(queryClient);
    await user.click(screen.getByText("Check a request reference"));
    const field = screen.getByRole("textbox", { name: "Request reference" });
    const button = () => screen.getByRole("button", { name: "Check" });
    await user.type(field, "first");
    await user.click(button());
    expectPending("Check");
    await user.clear(field);
    await user.type(field, "first");
    await user.click(button());
    await screen.findByText("Matches this sandbox on this computer.");
    await act(async () => {
      earlier.resolve(false);
      await earlier.promise;
    });
    expect(
      screen.getByText("Matches this sandbox on this computer."),
    ).toBeTruthy();
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("never replays a create after an uncertain answer and picker remount", async () => {
    const user = userEvent.setup();
    if (attachment === null) throw new Error("Auth fixture was not installed");
    const createSandbox = vi
      .spyOn(attachment.auth, "createSandbox")
      .mockRejectedValueOnce(new Error("reply lost after request dispatch"));

    const picker = renderPicker(queryClient);
    await user.click(
      screen.getByRole("button", { name: "Review a separate sandbox" }),
    );
    const referenceLine = await screen.findByText(/Request reference/);
    const reference = referenceLine.textContent.replace(
      "Request reference ",
      "",
    );
    if (reference === "") {
      throw new Error("Review did not show its reference");
    }
    await user.click(screen.getByRole("button", { name: "Create separately" }));
    expect(
      await screen.findByText("Check Sandboxes before starting another."),
    ).toBeTruthy();
    expect(createSandbox).toHaveBeenCalledTimes(1);

    picker.unmount();
    queryClient.clear();
    const reentryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    renderPicker(reentryClient);
    expect(
      await screen.findByRole("button", { name: "Review a separate sandbox" }),
    ).toBeTruthy();
    expect(createSandbox).toHaveBeenCalledTimes(1);
    await user.click(
      screen.getByRole("button", { name: "Review a separate sandbox" }),
    );
    const deliberate = await screen.findByRole("button", {
      name: "Review a new purchase",
    });
    expect(
      screen.queryByRole("button", { name: "Create separately" }),
    ).toBeNull();
    expect(createSandbox).toHaveBeenCalledTimes(1);
    fireEvent.click(deliberate);
    expectPending("Review a new purchase");
    await screen.findByRole("button", { name: "Create separately" });
    expect(screen.queryByText(referenceLine.textContent)).toBeNull();
    expect(createSandbox).toHaveBeenCalledTimes(1);
    reentryClient.clear();
  });
  it.each([
    { replace: "stage", pending: true },
    { replace: "binding", pending: true },
    { replace: "stage", pending: false },
    { replace: "binding", pending: false },
  ])(
    "retires an identical-looking $replace replacement (pending: $pending)",
    async ({ replace, pending }) => {
      if (!attachment || !runtime.binding) throw new Error("Missing runner");
      const user = userEvent.setup();
      const create = vi
        .spyOn(attachment.auth, "createSandbox")
        .mockRejectedValue(new Error("unknown outcome"));
      const gate = Promise.withResolvers<void>();
      const ready = Promise.withResolvers<string>();
      const prepare = receiptModule.preparePersonalCreate;
      const first = vi
        .spyOn(receiptModule, "preparePersonalCreate")
        .mockImplementationOnce(async (...args) => {
          const snapshot = await prepare(...args);
          if (typeof snapshot === "number")
            throw new Error("Expected fresh review");
          ready.resolve(snapshot.reference);
          await gate.promise;
          return snapshot;
        });
      const view = renderPicker(queryClient);
      const review = () =>
        screen.getByRole("button", { name: "Review a separate sandbox" });
      const submit = { name: "Create separately" };
      await user.click(review());
      const retired = await ready.promise;
      if (!pending) {
        gate.resolve();
        await screen.findByText("Request reference " + retired);
      }

      if (replace === "stage") {
        act(() =>
          useStagedSandboxStore.getState().stage(SURFACE, STAGED_NEW_TARGET),
        );
      } else {
        runtime.binding = { ...runtime.binding };
        view.rerender(
          <QueryClientProvider client={queryClient}>
            <Picker />
          </QueryClientProvider>,
        );
      }
      expect(screen.queryByRole("button", submit)).toBeNull();
      expect(screen.queryByText(/Request reference/)).toBeNull();
      expect(review().hasAttribute("disabled")).toBe(false);
      expect(create).not.toHaveBeenCalled();
      fireEvent.click(review());
      expectPending("Review a separate sandbox");
      const line = await screen.findByText(/Request reference/);
      const fresh = line.textContent.replace("Request reference ", "");
      expect(fresh).not.toBe(retired);
      const response = first.mock.results[0];
      if (response.type !== "return") throw new Error("No preparation");
      await act(async () => {
        gate.resolve();
        await response.value;
      });
      expect(screen.getByText("Request reference " + fresh)).toBeTruthy();
      expect(screen.getByText(PREPARATION.costLine)).toBeTruthy();
      expect(create).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", submit));
      await screen.findByText("Check Sandboxes before starting another.");
      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0]?.[0].clientRequestId).toBe(fresh);
    },
  );

  it.each([
    { displayName: "different" },
    { idleMinutes: STAGED_NEW_TARGET.shape.idleMinutes + 1 },
    { environmentId: "another-environment" },
    { diskMb: 40960 },
    { setupBuild: true },
  ])(
    "does not record an acceptance with changed settings %o",
    async (change) => {
      if (!attachment) throw new Error("Missing runner");
      const user = userEvent.setup();
      const row = sandboxSummaryFixture({
        displayName: STAGED_NEW_TARGET.name,
        idleMinutes: STAGED_NEW_TARGET.shape.idleMinutes,
        environmentId: "personal-env",
        state: "creating",
        setupBuild: false,
        ...change,
      });
      const create = vi
        .spyOn(attachment.auth, "createSandbox")
        .mockResolvedValue({
          kind: "ok",
          accepted: { sandboxId: row.id, hostId: row.hostId, sandbox: row },
        });
      renderPicker(queryClient);
      await user.click(
        screen.getByRole("button", { name: "Review a separate sandbox" }),
      );
      const line = await screen.findByText(/Request reference/);
      const reference = line.textContent.replace("Request reference ", "");
      await user.click(
        screen.getByRole("button", { name: "Create separately" }),
      );
      await screen.findByText("Check Sandboxes before starting another.");
      expect(create).toHaveBeenCalledTimes(1);
      expect(
        await receiptModule.matchesReviewedCreate(OWNER, reference, row),
      ).toBe(false);
    },
  );

  it.each([
    { switched: false, expected: "Matches this sandbox on this computer." },
    { switched: true, expected: "Couldn’t confirm a match on this computer." },
  ])(
    "checks a pending reply in Details after picker dismissal (account changed: $switched)",
    async ({ switched, expected }) => {
      if (!attachment) throw new Error("Missing runner");
      const user = userEvent.setup();
      const answer = Promise.withResolvers<{
        readonly kind: "ok";
        readonly accepted: SandboxCreateAccepted;
      }>();
      const create = vi
        .spyOn(attachment.auth, "createSandbox")
        .mockReturnValue(answer.promise);
      const picker = renderPicker(queryClient);
      await user.click(
        screen.getByRole("button", { name: "Review a separate sandbox" }),
      );
      const reference = (
        await screen.findByText(/Request reference/)
      ).textContent.replace("Request reference ", "");
      await user.click(
        await screen.findByRole("button", { name: "Create separately" }),
      );
      await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
      expectPending("Create separately");
      picker.unmount();
      const reopened = renderPicker(queryClient);
      await user.click(
        screen.getByRole("button", { name: "Review a separate sandbox" }),
      );
      await screen.findByRole("button", { name: "Review a new purchase" });
      expect(
        screen.queryByRole("button", { name: "Create separately" }),
      ).toBeNull();
      expect(create).toHaveBeenCalledTimes(1);

      reopened.unmount();
      const { contextMetadata, profile } = useAuthStore.getState();
      if (switched)
        useAuthStore.setState({
          contextMetadata: { userId: "user-b", username: "user-b" },
          profile: null,
        });
      const created = sandboxSummaryFixture({
        displayName: STAGED_NEW_TARGET.name,
        idleMinutes: STAGED_NEW_TARGET.shape.idleMinutes,
        environmentId: "personal-env",
        state: "creating",
        setupBuild: false,
      });
      const cache = queryClient.getMutationCache();
      const pending = cache
        .getAll()
        .filter((m) => m.state.status === "pending");
      expect(pending).toHaveLength(1);
      const settled = new Promise<void>((resolve) => {
        const unsubscribe = cache.subscribe((event) => {
          if (
            event.type === "updated" &&
            event.mutation === pending[0] &&
            (event.action.type === "success" || event.action.type === "error")
          ) {
            unsubscribe();
            resolve();
          }
        });
      });
      await act(async () => {
        answer.resolve({
          kind: "ok",
          accepted: {
            sandboxId: created.id,
            hostId: created.hostId,
            sandbox: created,
          },
        });
        await settled;
      });
      useAuthStore.setState({ contextMetadata, profile });
      details.rows = [created];
      act(() => openSandboxDetails(created.id));
      renderDetails(queryClient);
      await user.click(screen.getByText("Check a request reference"));
      await user.type(
        screen.getByRole("textbox", { name: "Request reference" }),
        reference,
      );
      await user.click(screen.getByRole("button", { name: "Check" }));
      await screen.findByText(expected);
      expect(create).toHaveBeenCalledTimes(1);
    },
  );
});
