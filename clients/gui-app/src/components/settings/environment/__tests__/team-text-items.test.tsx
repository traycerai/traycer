import { type ReactNode, useEffect } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type {
  EnvironmentConfigurationItem,
  EnvironmentConfigurationItemWriteResponse,
} from "@traycer/protocol/host/environment/configuration-contracts";
import { ConfigurationSourceBoundary } from "@/components/settings/environment/configuration-source-boundary";
import { AuthService } from "@/lib/auth/auth-service";
import { authQueryKeys } from "@/lib/query-keys";
import { TeamTextItems } from "@/components/settings/environment/team-text-items";
import {
  useConfigurationItemWrites,
  type ConfigurationItemWrite,
  type ConfigurationItemWrites,
} from "@/components/settings/environment/configuration-item-writes";
import { useConfigurationProviderItemsQuery } from "@/hooks/environment/team/use-provider-items-query";
import { useConfigurationVariablesQuery } from "@/hooks/environment/team/use-variables-query";
import { READ_BOUND_MS } from "@/hooks/environment/team/use-bounded-read";
import {
  authSessionForUser,
  authnAnswer,
  configurationItem,
  mountTeamPage,
  personalPoolSource,
  poolSource,
  rejectNextTeamEnvironmentItemPut,
  requireTeamHostBinding,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "./team-configuration-test-support";

const authViewerMock = vi.hoisted(() => ({ fromAuthStore: false }));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamHostBinding(),
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamHostBinding(),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), message: vi.fn() },
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => {
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  return {
    ...(await importOriginal<
      typeof import("@/hooks/chats/use-cloud-chat-queries")
    >()),
    useCloudChatViewerId: () => {
      const userId = useAuthStore(
        (state) => state.contextMetadata?.userId ?? "",
      );
      return authViewerMock.fromAuthStore ? userId : "user-me";
    },
  };
});

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  authViewerMock.fromAuthStore = false;
  vi.mocked(toast.error).mockClear();
  vi.useRealTimers();
});

function TextItemsPage(): ReactNode {
  const query = useConfigurationVariablesQuery();
  const writes = useConfigurationItemWrites(query, () => undefined);
  return (
    <TeamTextItems
      items={query.data ?? []}
      kind="variable"
      os="any"
      providerId={null}
      writes={writes}
      renderDetails={() => null}
    />
  );
}

function DetailedItemsPage(): ReactNode {
  const query = useConfigurationVariablesQuery();
  const writes = useConfigurationItemWrites(query, () => undefined);
  return (
    <TeamTextItems
      items={query.data ?? []}
      kind="variable"
      os="any"
      providerId={null}
      writes={writes}
      renderDetails={(item) => <span>{`Details ${item.key}`}</span>}
    />
  );
}

function ProviderEnvPage(): ReactNode {
  const query = useConfigurationProviderItemsQuery();
  const writes = useConfigurationItemWrites(query, () => undefined);
  return (
    <TeamTextItems
      items={query.data ?? []}
      kind="env_override"
      os="any"
      providerId="claude"
      writes={writes}
      renderDetails={() => null}
    />
  );
}

const variable = (
  value: string,
  revision: number,
): EnvironmentConfigurationItem =>
  configurationItem({
    kind: "variable",
    key: "NODE_ENV",
    os: "any",
    value: { value },
    revision,
  });
const shell = configurationItem({
  kind: "shell",
  key: "shell",
  os: "any",
  value: { path: "/bin/zsh", args: [] },
});

function nodeRegion(): HTMLElement {
  return screen.getByRole("region", { name: "NODE_ENV" });
}

function nodeValue(): HTMLElement {
  return within(nodeRegion()).getByRole("textbox", {
    name: "Value for NODE_ENV",
  });
}

async function editVariable(value: string): Promise<void> {
  const field = await within(
    await screen.findByRole("region", { name: "NODE_ENV" }),
  ).findByRole("textbox", { name: "Value for NODE_ENV" });
  await userEvent.clear(field);
  await userEvent.type(field, value);
}

function commitNodeValue(): void {
  fireEvent.blur(nodeValue());
}

async function openAdd(): Promise<void> {
  await userEvent.click(
    await screen.findByRole("button", { name: "Add a variable" }),
  );
  await screen.findByRole("region", { name: "New variable" });
}

async function expectUnlocked(): Promise<void> {
  await waitFor(() => {
    expect(
      screen.getByRole("button", { name: "Add a variable" }),
    ).toHaveProperty("disabled", false);
    expect(screen.queryByRole("status")).toBeNull();
  });
}

const KEY_SHAPED = "sk-ant-fixture1234567890example";

/** The saved key-shaped value is in its "Value for" field, not dots. */
async function expectKeyShown(regionName: string): Promise<void> {
  const row = await screen.findByRole("region", { name: regionName });
  expect(
    within(row).getByLabelText("Value for ANTHROPIC_API_KEY"),
  ).toHaveProperty("value", KEY_SHAPED);
}

function mountEditor(
  items: () => { items: EnvironmentConfigurationItem[] },
  put: () => EnvironmentConfigurationItemWriteResponse,
): TeamPageHarness {
  return mountTeamPage(poolSource("editor"), {
    "environment.configuration.items": items,
    "environment.configuration.items.put": put,
  });
}

interface MountedAuthPersonalVariables {
  readonly harness: TeamPageHarness;
  readonly unmount: () => void;
}

function mountAuthPersonalVariables(
  items: EnvironmentConfigurationItem[],
  userId: string,
  token: string,
): MountedAuthPersonalVariables {
  authViewerMock.fromAuthStore = true;
  const personalEnvironment = {
    environmentId: "env-personal",
    ownerKind: "user" as const,
    ownerId: userId,
    roomId: "room-personal",
    label: "Personal",
    effectiveRole: "owner" as const,
    kind: "personal" as const,
    hostCount: 0,
    providerHandle: null,
  };
  const harness = mountTeamPage(personalPoolSource(), {
    "environment.list": () => ({ environments: [personalEnvironment] }),
    "environment.configuration.revision": () => ({ revision: "1" }),
    "environment.configuration.items": () => ({ items }),
    "environment.configuration.items.put": () => ({
      outcome: "saved",
      revision: 2,
    }),
    "environment.host.list": () => ({ hosts: [] }),
  });
  harness.auth.environmentCloud = AuthService.prototype.environmentCloud.bind(
    harness.auth,
  );
  harness.auth.applyExternalSession(authSessionForUser(userId, token));
  harness.queryClient.setQueryData(
    authQueryKeys.registeredHosts(harness.auth, userId),
    { hosts: [] },
  );
  const page = render(
    <ConfigurationSourceBoundary section={null} target={{ kind: "personal" }}>
      <TextItemsPage />
    </ConfigurationSourceBoundary>,
    { wrapper: harness.Wrapper },
  );
  return { harness, unmount: page.unmount };
}

function variablePutRequests(harness: TeamPageHarness) {
  return harness.cloudRequests.filter(
    (request) =>
      request.method === "PUT" &&
      new URL(request.url).pathname.endsWith("/items/variable"),
  );
}

describe("TeamTextItems accepted writes", () => {
  it("keeps an added variable pending despite a shell with its name, then confirms the variable revision", async () => {
    let items = [shell];
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items }),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 2,
      }),
    });
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await openAdd();
    await userEvent.type(screen.getByLabelText("New variable name"), "shell");
    await userEvent.type(
      screen.getByLabelText("New variable value"),
      "custom-shell",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Apply variable" }),
    );
    expect(
      await screen.findByText("Saved, but latest settings haven't refreshed."),
    ).toBeTruthy();
    expect(screen.queryByLabelText("New variable name")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Add a variable" }),
    ).toHaveProperty("disabled", true);
    const pending = screen.getByRole("region", { name: "shell" });
    expect(within(pending).getByText("custom-shell")).toBeTruthy();
    expect(within(pending).queryByRole("textbox")).toBeNull();
    items = [
      shell,
      configurationItem({
        kind: "variable",
        key: "shell",
        os: "any",
        value: { value: "custom-shell" },
        revision: 2,
      }),
    ];
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await expectUnlocked();
    const saved = screen.getByRole("region", { name: "shell" });
    await userEvent.click(
      within(saved).getByRole("textbox", { name: "Value for shell" }),
    );
    expect(within(saved).getByLabelText("Value for shell")).toHaveProperty(
      "value",
      "custom-shell",
    );
  });

  it("moves a refused new-variable draft when its name changes before a deliberate Apply", async () => {
    let items: EnvironmentConfigurationItem[] = [];
    let puts = 0;
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items }),
      "environment.configuration.items.put": () => {
        puts += 1;
        if (puts === 1) throw new Error("write unavailable");
        items = [
          configurationItem({
            kind: "variable",
            key: "NEW_NAME",
            os: "any",
            value: { value: "draft" },
            revision: 2,
          }),
        ];
        return { outcome: "saved", revision: 2 };
      },
    });
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await openAdd();
    await userEvent.type(
      screen.getByLabelText("New variable name"),
      "OLD_NAME",
    );
    await userEvent.type(screen.getByLabelText("New variable value"), "draft");
    await userEvent.click(
      screen.getByRole("button", { name: "Apply variable" }),
    );
    await screen.findByRole("alert");
    await userEvent.clear(screen.getByLabelText("New variable name"));
    await userEvent.type(
      screen.getByLabelText("New variable name"),
      "NEW_NAME",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Apply variable" }),
    );
    await expectUnlocked();
    expect(screen.queryByLabelText("New variable name")).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Value for NEW_NAME" }),
    ).toHaveProperty("value", "draft");
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toMatchObject([
      { key: "OLD_NAME", revision: null },
      { key: "NEW_NAME", revision: null },
    ]);
  });

  it("creates a refused Add's value under a free name from the shown row, never as a put over the taken name's revision", async () => {
    const puts: Record<string, unknown>[] = [];
    let items = [variable("saved-value", 5)];
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items }),
    });
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/items/variable",
      (request) => {
        if (typeof request.body !== "object" || request.body === null)
          throw new Error("a put carries a body");
        puts.push({ ...request.body });
        if (puts.length === 1)
          return authnAnswer(409, {
            code: "revision_conflict",
            current: {
              kind: "variable",
              key: "NODE_ENV",
              os: "any",
              value: { value: "saved-value" },
              revision: 5,
              updatedAt: 2,
              writtenBy: { source: "live", hostId: null, hostName: null },
            },
          });
        items = [
          ...items,
          configurationItem({
            kind: "variable",
            key: "NEXT_ENV",
            os: "any",
            value: { value: "typed-value" },
            revision: 1,
          }),
        ];
        return authnAnswer(200, { item: null, replayed: false, revision: 1 });
      },
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("region", { name: "NODE_ENV" });
    await openAdd();
    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: "NODE_ENV" },
    });
    fireEvent.change(screen.getByLabelText("New variable value"), {
      target: { value: "typed-value" },
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Apply variable" }),
    );
    await waitFor(() => expect(puts).toHaveLength(1));
    await expectUnlocked();
    const shown = screen.getByRole("region", { name: "NODE_ENV" });
    expect(within(shown).getByLabelText("Value for NODE_ENV")).toHaveProperty(
      "value",
      "typed-value",
    );

    const name = within(shown).getByLabelText("Name for NODE_ENV");
    fireEvent.change(name, { target: { value: "NEXT_ENV" } });
    fireEvent.blur(name);
    await waitFor(() => expect(puts).toHaveLength(2));
    await expectUnlocked();

    expect(puts).toEqual([
      {
        key: "NODE_ENV",
        os: "any",
        value: { value: "typed-value" },
        revision: null,
        upload: null,
      },
      {
        key: "NEXT_ENV",
        os: "any",
        value: { value: "typed-value" },
        revision: null,
        upload: null,
      },
    ]);
    expect(
      harness.paramsOf("environment.configuration.items.delete"),
    ).toHaveLength(0);
    expect(
      within(screen.getByRole("region", { name: "NODE_ENV" })).getByLabelText(
        "Value for NODE_ENV",
      ),
    ).toHaveProperty("value", "saved-value");
    expect(
      within(screen.getByRole("region", { name: "NEXT_ENV" })).getByLabelText(
        "Value for NEXT_ENV",
      ),
    ).toHaveProperty("value", "typed-value");
  });

  it("retains a disappearing delete until acceptance and a successful absent read, despite a shell collision", async () => {
    const text = configurationItem({
      kind: "variable",
      key: "shell",
      os: "any",
      value: { value: "custom-shell" },
    });
    let items = [shell, text];
    const deletion =
      Promise.withResolvers<EnvironmentConfigurationItemWriteResponse>();
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items }),
      "environment.configuration.items.delete": () => deletion.promise,
    });
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await userEvent.click(
      within(await screen.findByRole("region", { name: "shell" })).getByRole(
        "button",
        { name: "Remove shell" },
      ),
    );
    items = [shell];
    await act(async () => {
      await harness.queryClient.refetchQueries();
    });
    expect(
      within(screen.getByRole("region", { name: "shell" })).getByRole(
        "button",
        {
          name: "Remove shell",
        },
      ),
    ).toHaveProperty("disabled", true);
    expect(screen.getByRole("status").textContent).toBe("shell · Removing");
    await act(async () => {
      deletion.resolve({ outcome: "saved", revision: 2 });
      await deletion.promise;
    });
    await expectUnlocked();
    expect(screen.queryByRole("region", { name: "shell" })).toBeNull();
    await openAdd();
    expect(screen.getByLabelText("New variable name")).toBeTruthy();
  });

  it("adopts a superseding different row across an in-flight editor remount and quotes its revision next", async () => {
    let items = [variable("development", 1)];
    const write =
      Promise.withResolvers<EnvironmentConfigurationItemWriteResponse>();
    let puts = 0;
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items }),
      "environment.configuration.items.put": () => {
        puts += 1;
        return puts === 1 ? write.promise : { outcome: "forbidden" };
      },
    });
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await editVariable("production");
    commitNodeValue();
    items = [variable("staging", 3)];
    await act(async () => {
      await harness.queryClient.refetchQueries();
    });
    await waitFor(() => {
      const field = nodeValue();
      expect(field).toHaveProperty("value", "production");
      expect(field).toHaveProperty("disabled", true);
      expect(screen.getByRole("status").textContent).toBe("NODE_ENV · Saving");
    });
    await act(async () => {
      write.resolve({ outcome: "saved", revision: 2 });
      await write.promise;
    });
    expect(
      await screen.findByText("Saved. These settings changed again."),
    ).toBeTruthy();
    await editVariable("next-value");
    commitNodeValue();
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(2);
    });
    expect(
      harness.paramsOf("environment.configuration.items.put")[1],
    ).toMatchObject({ revision: 3, value: { value: "next-value" } });
    expect(nodeValue()).toHaveProperty("value", "next-value");
  });

  it("adopts a recreated variable newer than an accepted delete receipt", async () => {
    let items = [variable("original", 1)];
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items }),
      "environment.configuration.items.delete": () => {
        items = [variable("recreated", 3)];
        return { outcome: "saved", revision: 2 };
      },
    });
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await userEvent.click(
      within(await screen.findByRole("region", { name: "NODE_ENV" })).getByRole(
        "button",
        { name: "Remove NODE_ENV" },
      ),
    );
    expect(
      await screen.findByText("Removed. These settings changed again."),
    ).toBeTruthy();
    await userEvent.click(nodeValue());
    expect(nodeValue()).toHaveProperty("value", "recreated");
    expect(
      harness.paramsOf("environment.configuration.items.delete"),
    ).toHaveLength(1);
  });

  it("keeps a draft and its transport failure across an in-flight revision change, then saves on the new revision", async () => {
    let puts = 0;
    const firstWrite =
      Promise.withResolvers<EnvironmentConfigurationItemWriteResponse>();
    const linux = configurationItem({
      kind: "variable",
      key: "NODE_ENV",
      os: "linux",
      value: { value: "linux-value" },
      revision: 1,
    });
    let items = [variable("development", 1), linux];
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items }),
      "environment.configuration.items.put": () => {
        puts += 1;
        if (puts === 1) return firstWrite.promise;
        if (puts === 2) {
          return {
            outcome: "conflict",
            current: { revision: 2, changedBy: "Teammate", changedAt: 2 },
          };
        }
        items = [variable("production", 3), linux];
        return { outcome: "saved", revision: 3 };
      },
    });
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await editVariable("production");
    commitNodeValue();
    const submittedField = nodeValue();
    items = [variable("server-value", 2), linux];
    await act(async () => {
      await harness.queryClient.refetchQueries();
    });
    await waitFor(() => {
      const field = nodeValue();
      expect(field).not.toBe(submittedField);
      expect(field).toHaveProperty("value", "production");
      expect(field).toHaveProperty("disabled", true);
    });
    await act(async () => {
      firstWrite.reject(new Error("the cloud could not be reached"));
      await firstWrite.promise.catch(() => undefined);
    });
    const row = nodeRegion();
    expect(await within(row).findByRole("alert")).toHaveProperty(
      "textContent",
      "Connect to manage settings.",
    );
    expect(
      within(
        screen.getByRole("region", { name: "NODE_ENV · Linux" }),
      ).queryByRole("alert"),
    ).toBeNull();
    expect(within(row).getByLabelText("Value for NODE_ENV")).toHaveProperty(
      "value",
      "production",
    );
    expect(within(row).getByLabelText("Value for NODE_ENV")).toHaveProperty(
      "disabled",
      false,
    );
    expect(
      within(row).getByRole("button", { name: "Remove NODE_ENV" }),
    ).toHaveProperty("disabled", false);
    expect(screen.queryByText(/Saved[.,]/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(1);
    commitNodeValue();
    await waitFor(() => expect(puts).toBe(2));
    await waitFor(() => {
      expect(nodeValue()).toHaveProperty("disabled", false);
    });
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(2);
    expect(
      harness.paramsOf("environment.configuration.items.put")[1],
    ).toMatchObject({ revision: 1 });
    commitNodeValue();
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(3);
    });
    await expectUnlocked();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(nodeValue()).toHaveProperty("value", "production");
    expect(
      harness.paramsOf("environment.configuration.items.put")[2],
    ).toMatchObject({ revision: 2 });
  });

  it("shows a held multi-line draft in a multi-line field after a newer single-line read remounts the row, and saves an edit with its line break", async () => {
    let puts = 0;
    const firstWrite =
      Promise.withResolvers<EnvironmentConfigurationItemWriteResponse>();
    let items = [variable("x\ny", 1)];
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items }),
      "environment.configuration.items.put": () => {
        puts += 1;
        if (puts === 1) return firstWrite.promise;
        items = [variable("a\nb!", 3)];
        return { outcome: "saved", revision: 3 };
      },
    });
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    const first = await within(
      await screen.findByRole("region", { name: "NODE_ENV" }),
    ).findByRole("textbox", { name: "Value for NODE_ENV" });
    fireEvent.change(first, { target: { value: "a\nb" } });
    commitNodeValue();
    items = [variable("server-value", 2)];
    await act(async () => {
      await harness.queryClient.refetchQueries();
    });
    await act(async () => {
      firstWrite.reject(new Error("the cloud could not be reached"));
      await firstWrite.promise.catch(() => undefined);
    });

    await waitFor(() => {
      const field = nodeValue();
      expect(field).not.toBe(first);
      expect(field).toBeInstanceOf(HTMLTextAreaElement);
      expect(field).toHaveProperty("value", "a\nb");
      expect(field).toHaveProperty("disabled", false);
    });
    fireEvent.change(nodeValue(), { target: { value: "a\nb!" } });
    commitNodeValue();

    await waitFor(() => expect(puts).toBe(2));
    expect(
      harness.paramsOf("environment.configuration.items.put")[1],
    ).toMatchObject({ value: { value: "a\nb!" } });
  });

  it("the hook's unmount writer skips a failed draft restored to its submitted text", async () => {
    const harness = mountEditor(
      () => ({ items: [variable("development", 1)] }),
      () => ({ outcome: "saved", revision: 2 }),
    );
    const observeWrites = vi.fn<(writes: ConfigurationItemWrites) => void>();
    function WritesProbe(): ReactNode {
      const query = useConfigurationVariablesQuery();
      const writes = useConfigurationItemWrites(query, () => undefined);
      useEffect(() => observeWrites(writes), [writes]);
      return <p>{query.data === undefined ? "loading" : query.data.length}</p>;
    }
    render(<WritesProbe />, { wrapper: harness.Wrapper });
    expect(await screen.findByText("1")).toBeTruthy();
    const getWrites = (): ConfigurationItemWrites => {
      const writes = observeWrites.mock.lastCall?.[0];
      if (writes === undefined)
        throw new Error("The item writes hook is absent.");
      return writes;
    };
    const submitted: ConfigurationItemWrite = {
      kind: "variable",
      key: "NODE_ENV",
      os: "any",
      action: "put",
      value: { value: "submitted" },
      original: variable("development", 1),
    };
    const rejectedRequests = rejectNextTeamEnvironmentItemPut(
      harness,
      "variable",
    );
    const firstWrites = getWrites();
    await act(async () => {
      await firstWrites.write(submitted);
    });
    expect(rejectedRequests).toHaveLength(1);
    expect(rejectedRequests[0]?.method).toBe("PUT");
    expect(rejectedRequests[0]?.body).toMatchObject({
      key: "NODE_ENV",
      revision: 1,
      value: { value: "submitted" },
    });
    const failedWrites = getWrites();
    const failure = failedWrites.failure;
    if (failure === null) throw new Error("The failed draft was not retained.");
    expect(failure.write.value).toEqual(submitted.value);

    act(() => {
      failedWrites.updateDraft({
        ...submitted,
        value: { value: "submitted!" },
      });
    });
    const editedWrites = getWrites();
    act(() => {
      editedWrites.updateDraft(submitted);
    });
    const restoredWrites = getWrites();
    const typedOn =
      requireTeamEnvironmentAuthnBinding().auth.environmentCloud();
    await act(async () => {
      await restoredWrites.writeOnUnmount(submitted, typedOn);
    });

    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
  });

  it("the hook's unmount writer uses the last-typed revision after refusal (model via public calls)", async () => {
    let items = [variable("shown", 3)];
    let puts = 0;
    const firstWrite =
      Promise.withResolvers<EnvironmentConfigurationItemWriteResponse>();
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items }),
      "environment.configuration.items.put": () => {
        puts += 1;
        return puts === 1
          ? firstWrite.promise
          : {
              outcome: "conflict",
              current: { revision: 4, changedBy: "Teammate", changedAt: 2 },
            };
      },
    });
    const observeWrites = vi.fn<(writes: ConfigurationItemWrites) => void>();
    function WritesProbe(): ReactNode {
      const query = useConfigurationVariablesQuery();
      const writes = useConfigurationItemWrites(query, () => undefined);
      useEffect(() => observeWrites(writes), [writes]);
      return <p>{query.data === undefined ? "loading" : query.data.length}</p>;
    }
    render(<WritesProbe />, { wrapper: harness.Wrapper });
    expect(await screen.findByText("1")).toBeTruthy();
    const typedOn =
      requireTeamEnvironmentAuthnBinding().auth.environmentCloud();
    const getWrites = (): ConfigurationItemWrites => {
      const writes = observeWrites.mock.lastCall?.[0];
      if (writes === undefined)
        throw new Error("The item writes hook is absent.");
      return writes;
    };
    const readsBeforeWrite = harness.paramsOf(
      "environment.configuration.items",
    ).length;
    const submitted: ConfigurationItemWrite = {
      kind: "variable",
      key: "NODE_ENV",
      os: "any",
      action: "put",
      value: { value: "a" },
      original: variable("shown", 3),
    };
    let operation: Promise<void> = Promise.resolve();
    act(() => {
      operation = getWrites().write(submitted);
    });
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1);
    });

    const typed = { ...submitted, value: { value: "ab" } };
    act(() => getWrites().updateDraft(typed));
    items = [variable("teammate", 4)];
    await act(async () => {
      firstWrite.resolve({
        outcome: "conflict",
        current: { revision: 4, changedBy: "Teammate", changedAt: 2 },
      });
      await operation;
    });
    await waitFor(() => {
      expect(getWrites().pending).toBeNull();
      expect(getWrites().drafts).toHaveLength(1);
      expect(
        harness.paramsOf("environment.configuration.items").length,
      ).toBeGreaterThan(readsBeforeWrite);
    });
    await act(async () => {
      await getWrites().writeOnUnmount(typed, typedOn);
    });

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        expect.objectContaining({ revision: 3, value: { value: "a" } }),
        expect.objectContaining({ revision: 3, value: { value: "ab" } }),
      ]);
    });
  });

  it("does not resend the submitted value when a delayed read remounts after a failed retry", async () => {
    let items = [variable("development", 1)];
    let holdReads = false;
    let delayedReadStarted = false;
    let puts = 0;
    const delayedRead = Promise.withResolvers<{
      items: EnvironmentConfigurationItem[];
    }>();
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => {
        if (holdReads) {
          delayedReadStarted = true;
          return delayedRead.promise;
        }
        return { items };
      },
      "environment.configuration.items.put": () => {
        puts += 1;
        if (puts === 1) {
          items = [variable("teammate-value", 2)];
          holdReads = true;
          return {
            outcome: "conflict",
            current: { revision: 2, changedBy: "Teammate", changedAt: 2 },
          };
        }
        return { outcome: "forbidden" };
      },
    });
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await editVariable("submitted");
    commitNodeValue();

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        expect.objectContaining({ revision: 1, value: { value: "submitted" } }),
      ]);
      expect(nodeValue()).toHaveProperty("disabled", false);
    });
    await waitFor(() => expect(delayedReadStarted).toBe(true));
    const submittedField = nodeValue();
    await userEvent.type(submittedField, "!");
    const rejectedRequests = rejectNextTeamEnvironmentItemPut(
      harness,
      "variable",
    );
    commitNodeValue();
    expect(await within(nodeRegion()).findByRole("alert")).toHaveProperty(
      "textContent",
      "Connect to manage settings.",
    );
    expect(rejectedRequests).toHaveLength(1);
    expect(rejectedRequests[0]?.method).toBe("PUT");
    expect(rejectedRequests[0]?.body).toMatchObject({
      key: "NODE_ENV",
      revision: 2,
      value: { value: "submitted!" },
    });
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
      expect.objectContaining({ revision: 1, value: { value: "submitted" } }),
    ]);

    await act(async () => {
      delayedRead.resolve({ items });
      await delayedRead.promise;
    });
    await waitFor(() => expect(nodeValue()).not.toBe(submittedField));
    expect(nodeValue()).toHaveProperty("value", "submitted!");
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(1);
  });

  it("does not write a submitted draft again when the conflict read remounts its row", async () => {
    let items = [variable("development", 1)];
    let holdRead = false;
    let readStarted = false;
    const delayedRead = Promise.withResolvers<{
      items: EnvironmentConfigurationItem[];
    }>();
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => {
        if (holdRead) {
          readStarted = true;
          return delayedRead.promise;
        }
        return { items };
      },
      "environment.configuration.items.put": () => {
        items = [variable("teammate-value", 2)];
        holdRead = true;
        return {
          outcome: "conflict",
          current: { revision: 2, changedBy: "Teammate", changedAt: 2 },
        };
      },
    });
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await editVariable("submitted");
    commitNodeValue();
    const submittedField = nodeValue();

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        expect.objectContaining({ revision: 1, value: { value: "submitted" } }),
      ]);
      expect(readStarted).toBe(true);
    });
    await act(async () => {
      delayedRead.resolve({ items });
      await delayedRead.promise;
    });

    await waitFor(() => expect(nodeValue()).not.toBe(submittedField));
    expect(nodeValue()).toHaveProperty("value", "submitted");
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(1);
  });

  it("writes the edited value at the last-told revision when a failed draft unmounts", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({
        items: [variable("shown", 3)],
      }),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 4,
      }),
    });
    const page = render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await editVariable("first");
    rejectNextTeamEnvironmentItemPut(harness, "variable");
    commitNodeValue();

    expect(await within(nodeRegion()).findByRole("alert")).toHaveProperty(
      "textContent",
      "Connect to manage settings.",
    );
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
    await editVariable("second");
    page.unmount();

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        expect.objectContaining({ revision: 3, value: { value: "second" } }),
      ]);
    });
  });

  it("writes a post-conflict edit at the refused revision when the row unmounts", async () => {
    let items = [variable("shown", 3)];
    let puts = 0;
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items }),
      "environment.configuration.items.put": () => {
        puts += 1;
        if (puts === 1) {
          items = [variable("teammate", 4)];
          return {
            outcome: "conflict",
            current: { revision: 4, changedBy: "Teammate", changedAt: 2 },
          };
        }
        return { outcome: "saved", revision: 5 };
      },
    });
    const page = render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await editVariable("first");
    const readsBeforeConflict = harness.paramsOf(
      "environment.configuration.items",
    ).length;
    commitNodeValue();

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items").length,
      ).toBeGreaterThan(readsBeforeConflict);
    });
    await waitFor(() => {
      expect(nodeValue()).toHaveProperty("disabled", false);
    });
    await editVariable("second");
    page.unmount();

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        expect.objectContaining({ revision: 3, value: { value: "first" } }),
        expect.objectContaining({ revision: 4, value: { value: "second" } }),
      ]);
    });
  });

  it("saves a held draft at the revision named by a refused Remove", async () => {
    let items = [variable("development", 1)];
    let puts = 0;
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items }),
      "environment.configuration.items.put": () => {
        puts += 1;
        if (puts === 1) {
          items = [variable("teammate-before-remove", 2)];
          return {
            outcome: "conflict",
            current: { revision: 2, changedBy: "Teammate", changedAt: 2 },
          };
        }
        items = [variable("saved-after-remove", 4)];
        return { outcome: "saved", revision: 4 };
      },
      "environment.configuration.items.delete": () => {
        items = [variable("teammate-after-remove", 3)];
        return {
          outcome: "conflict",
          current: { revision: 3, changedBy: "Teammate", changedAt: 3 },
        };
      },
    });
    render(<TextItemsPage />, { wrapper: harness.Wrapper });

    await screen.findByRole("region", { name: "NODE_ENV" });
    const readsBeforePut = harness.paramsOf(
      "environment.configuration.items",
    ).length;
    await editVariable("draft-before-remove");
    commitNodeValue();
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1);
      expect(
        harness.paramsOf("environment.configuration.items").length,
      ).toBeGreaterThan(readsBeforePut);
    });
    const readsBeforeRemove = harness.paramsOf(
      "environment.configuration.items",
    ).length;
    await userEvent.click(
      within(nodeRegion()).getByRole("button", { name: "Remove NODE_ENV" }),
    );
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.delete"),
      ).toHaveLength(1);
      expect(
        harness.paramsOf("environment.configuration.items").length,
      ).toBeGreaterThan(readsBeforeRemove);
    });
    await editVariable("saved-after-remove");
    commitNodeValue();

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        expect.objectContaining({
          revision: 1,
          value: { value: "draft-before-remove" },
        }),
        expect.objectContaining({
          revision: 3,
          value: { value: "saved-after-remove" },
        }),
      ]);
      expect(
        harness.paramsOf("environment.configuration.items.delete"),
      ).toEqual([expect.objectContaining({ revision: 2, key: "NODE_ENV" })]);
    });
  });

  it("keeps and saves a held draft at its last-told revision when a quiet read deletes the row", async () => {
    let items = [variable("development", 1)];
    let puts = 0;
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items }),
      "environment.configuration.items.put": () => {
        puts += 1;
        if (puts === 1) {
          items = [variable("teammate-value", 2)];
          return {
            outcome: "conflict",
            current: { revision: 2, changedBy: "Teammate", changedAt: 2 },
          };
        }
        items = [variable("draft", 3)];
        return { outcome: "saved", revision: 3 };
      },
    });
    render(<TextItemsPage />, { wrapper: harness.Wrapper });

    await screen.findByRole("region", { name: "NODE_ENV" });
    const readsBeforePut = harness.paramsOf(
      "environment.configuration.items",
    ).length;
    await editVariable("draft");
    commitNodeValue();
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1);
      expect(
        harness.paramsOf("environment.configuration.items").length,
      ).toBeGreaterThan(readsBeforePut);
    });
    expect(nodeValue()).toHaveProperty("value", "draft");

    const readsBeforeQuietRead = harness.paramsOf(
      "environment.configuration.items",
    ).length;
    items = [];
    await act(async () => {
      await harness.queryClient.refetchQueries();
    });
    expect(
      harness.paramsOf("environment.configuration.items").length,
    ).toBeGreaterThan(readsBeforeQuietRead);
    expect(
      await screen.findByRole("region", { name: "NODE_ENV" }),
    ).toBeTruthy();
    expect(nodeValue()).toHaveProperty("value", "draft");
    commitNodeValue();

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        expect.objectContaining({ revision: 1, value: { value: "draft" } }),
        expect.objectContaining({ revision: 2, value: { value: "draft" } }),
      ]);
    });
  });

  it("retains acceptance after a failed read and retries only that read before unlocking", async () => {
    let failing = false;
    let items = [variable("development", 1)];
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => {
        if (failing) throw new Error("read unavailable");
        return { items };
      },
      "environment.configuration.items.put": () => {
        failing = true;
        return { outcome: "saved", revision: 2 };
      },
    });
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await editVariable("production");
    commitNodeValue();
    expect(
      await screen.findByText("Saved, but latest settings haven't refreshed."),
    ).toBeTruthy();
    expect(nodeValue()).toHaveProperty("value", "production");
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    const reads = harness.paramsOf("environment.configuration.items").length;
    failing = false;
    items = [variable("production", 2)];
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await expectUnlocked();
    expect(
      harness.paramsOf("environment.configuration.items").length,
    ).toBeGreaterThan(reads);
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(1);
    await editVariable("third-value");
    expect(nodeValue()).toHaveProperty("disabled", false);
    expect(nodeValue()).toHaveProperty("value", "third-value");
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(1);
  });

  it("bounds a hanging accepted read and recovers through Retry without another mutation", async () => {
    let items = [variable("development", 1)];
    let hanging = false;
    const stalled = Promise.withResolvers<{
      items: EnvironmentConfigurationItem[];
    }>();
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () =>
        hanging ? stalled.promise : { items },
      "environment.configuration.items.put": () => {
        hanging = true;
        return { outcome: "saved", revision: 2 };
      },
    });
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await editVariable("production");
    vi.useFakeTimers();
    act(() => {
      fireEvent.blur(nodeValue());
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText("Saved. Checking latest settings…")).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(READ_BOUND_MS);
    });
    expect(
      screen.getByText("Saved, but latest settings haven't refreshed."),
    ).toBeTruthy();
    hanging = false;
    items = [variable("production", 2)];
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    vi.useRealTimers();
    await expectUnlocked();
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(1);
    await editVariable("recovered");
    await act(async () => {
      stalled.resolve({ items: [variable("development", 1)] });
      await stalled.promise;
    });
    expect(nodeValue()).toHaveProperty("value", "recovered");
  });
});

describe("TeamTextItems editor", () => {
  it("shows a saved variable as name, value and remove, with no Set or Unset", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items: [variable("a", 1)] }),
    });
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    const saved = await screen.findByRole("region", { name: "NODE_ENV" });
    expect(within(saved).getByLabelText("Name for NODE_ENV")).toHaveProperty(
      "value",
      "NODE_ENV",
    );
    expect(within(saved).getByLabelText("Value for NODE_ENV")).toHaveProperty(
      "value",
      "a",
    );
    expect(within(saved).queryByRole("combobox")).toBeNull();
    expect(
      within(saved).getByRole("button", { name: "Remove NODE_ENV" }),
    ).toHaveProperty("disabled", false);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Add a variable" }),
    ).toHaveProperty("disabled", false);
    expect(screen.queryByLabelText("New variable name")).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: /^Edit |^More for |^Add variable$/,
      }),
    ).toBeNull();
  });

  it("puts focus on the value input when an existing variable is edited", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items: [variable("a", 1)] }),
    });
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    const field = await screen.findByRole("textbox", {
      name: "Value for NODE_ENV",
    });
    await userEvent.click(field);
    expect(document.activeElement).toBe(field);
  });

  it("reveals an add row from Add a variable and commits it only from Apply", async () => {
    let items: EnvironmentConfigurationItem[] = [];
    const harness = mountEditor(
      () => ({ items }),
      () => {
        items = [
          configurationItem({
            kind: "variable",
            key: "FOO",
            os: "any",
            value: { value: "one" },
            revision: 2,
          }),
        ];
        return { outcome: "saved", revision: 2 };
      },
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    expect(await screen.findByText("No variables.")).toBeTruthy();
    await openAdd();
    expect(screen.queryByText("No variables.")).toBeNull();
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: "FOO" },
    });
    fireEvent.change(screen.getByLabelText("New variable value"), {
      target: { value: "one" },
    });
    fireEvent.blur(screen.getByLabelText("New variable value"));
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
    await userEvent.click(
      screen.getByRole("button", { name: "Apply variable" }),
    );
    await expectUnlocked();
    expect(screen.getByLabelText("Value for FOO")).toHaveProperty(
      "value",
      "one",
    );
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toMatchObject([{ key: "FOO", revision: null, value: { value: "one" } }]);
  });

  it.each([["New variable name"], ["New variable value"]])(
    "adds a new variable on Enter in its %s box",
    async (field) => {
      let items: EnvironmentConfigurationItem[] = [];
      const harness = mountEditor(
        () => ({ items }),
        () => {
          items = [
            configurationItem({
              kind: "variable",
              key: "FOO",
              os: "any",
              value: { value: "one" },
              revision: 2,
            }),
          ];
          return { outcome: "saved", revision: 2 };
        },
      );
      render(<TextItemsPage />, { wrapper: harness.Wrapper });
      await openAdd();
      await userEvent.type(screen.getByLabelText("New variable name"), "FOO");
      await userEvent.type(screen.getByLabelText("New variable value"), "one");
      await userEvent.type(screen.getByLabelText(field), "{Enter}");
      await expectUnlocked();
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toMatchObject([
        { key: "FOO", revision: null, value: { value: "one" } },
      ]);
      expect(screen.getByLabelText("Value for FOO")).toHaveProperty(
        "value",
        "one",
      );
    },
  );

  it("does not add on Enter while Apply is disabled", async () => {
    const harness = mountEditor(
      () => ({ items: [] }),
      () => ({ outcome: "saved", revision: 2 }),
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await openAdd();
    await userEvent.type(screen.getByLabelText("New variable name"), "1BAD");
    await userEvent.type(
      screen.getByLabelText("New variable value"),
      "one{Enter}",
    );
    expect(screen.getByLabelText("New variable name")).toHaveProperty(
      "value",
      "1BAD",
    );
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
  });

  it("renames a saved variable on a name blur in one put that keeps its value", async () => {
    let items = [variable("development", 1)];
    const harness = mountEditor(
      () => ({ items }),
      () => {
        items = [
          configurationItem({
            kind: "variable",
            key: "NEXT_ENV",
            os: "any",
            value: { value: "development" },
            revision: 1,
          }),
        ];
        return { outcome: "saved", revision: 1 };
      },
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    const name = await within(
      await screen.findByRole("region", { name: "NODE_ENV" }),
    ).findByLabelText("Name for NODE_ENV");
    fireEvent.change(name, { target: { value: "NEXT_ENV" } });
    fireEvent.blur(name);

    await expectUnlocked();
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
      {
        environmentId: "env-a",
        kind: "variable",
        key: "NEXT_ENV",
        os: "any",
        revision: null,
        value: { value: "development" },
        from: { key: "NODE_ENV", os: "any", revision: 1 },
      },
    ]);
    expect(screen.getByLabelText("Name for NEXT_ENV")).toHaveProperty(
      "value",
      "NEXT_ENV",
    );
  });

  it("snaps an invalid new name back to the saved name and sends nothing", async () => {
    const harness = mountEditor(
      () => ({ items: [variable("development", 1)] }),
      () => ({ outcome: "saved", revision: 2 }),
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    const name = await within(
      await screen.findByRole("region", { name: "NODE_ENV" }),
    ).findByLabelText("Name for NODE_ENV");
    fireEvent.change(name, { target: { value: "1BAD" } });
    fireEvent.blur(name);

    await waitFor(() => expect(name).toHaveProperty("value", "NODE_ENV"));
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
  });

  it("writes nothing when a row with a new name and a new value unmounts", async () => {
    const harness = mountEditor(
      () => ({ items: [variable("development", 1)] }),
      () => ({ outcome: "saved", revision: 2 }),
    );
    const page = render(<TextItemsPage />, { wrapper: harness.Wrapper });
    const row = await screen.findByRole("region", { name: "NODE_ENV" });
    fireEvent.change(within(row).getByLabelText("Name for NODE_ENV"), {
      target: { value: "NEXT_ENV" },
    });
    fireEvent.change(within(row).getByLabelText("Value for NODE_ENV"), {
      target: { value: "next" },
    });

    page.unmount();
    await act(async () => {
      await harness.queryClient.refetchQueries();
    });

    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
  });

  it("shows the new name when a renamed row remounts while its put is in flight", async () => {
    const write =
      Promise.withResolvers<EnvironmentConfigurationItemWriteResponse>();
    let items = [variable("development", 1)];
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items }),
      "environment.configuration.items.put": () => write.promise,
    });
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    const name = await within(
      await screen.findByRole("region", { name: "NODE_ENV" }),
    ).findByLabelText("Name for NODE_ENV");
    fireEvent.change(name, { target: { value: "NEXT_ENV" } });
    fireEvent.blur(name);
    items = [variable("development", 2)];
    await act(async () => {
      await harness.queryClient.refetchQueries();
    });

    await waitFor(() => {
      const remounted = screen.getByLabelText("Name for NODE_ENV");
      expect(remounted).not.toBe(name);
      expect(remounted).toHaveProperty("value", "NEXT_ENV");
    });
    expect(screen.getAllByRole("region", { name: "NODE_ENV" })).toHaveLength(1);
    await act(async () => {
      write.resolve({ outcome: "saved", revision: 1 });
      await write.promise;
    });
  });

  it("keeps a refused rename's typed name on the row it renames when the refusal names the other row", async () => {
    const nextEnv = configurationItem({
      kind: "variable",
      key: "NEXT_ENV",
      os: "any",
      value: { value: "other" },
      revision: 2,
    });
    const harness = mountEditor(
      () => ({ items: [variable("development", 1), nextEnv] }),
      () => ({ outcome: "saved", revision: 3 }),
    );
    const puts: unknown[] = [];
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/items/variable",
      (request) => {
        puts.push(request.body);
        return authnAnswer(409, {
          code: "revision_conflict",
          current: {
            kind: "variable",
            key: "NEXT_ENV",
            os: "any",
            value: { value: "other" },
            revision: 2,
            updatedAt: 2,
            writtenBy: { source: "live", hostId: null, hostName: null },
          },
        });
      },
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    const source = await screen.findByRole("region", { name: "NODE_ENV" });
    const typed = within(source).getByLabelText("Name for NODE_ENV");
    fireEvent.change(typed, { target: { value: "NEXT_ENV" } });
    fireEvent.blur(typed);
    await waitFor(() => expect(puts).toHaveLength(1));
    await expectUnlocked();

    expect(screen.getAllByRole("region", { name: "NODE_ENV" })).toHaveLength(1);
    expect(screen.getByLabelText("Name for NODE_ENV")).toHaveProperty(
      "value",
      "NEXT_ENV",
    );
    expect(screen.getByLabelText("Value for NODE_ENV")).toHaveProperty(
      "value",
      "development",
    );
    const target = screen.getByRole("region", { name: "NEXT_ENV" });
    expect(within(target).getByLabelText("Name for NEXT_ENV")).toHaveProperty(
      "value",
      "NEXT_ENV",
    );
    const targetValue = within(target).getByLabelText("Value for NEXT_ENV");
    expect(targetValue).toHaveProperty("value", "other");
    fireEvent.blur(within(target).getByLabelText("Name for NEXT_ENV"));
    fireEvent.blur(targetValue);
    await expectUnlocked();
    expect(puts).toHaveLength(1);
  });

  it("keeps a refused rename's source row with its typed name and value when a teammate deletes the source and a read lists only the new name", async () => {
    const nextEnv = configurationItem({
      kind: "variable",
      key: "NEXT_ENV",
      os: "any",
      value: { value: "other" },
      revision: 2,
    });
    let items = [variable("development", 1), nextEnv];
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    const puts: unknown[] = [];
    const harness = mountEditor(
      () => ({ items }),
      () => ({ outcome: "saved", revision: 3 }),
    );
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/items/variable",
      (request) => {
        puts.push(request.body);
        if (puts.length === 1) return held.promise;
        return authnAnswer(409, {
          code: "revision_conflict",
          current: {
            kind: "variable",
            key: "NEXT_ENV",
            os: "any",
            value: { value: "other" },
            revision: 2,
            updatedAt: 2,
            writtenBy: { source: "live", hostId: null, hostName: null },
          },
        });
      },
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    const typed = within(
      await screen.findByRole("region", { name: "NODE_ENV" }),
    ).getByLabelText("Name for NODE_ENV");
    fireEvent.change(typed, { target: { value: "NEXT_ENV" } });
    fireEvent.blur(typed);
    await waitFor(() => expect(puts).toHaveLength(1));

    expect(screen.getByRole("status").textContent).toContain("Saving");
    expect(screen.getByRole("region", { name: "NODE_ENV" })).toBeTruthy();
    const target = screen.getByRole("region", { name: "NEXT_ENV" });
    expect(within(target).getByLabelText("Name for NEXT_ENV")).toHaveProperty(
      "value",
      "NEXT_ENV",
    );
    expect(within(target).getByLabelText("Value for NEXT_ENV")).toHaveProperty(
      "value",
      "other",
    );

    items = [nextEnv];
    await act(async () => {
      held.resolve(
        authnAnswer(409, {
          code: "revision_conflict",
          current: {
            kind: "variable",
            key: "NEXT_ENV",
            os: "any",
            value: { value: "other" },
            revision: 2,
            updatedAt: 2,
            writtenBy: { source: "live", hostId: null, hostName: null },
          },
        }),
      );
      await held.promise;
    });
    await expectUnlocked();

    expect(screen.getByLabelText("Name for NODE_ENV")).toHaveProperty(
      "value",
      "NEXT_ENV",
    );
    expect(screen.getByLabelText("Value for NODE_ENV")).toHaveProperty(
      "value",
      "development",
    );
    expect(
      within(screen.getByRole("region", { name: "NEXT_ENV" })).getByLabelText(
        "Value for NEXT_ENV",
      ),
    ).toHaveProperty("value", "other");
    fireEvent.blur(screen.getByLabelText("Name for NODE_ENV"));
    await waitFor(() => expect(puts).toHaveLength(2));
    await expectUnlocked();
    expect(puts).toMatchObject([
      { key: "NEXT_ENV", from: { key: "NODE_ENV", os: "any", revision: 1 } },
      { key: "NEXT_ENV", from: { key: "NODE_ENV", os: "any", revision: 1 } },
    ]);
  });

  it("forgets a refused rename's draft when the name and value are put back as saved, so a remount shows the saved name", async () => {
    const nextEnv = configurationItem({
      kind: "variable",
      key: "NEXT_ENV",
      os: "any",
      value: { value: "other" },
      revision: 2,
    });
    let items = [variable("development", 1), nextEnv];
    const puts: unknown[] = [];
    const harness = mountEditor(
      () => ({ items }),
      () => ({ outcome: "saved", revision: 3 }),
    );
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/items/variable",
      (request) => {
        puts.push(request.body);
        return authnAnswer(409, {
          code: "revision_conflict",
          current: {
            kind: "variable",
            key: "NEXT_ENV",
            os: "any",
            value: { value: "other" },
            revision: 2,
            updatedAt: 2,
            writtenBy: { source: "live", hostId: null, hostName: null },
          },
        });
      },
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    const typed = within(
      await screen.findByRole("region", { name: "NODE_ENV" }),
    ).getByLabelText("Name for NODE_ENV");
    fireEvent.change(typed, { target: { value: "NEXT_ENV" } });
    fireEvent.blur(typed);
    await waitFor(() => expect(puts).toHaveLength(1));
    await expectUnlocked();
    const held = screen.getByLabelText("Name for NODE_ENV");
    expect(held).toHaveProperty("value", "NEXT_ENV");

    fireEvent.change(held, { target: { value: "NODE_ENV" } });
    fireEvent.blur(held);
    expect(puts).toHaveLength(1);
    items = [variable("development", 2), nextEnv];
    await act(async () => {
      await harness.queryClient.refetchQueries();
    });

    await waitFor(() => {
      const remounted = screen.getByLabelText("Name for NODE_ENV");
      expect(remounted).not.toBe(held);
      expect(remounted).toHaveProperty("value", "NODE_ENV");
    });
    expect(screen.getByLabelText("Value for NODE_ENV")).toHaveProperty(
      "value",
      "development",
    );
    expect(puts).toHaveLength(1);
  });

  it("shows a neighbouring row's own name when it remounts while another row's remove is in flight", async () => {
    const other = configurationItem({
      kind: "variable",
      key: "OTHER_ENV",
      os: "any",
      value: { value: "other" },
      revision: 1,
    });
    let items = [variable("development", 1), other];
    const deletion =
      Promise.withResolvers<EnvironmentConfigurationItemWriteResponse>();
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items }),
      "environment.configuration.items.delete": () => deletion.promise,
    });
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await userEvent.click(
      within(await screen.findByRole("region", { name: "NODE_ENV" })).getByRole(
        "button",
        { name: "Remove NODE_ENV" },
      ),
    );
    const before = screen.getByLabelText("Name for OTHER_ENV");
    items = [
      variable("development", 1),
      configurationItem({
        kind: "variable",
        key: "OTHER_ENV",
        os: "any",
        value: { value: "other" },
        revision: 2,
      }),
    ];
    await act(async () => {
      await harness.queryClient.refetchQueries();
    });

    await waitFor(() => {
      const remounted = screen.getByLabelText("Name for OTHER_ENV");
      expect(remounted).not.toBe(before);
      expect(remounted).toHaveProperty("value", "OTHER_ENV");
    });
    items = [items[1] ?? other];
    await act(async () => {
      deletion.resolve({ outcome: "saved", revision: 2 });
      await deletion.promise;
    });
    await expectUnlocked();

    fireEvent.blur(screen.getByLabelText("Name for OTHER_ENV"));
    await expectUnlocked();
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
  });

  it("shows the save-failed message on the old row when an older service refuses a body with from", async () => {
    const harness = mountEditor(
      () => ({ items: [variable("development", 1)] }),
      () => ({ outcome: "saved", revision: 2 }),
    );
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/items/variable",
      () => authnAnswer(400, { code: "invalid_body" }),
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    const name = await within(
      await screen.findByRole("region", { name: "NODE_ENV" }),
    ).findByLabelText("Name for NODE_ENV");
    fireEvent.change(name, { target: { value: "NEXT_ENV" } });
    fireEvent.blur(name);

    const row = screen.getByRole("region", { name: "NODE_ENV" });
    expect(await within(row).findByRole("alert")).toBeTruthy();
    expect(screen.getAllByRole("region", { name: "NODE_ENV" })).toHaveLength(1);
  });

  it.each([
    ["an IME composition", { isComposing: true }],
    ["Safari's IME confirmation", { keyCode: 229 }],
  ])("does not add on an Enter that confirms %s", async (_name, init) => {
    const harness = mountEditor(
      () => ({ items: [] }),
      () => ({ outcome: "saved", revision: 2 }),
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await openAdd();
    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: "FOO" },
    });
    fireEvent.keyDown(screen.getByLabelText("New variable value"), {
      key: "Enter",
      ...init,
    });
    // An Apply marks the page busy in the same render that starts the write.
    expect(
      screen.getByRole("button", { name: "Apply variable" }),
    ).toHaveProperty("disabled", false);
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
  });

  it("spends an adding Enter so an enclosing form or key handler does not also act", async () => {
    const harness = mountEditor(
      () => ({ items: [] }),
      () => ({ outcome: "saved", revision: 2 }),
    );
    const onSubmit = vi.fn();
    const onAncestorKeyDown = vi.fn();
    render(
      <form onSubmit={onSubmit}>
        <div role="toolbar" tabIndex={-1} onKeyDown={onAncestorKeyDown}>
          <TextItemsPage />
        </div>
      </form>,
      { wrapper: harness.Wrapper },
    );
    await openAdd();
    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: "FOO" },
    });
    const delivered = fireEvent.keyDown(
      screen.getByLabelText("New variable name"),
      { key: "Enter" },
    );
    expect(delivered).toBe(false);
    expect(onAncestorKeyDown).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toMatchObject([{ key: "FOO", revision: null }]),
    );
  });

  it("discards a new variable without writing", async () => {
    const harness = mountEditor(
      () => ({ items: [] }),
      () => ({ outcome: "saved", revision: 2 }),
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await openAdd();
    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: "FOO" },
    });
    fireEvent.change(screen.getByLabelText("New variable value"), {
      target: { value: "one" },
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Discard variable" }),
    );
    expect(screen.queryByLabelText("New variable name")).toBeNull();
    expect(screen.getByText("No variables.")).toBeTruthy();
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
  });

  it("disables Apply until the name is a variable name", async () => {
    const harness = mountEditor(
      () => ({ items: [] }),
      () => ({ outcome: "saved", revision: 2 }),
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await openAdd();
    const apply = screen.getByRole("button", { name: "Apply variable" });
    expect(apply).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: "1BAD" },
    });
    expect(apply).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: "A-B" },
    });
    expect(apply).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: "GOOD" },
    });
    expect(apply).toHaveProperty("disabled", false);
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
  });

  it("writes a saved row's typed value when its revision changes before blur", async () => {
    let items = [variable("development", 1)];
    const harness = mountEditor(
      () => ({ items }),
      () => {
        items = [variable("typed-value", 3)];
        return { outcome: "saved", revision: 3 };
      },
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await editVariable("typed-value");
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
    items = [variable("server-value", 2)];
    await act(async () => {
      await harness.queryClient.refetchQueries();
    });
    await expectUnlocked();
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toMatchObject([
      { key: "NODE_ENV", revision: 1, value: { value: "typed-value" } },
    ]);
    expect(nodeValue()).toHaveProperty("value", "typed-value");
  });

  it("commits a changed saved value on blur", async () => {
    let items = [variable("development", 1)];
    const harness = mountEditor(
      () => ({ items }),
      () => {
        items = [variable("production", 2)];
        return { outcome: "saved", revision: 2 };
      },
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await editVariable("production");
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
    commitNodeValue();
    await expectUnlocked();
    expect(nodeValue()).toHaveProperty("value", "production");
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toMatchObject([
      { key: "NODE_ENV", revision: 1, value: { value: "production" } },
    ]);
  });

  it("commits an empty saved value", async () => {
    let items = [variable("development", 1)];
    const harness = mountEditor(
      () => ({ items }),
      () => {
        items = [variable("", 2)];
        return { outcome: "saved", revision: 2 };
      },
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    const row = await screen.findByRole("region", { name: "NODE_ENV" });
    fireEvent.change(within(row).getByLabelText("Value for NODE_ENV"), {
      target: { value: "" },
    });
    fireEvent.blur(within(row).getByLabelText("Value for NODE_ENV"));
    await expectUnlocked();
    expect(
      within(screen.getByRole("region", { name: "NODE_ENV" })).getByLabelText(
        "Value for NODE_ENV",
      ),
    ).toHaveProperty("value", "");
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toMatchObject([{ key: "NODE_ENV", revision: 1, value: { value: "" } }]);
  });

  it("writes a saved row's changed value at the stored revision", async () => {
    let items = [variable("development", 1)];
    const harness = mountEditor(
      () => ({ items }),
      () => {
        items = [variable("next", 2)];
        return { outcome: "saved", revision: 2 };
      },
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    const row = await screen.findByRole("region", { name: "NODE_ENV" });
    const field = within(row).getByLabelText("Value for NODE_ENV");
    fireEvent.change(field, { target: { value: "next" } });
    fireEvent.blur(field);
    await expectUnlocked();
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toMatchObject([
      { key: "NODE_ENV", revision: 1, value: { value: "next" } },
    ]);
  });

  it.each([
    ["an IME composition", { isComposing: true }],
    ["Safari's IME confirmation", { keyCode: 229 }],
  ])(
    "keeps a saved value's edit open on an Enter that confirms %s",
    async (_name, init) => {
      const harness = mountEditor(
        () => ({ items: [variable("development", 1)] }),
        () => ({ outcome: "saved", revision: 2 }),
      );
      render(<TextItemsPage />, { wrapper: harness.Wrapper });
      const row = await screen.findByRole("region", { name: "NODE_ENV" });
      const field = within(row).getByLabelText("Value for NODE_ENV");
      field.focus();
      fireEvent.change(field, { target: { value: "next" } });
      fireEvent.keyDown(field, { key: "Enter", ...init });
      expect(document.activeElement).toBe(field);
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(0);
    },
  );

  it("shows a saved key-shaped team variable in its field and saves an edit with its key and revision", async () => {
    const item = configurationItem({
      kind: "variable",
      key: "ANTHROPIC_API_KEY",
      os: "any",
      value: { value: KEY_SHAPED },
      revision: 1,
    });
    const harness = mountEditor(
      () => ({ items: [item] }),
      () => ({ outcome: "saved", revision: 2 }),
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    await expectKeyShown("ANTHROPIC_API_KEY");
    const field = screen.getByLabelText("Value for ANTHROPIC_API_KEY");
    fireEvent.change(field, { target: { value: "sk-ant-replaced0987654321" } });
    fireEvent.blur(field);
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1);
    });
    expect(
      harness.paramsOf("environment.configuration.items.put")[0],
    ).toMatchObject({
      key: "ANTHROPIC_API_KEY",
      kind: "variable",
      revision: 1,
      value: { value: "sk-ant-replaced0987654321" },
    });
  });

  it("keeps the line breaks of a saved multi-line team variable and saves an edited one", async () => {
    const saved = "-----BEGIN KEY-----\nabc\n-----END KEY-----";
    const edited = "-----BEGIN KEY-----\ndef\nghi\n-----END KEY-----";
    const item = configurationItem({
      kind: "variable",
      key: "SIGNING_KEY",
      os: "linux",
      value: { value: saved },
      revision: 3,
    });
    const harness = mountEditor(
      () => ({ items: [item] }),
      () => ({ outcome: "saved", revision: 4 }),
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    const field = await screen.findByLabelText("Value for SIGNING_KEY");
    expect(field).toHaveProperty("value", saved);

    fireEvent.change(field, { target: { value: edited } });
    fireEvent.blur(field);

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1);
    });
    expect(
      harness.paramsOf("environment.configuration.items.put")[0],
    ).toMatchObject({
      key: "SIGNING_KEY",
      kind: "variable",
      os: "linux",
      revision: 3,
      value: { value: edited },
    });
  });

  it("switches a saved row to a multi-line field on a paste with a line break and saves it on blur", async () => {
    const item = configurationItem({
      kind: "variable",
      key: "NOTES",
      os: "linux",
      value: { value: "old" },
      revision: 2,
    });
    const harness = mountEditor(
      () => ({ items: [item] }),
      () => ({ outcome: "saved", revision: 3 }),
    );
    render(<TextItemsPage />, { wrapper: harness.Wrapper });
    const input = await screen.findByLabelText("Value for NOTES");
    if (!(input instanceof HTMLInputElement)) {
      throw new Error("a single-line value renders an input");
    }
    input.setSelectionRange(0, input.value.length);

    fireEvent.paste(input, {
      clipboardData: { getData: () => "line1\nline2" },
    });

    const textarea = await screen.findByRole("textbox", {
      name: "Value for NOTES",
    });
    expect(textarea).toBeInstanceOf(HTMLTextAreaElement);
    expect(textarea).toHaveProperty("value", "line1\nline2");
    fireEvent.blur(textarea);
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1);
    });
    expect(
      harness.paramsOf("environment.configuration.items.put")[0],
    ).toMatchObject({
      key: "NOTES",
      kind: "variable",
      os: "linux",
      revision: 2,
      value: { value: "line1\nline2" },
    });
  });

  it("shows a saved key-shaped provider variable in its field", async () => {
    const item = configurationItem({
      kind: "env_override",
      key: "claude:ANTHROPIC_API_KEY",
      os: "any",
      value: { value: KEY_SHAPED },
      revision: 1,
    });
    const harness = mountEditor(
      () => ({ items: [item] }),
      () => ({ outcome: "saved", revision: 2 }),
    );
    render(<ProviderEnvPage />, { wrapper: harness.Wrapper });
    await expectKeyShown("claude:ANTHROPIC_API_KEY");
  });

  it("shows a saved key-shaped Personal variable in its field", async () => {
    const item = configurationItem({
      kind: "variable",
      key: "ANTHROPIC_API_KEY",
      os: "any",
      value: { value: KEY_SHAPED },
      revision: 1,
    });
    mountAuthPersonalVariables([item], "user-example", "token-example");
    await expectKeyShown("ANTHROPIC_API_KEY");
  });

  it("strips a provider prefix from the visible name and writes the prefixed key", async () => {
    let items = [
      configurationItem({
        kind: "env_override",
        key: "claude:ANTHROPIC_BASE_URL",
        os: "any",
        value: { value: "https://example.invalid" },
        revision: 4,
      }),
    ];
    const harness = mountEditor(
      () => ({ items }),
      () => {
        items = [
          ...items,
          configurationItem({
            kind: "env_override",
            key: "claude:FOO",
            os: "any",
            value: { value: "bar" },
            revision: 5,
          }),
        ];
        return { outcome: "saved", revision: 5 };
      },
    );
    render(<ProviderEnvPage />, { wrapper: harness.Wrapper });
    const row = await screen.findByRole("region", {
      name: "claude:ANTHROPIC_BASE_URL",
    });
    expect(
      within(row).getByLabelText("Name for ANTHROPIC_BASE_URL"),
    ).toHaveProperty("value", "ANTHROPIC_BASE_URL");
    expect(
      within(row).getByLabelText("Value for ANTHROPIC_BASE_URL"),
    ).toHaveProperty("value", "https://example.invalid");
    await openAdd();
    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: "FOO" },
    });
    fireEvent.change(screen.getByLabelText("New variable value"), {
      target: { value: "bar" },
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Apply variable" }),
    );
    await expectUnlocked();
    const saved = screen.getByRole("region", { name: "claude:FOO" });
    expect(within(saved).getByLabelText("Name for FOO")).toHaveProperty(
      "value",
      "FOO",
    );
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toMatchObject([
      {
        key: "claude:FOO",
        kind: "env_override",
        revision: null,
        value: { value: "bar" },
      },
    ]);
  });

  it("keeps the OS badge and the details slot on a saved row", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "variable",
            key: "NODE_ENV",
            os: "linux",
            value: { value: "linux-value" },
            revision: 1,
          }),
        ],
      }),
    });
    render(<DetailedItemsPage />, { wrapper: harness.Wrapper });
    const row = await screen.findByRole("region", { name: "NODE_ENV · Linux" });
    expect(within(row).getByText("Linux")).toBeTruthy();
    expect(within(row).getByText("Details NODE_ENV")).toBeTruthy();
    expect(within(row).getByLabelText("Value for NODE_ENV")).toHaveProperty(
      "value",
      "linux-value",
    );
  });
});

describe("an unsaved variable's sign-in when its row unmounts", () => {
  it("does not send person A's draft on person B's bearer when the Personal page changes accounts", async () => {
    const { harness } = mountAuthPersonalVariables(
      [variable("saved", 1)],
      "person-a",
      "person-a-token",
    );
    await screen.findByRole("region", { name: "NODE_ENV" });
    await editVariable("typed-by-a");
    expect(nodeValue()).toHaveProperty("value", "typed-by-a");

    act(() => {
      harness.auth.applyExternalSession(
        authSessionForUser("person-b", "person-b-token"),
      );
    });

    await waitFor(() => {
      expect(within(nodeRegion()).getByText("saved")).toBeTruthy();
    });
    expect(variablePutRequests(harness)).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.queryByText(/Couldn't save these settings/)).toBeNull();
  });

  it("does not send person A's draft after sign-out and signing back in as A", async () => {
    const { harness } = mountAuthPersonalVariables(
      [variable("saved", 1)],
      "person-a",
      "person-a-token",
    );
    await screen.findByRole("region", { name: "NODE_ENV" });
    await editVariable("typed-before-sign-out");

    await act(async () => {
      await harness.auth.signOut();
    });
    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "NODE_ENV" })).toBeNull();
    });

    act(() => {
      harness.auth.applyExternalSession(
        authSessionForUser("person-a", "person-a-token-again"),
      );
    });
    const row = await screen.findByRole("region", { name: "NODE_ENV" });
    expect(within(row).getByText("saved")).toBeTruthy();
    expect(variablePutRequests(harness)).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.queryByText(/Couldn't save these settings/)).toBeNull();
  });

  it("sends person A's draft on the rotated bearer after an in-place token rotation", async () => {
    const { harness, unmount } = mountAuthPersonalVariables(
      [variable("saved", 1)],
      "person-a",
      "person-a-token",
    );
    await screen.findByRole("region", { name: "NODE_ENV" });
    await editVariable("typed-before-rotation");
    expect(nodeValue()).toHaveProperty("value", "typed-before-rotation");

    act(() => {
      harness.auth.applyExternalSession(
        authSessionForUser("person-a", "person-a-token-rotated"),
      );
    });
    expect(nodeValue()).toHaveProperty("value", "typed-before-rotation");

    act(() => {
      unmount();
    });
    await waitFor(() => {
      expect(variablePutRequests(harness)).toHaveLength(1);
    });
    const [request] = variablePutRequests(harness);
    expect(request.method).toBe("PUT");
    expect(new Headers(request.headers).get("authorization")).toBe(
      "Bearer person-a-token-rotated",
    );
    expect(request.body).toMatchObject({
      key: "NODE_ENV",
      os: "any",
      value: { value: "typed-before-rotation" },
      revision: 1,
    });
  });
});
