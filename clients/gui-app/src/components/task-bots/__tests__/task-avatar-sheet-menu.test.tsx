import { type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { TaskAvatarSheetMenu } from "../task-avatar-sheet-menu";
import type { TaskSpriteSheetSource } from "../use-task-sprite-sheet-source";

const LIST = "environment.configuration.spriteSheets.list";
const SET_DEFAULT = "environment.configuration.spriteSheets.setDefault";
const TASK_ID = "task-1";
const ENVIRONMENT_ID = "env-1";
const ROBOTS = "robots.avatars-4x2.png";
const CATS = "cats.avatars-2x2.webp";

type Defaults = Extract<
  ResponseOfMethod<HostRpcRegistry, typeof LIST>,
  { readonly outcome: "listed" }
>["defaults"];
type SetDefaultRequest = RequestOfMethod<HostRpcRegistry, typeof SET_DEFAULT>;

const bound = vi.hoisted(
  (): {
    binding: RealSignInBinding["binding"] | null;
    source: TaskSpriteSheetSource | null;
  } => ({ binding: null, source: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));
// Where a task's sheets come from has its own reads of the task; this file
// needs a task whose computer and environment are known.
vi.mock("../use-task-sprite-sheet-source", () => ({
  useTaskSpriteSheetSource: () => bound.source,
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
}));

function sheet(fileName: string, columns: number, rows: number) {
  return {
    fileName,
    columns,
    rows,
    sha256: "a".repeat(64),
    byteLength: 10,
  };
}

interface Mounted {
  readonly signIn: RealSignInBinding;
  /** Whether the list the menu drew from is marked to be read again. */
  readonly listIsStale: () => boolean;
  readonly saved: SetDefaultRequest[];
  /** How many saves have been started, counted as a press starts one. */
  readonly savesStarted: () => number;
}

let mounted: Mounted | null = null;

/** The menu open on a computer whose environment holds two sheets and `defaults`. */
async function openMenu(defaults: Defaults): Promise<Mounted> {
  const signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const saved: SetDefaultRequest[] = [];
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "avatar-sheet",
    handlers: {
      [LIST]: () =>
        Promise.resolve({
          outcome: "listed",
          sheets: [sheet(ROBOTS, 4, 2), sheet(CATS, 2, 2)],
          defaults,
        }),
      [SET_DEFAULT]: (request) => {
        saved.push(request);
        return Promise.resolve({ outcome: "saved" });
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockRemoteHostEntry.hostId ? mockRemoteHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  recordNegotiatedHostManifest(mockRemoteHostEntry.hostId, {
    [LIST]: { major: 1, minor: 0 },
    [SET_DEFAULT]: { major: 1, minor: 0 },
  });
  bound.source = {
    client: spine.createRequester(mockRemoteHostEntry),
    hostId: mockRemoteHostEntry.hostId,
    environmentId: ENVIRONMENT_ID,
    supported: true,
  };
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  render(
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger>Open</DropdownMenuTrigger>
      <DropdownMenuContent>
        <TaskAvatarSheetMenu taskId={TASK_ID} canEdit dropdown />
      </DropdownMenuContent>
    </DropdownMenu>,
    { wrapper },
  );
  const trigger = await screen.findByTestId(
    `task-avatar-sheet-trigger-${TASK_ID}`,
  );
  fireEvent.pointerMove(trigger, { pointerType: "mouse" });
  fireEvent.click(trigger);
  await screen.findByRole("menuitemradio", { name: /Same as other tasks/ });
  return {
    signIn,
    listIsStale: () =>
      queryClient
        .getQueryCache()
        .findAll({ predicate: (query) => query.queryKey.includes(LIST) })
        .every((query) => query.state.isInvalidated),
    saved,
    savesStarted: () => queryClient.getMutationCache().getAll().length,
  };
}

function checkedChoice(): string | null {
  return (
    screen
      .getAllByRole("menuitemradio")
      .find((item) => item.getAttribute("aria-checked") === "true")
      ?.textContent ?? null
  );
}

afterEach(() => {
  cleanup();
  mounted?.signIn.dispose();
  mounted = null;
  bound.binding = null;
  bound.source = null;
  useAuthStore.getState().setSignedOut();
  resetNegotiatedManifests();
  vi.unstubAllGlobals();
});

describe("a task's avatar sheet for new bots", () => {
  it("checks the task's own sheet, names the environment's beside its default, and clears the task's entry when the default is picked", async () => {
    mounted = await openMenu({
      environment: CATS,
      tasks: { [TASK_ID]: ROBOTS },
    });
    const held = mounted;
    expect(held.listIsStale()).toBe(false);
    expect(checkedChoice()).toBe("robots");
    const environmentDefault = screen.getByRole("menuitemradio", {
      name: /Same as other tasks/,
    });
    expect(environmentDefault.textContent).toBe("Same as other taskscats");

    fireEvent.click(environmentDefault);

    await waitFor(() =>
      expect(held.saved).toEqual([
        { environmentId: ENVIRONMENT_ID, taskId: TASK_ID, fileName: null },
      ]),
    );
    // The choice rides in the list, so the menu's next opening reads it again.
    await waitFor(() => expect(held.listIsStale()).toBe(true));
  });

  it("checks the environment's default for an entry naming a sheet that is gone, and saves a picked sheet for the task", async () => {
    mounted = await openMenu({
      environment: "gone.avatars-2x2.png",
      tasks: { [TASK_ID]: "also-gone.avatars-2x2.png" },
    });
    const held = mounted;
    // No hint: the environment's own sheet is not one of those listed.
    expect(checkedChoice()).toBe("Same as other tasks");

    fireEvent.click(screen.getByRole("menuitemradio", { name: "cats" }));

    await waitFor(() =>
      expect(held.saved).toEqual([
        { environmentId: ENVIRONMENT_ID, taskId: TASK_ID, fileName: CATS },
      ]),
    );
  });

  it("clears an entry naming a sheet that is gone when the default is picked", async () => {
    mounted = await openMenu({
      environment: null,
      tasks: { [TASK_ID]: "gone.avatars-2x2.png" },
    });
    const held = mounted;

    fireEvent.click(
      screen.getByRole("menuitemradio", { name: "Same as other tasks" }),
    );

    expect(held.savesStarted()).toBe(1);
    await waitFor(() =>
      expect(held.saved).toEqual([
        { environmentId: ENVIRONMENT_ID, taskId: TASK_ID, fileName: null },
      ]),
    );
  });

  it("saves nothing when the default is picked for a task with no entry", async () => {
    mounted = await openMenu({ environment: null, tasks: {} });
    const held = mounted;

    fireEvent.click(
      screen.getByRole("menuitemradio", { name: "Same as other tasks" }),
    );

    expect(held.savesStarted()).toBe(0);
  });
});
