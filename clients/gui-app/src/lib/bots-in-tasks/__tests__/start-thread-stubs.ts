/**
 * Side-effect import for the `start-thread*.test.ts` suites: the module stubs
 * of their rig. Import it first, so they are registered before anything
 * imports what they replace.
 */
import { vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    message: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
    getToasts: vi.fn(() => []),
  },
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

vi.mock("@/lib/host/use-worktree-delete-stream-transport", () => ({
  useWorktreeDeleteStreamTransportFactory: () => () => null,
}));

const hoistedSpine = vi.hoisted<{
  value: HostClient<HostRpcRegistry> | null;
}>(() => ({ value: null }));

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () =>
    hoistedSpine.value === null
      ? null
      : { hostClient: hoistedSpine.value, hostId: null },
  useHostRuntimeClient: () => hoistedSpine.value,
  getHostBindingSnapshot: () =>
    hoistedSpine.value === null
      ? null
      : { hostClient: hoistedSpine.value, hostId: null },
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    hoistedSpine.value === null
      ? null
      : { hostClient: hoistedSpine.value, hostId: null },
  useHostRuntimeClient: () => hoistedSpine.value,
}));

/**
 * Registers fresh `createChatDraft` and `readChatDraft` spies inside the
 * current reset module graph so `useChatDrafts` and its IDB handle
 * re-initialize cleanly per `boot()`. Both call the real function unless a case
 * replaces one, for instance to hold a lookup open.
 */
export function mockChatDraftStoreCreate(): void {
  vi.doMock("@/stores/task-bots/chat-draft-store", async () => {
    const actual = await vi.importActual<
      typeof import("@/stores/task-bots/chat-draft-store")
    >("@/stores/task-bots/chat-draft-store");
    return {
      ...actual,
      createChatDraft: vi.fn(actual.createChatDraft),
      readChatDraft: vi.fn(actual.readChatDraft),
    };
  });
}

/** The host client the stubbed runtime hands every hook; the rig sets it. */
export const spineRef = hoistedSpine;
