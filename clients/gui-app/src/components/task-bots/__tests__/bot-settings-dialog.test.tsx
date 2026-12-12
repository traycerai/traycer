import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  closeBotSettings,
  openBotSettings,
} from "@/components/task-bots/bot-settings-dialog-store";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import {
  useAuthStore,
  type AuthContextMetadata,
} from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";

/**
 * The bot settings dialog, on a host that supports the old Memory methods and
 * the run-settings methods: a bot has no memory any more, and its model is
 * changed below the composer, so the dialog reads and writes neither. Name,
 * Mascot and Slack are what it holds.
 */

const spineRef = vi.hoisted<{ value: HostClient<HostRpcRegistry> | null }>(
  () => ({ value: null }),
);

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => {
    if (spineRef.value === null) throw new Error("no host client");
    return spineRef.value;
  },
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
  useHostRuntimeClient: () => spineRef.value,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
  useHostRuntimeClient: () => spineRef.value,
}));

const TASK_ID = "bot-settings-task";
const BOT_ID = "bot-settings-bot";
const OWNER_ID = "bot-settings-owner";

const MANIFEST = {
  "epic.getChatRunSettings": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.setChatMemory": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.getChatMemory": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.setChatAppearance": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.updateChatRunSettings": { major: 1, minor: 0, supportedMajors: [1] },
  "epic.renameChat": { major: 1, minor: 1, supportedMajors: [1] },
};

interface Mounted {
  /** Every request the host received, by method, in order. */
  readonly requested: string[];
  readonly renames: string[];
}

function mountDialog(options: { readonly mascotWriteLands: boolean }): Mounted {
  const { mascotWriteLands } = options;
  const hostId = mockLocalHostEntry.hostId;
  const requested: string[] = [];
  const renames: string[] = [];
  const record = <T,>(method: string, answer: T) => {
    return (request: unknown): T => {
      requested.push(method);
      if (method === "epic.renameChat") {
        const title = (request as { readonly title?: unknown }).title;
        if (typeof title === "string") renames.push(title);
      }
      return answer;
    };
  };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `bot-settings-${String(requested.length)}`,
    handlers: {
      // A read that never answers: nothing in the dialog may wait on it.
      "epic.getChatMemory": () => {
        requested.push("epic.getChatMemory");
        return new Promise<never>(() => undefined);
      },
      "epic.setChatMemory": record("epic.setChatMemory", { updated: true }),
      "epic.getChatRunSettings": () => {
        requested.push("epic.getChatRunSettings");
        return new Promise<never>(() => undefined);
      },
      "epic.setChatAppearance": record("epic.setChatAppearance", {
        updated: mascotWriteLands,
      }),
      "epic.updateChatRunSettings": record("epic.updateChatRunSettings", {
        updated: true,
      }),
      "epic.renameChat": record("epic.renameChat", { updated: true }),
    },
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) => (id === hostId ? mockLocalHostEntry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "bot-settings-token",
    }),
  );
  spineRef.value = spine;
  recordNegotiatedHostManifest(hostId, MANIFEST);
  const epic = newEmptyEpicSession(TASK_ID, hostId);
  epic.store.setState({
    chats: {
      allIds: [BOT_ID],
      byId: {
        [BOT_ID]: chatProjection(BOT_ID, {
          title: "Release helper",
          hostId,
          userId: OWNER_ID,
          chatKind: "bot",
          ownedByViewer: true,
        }),
      },
    },
  });
  const viewTabId = useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
  render(
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext value={epic}>
        <EpicSessionHostClientContext
          value={spine.createRequester(mockLocalHostEntry)}
        >
          <EpicViewTabContext value={viewTabId}>
            <BotSettingsDialogMount epicId={TASK_ID} />
          </EpicViewTabContext>
        </EpicSessionHostClientContext>
      </EpicSessionContext>
    </QueryClientProvider>,
  );
  act(() => {
    openBotSettings(TASK_ID, BOT_ID);
  });
  return { requested, renames };
}

let viewerBefore: AuthContextMetadata | null = null;

beforeEach(() => {
  closeBotSettings();
  // The old memory read needs a viewer: with none, it never ran, whether or not
  // the dialog still asked for it. The bot's owner is the one looking.
  viewerBefore = useAuthStore.getState().contextMetadata;
  useAuthStore.setState({
    contextMetadata: { userId: OWNER_ID, username: "Owner" },
  });
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.warning).mockClear();
});

afterEach(() => {
  cleanup();
  closeBotSettings();
  useAuthStore.setState({ contextMetadata: viewerBefore });
});

describe("a bot's settings dialog, on a host that supports the Memory methods", () => {
  it("draws no Memory label, box or caption", async () => {
    mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");

    expect(screen.queryByText(/memory/i)).toBeNull();
    expect(screen.queryByLabelText(/memory/i)).toBeNull();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryAllByRole("textbox")).toHaveLength(1);
    expect(within(dialog).getByRole("textbox").getAttribute("value")).toBe(
      "Release helper",
    );
  });

  it("holds Name, Mascot and Slack, in that order, and no other field", async () => {
    mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");
    const dialog = screen.getByRole("dialog");

    // A field's heading is its label, or the caption above its controls.
    const headings = Array.from(
      dialog.querySelectorAll('label[data-slot="label"], span[id].font-medium'),
    ).map((heading) => heading.textContent.trim());
    expect(headings).toEqual(["Name", "Mascot", "Slack"]);
    expect(within(dialog).queryByText("Runs on")).toBeNull();
    expect(within(dialog).getByLabelText("Name")).toBeTruthy();
  });

  it("enables Save at once, with no read to wait on", async () => {
    mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");

    const save = screen.getByRole("button", { name: "Save" });

    expect(save.hasAttribute("disabled")).toBe(false);
  });

  function editNameAndMascot(): void {
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Release captain" },
    });
    // A colour the bot does not wear now.
    const swatch = screen
      .getAllByRole("button", { name: /^Mascot: / })
      .find((button) => button.getAttribute("aria-pressed") === "false");
    if (swatch === undefined) throw new Error("no other mascot colour");
    fireEvent.click(swatch);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
  }

  it("saves an edited name and mascot: the dialog closes once both land, with no memory or run-settings request and no error toast", async () => {
    const mounted = mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");

    editNameAndMascot();

    // The dialog closes only when every write has landed.
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(mounted.renames).toEqual(["Release captain"]);
    // Every request the host saw, opening included: the host supports the
    // memory and run-settings methods, and none of them was sent.
    expect([...mounted.requested].sort()).toEqual([
      "epic.renameChat",
      "epic.setChatAppearance",
    ]);
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.warning)).not.toHaveBeenCalled();
  });

  it("stays open and says the mascot was not saved when the host does not apply it", async () => {
    const mounted = mountDialog({ mascotWriteLands: false });
    await screen.findByRole("dialog");

    editNameAndMascot();

    expect(
      await screen.findByText("Couldn't save Mascot. Save again to retry."),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(mounted.requested).toContain("epic.setChatAppearance");
  });
});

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
