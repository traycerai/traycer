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
  environmentCloud: vi.fn<() => EnvironmentCloud>(),
};

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth }),
}));

const initialAuth = useAuthStore.getState();
const initialPick = useSettingsEnvironmentPickStore.getState();
afterEach(() => {
  cleanup();
  useAuthStore.setState(initialAuth, true);
  useSettingsEnvironmentPickStore.setState(initialPick, true);
  auth.environmentCloud.mockReset();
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
    <NamedSettingsProvider>
      <DraftSetting />
    </NamedSettingsProvider>,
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
    <NamedSettingsProvider>
      <CurrentSelection />
    </NamedSettingsProvider>,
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
