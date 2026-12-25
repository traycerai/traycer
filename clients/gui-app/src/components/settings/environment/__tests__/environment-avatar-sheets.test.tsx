import { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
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
  ConfigurationSourceContext,
  type ConfigurationRole,
} from "@/components/settings/environment/configuration-source";
import { EnvironmentAvatarSheets } from "@/components/settings/environment/environment-avatar-sheets";
import type {
  LoadedSpriteSheet,
  TaskSpriteSheetSource,
} from "@/components/task-bots/use-task-sprite-sheet-source";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import {
  createMemoryTranscriptImageBytesBackend,
  installTranscriptImageBytesBackend,
} from "@/lib/attachments/transcript-image-bytes-store";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  clearSpriteSheetImages,
  readHeldSpriteSheet,
  spriteSheetImagesGeneration,
  takeSpriteSheetRead,
} from "@/lib/task-bots/sprite-sheet-images";
import { useAuthStore } from "@/stores/auth/auth-store";

const LIST = "environment.configuration.spriteSheets.list";
const REMOVE = "environment.configuration.spriteSheets.remove";
const ENVIRONMENT_ID = "env-1";
const ROBOTS = "robots.avatars-4x2.png";
const CATS = "cats.avatars-2x2.webp";

type RemoveRequest = RequestOfMethod<HostRpcRegistry, typeof REMOVE>;
type RemoveAnswer = ResponseOfMethod<HostRpcRegistry, typeof REMOVE>;

const bound = vi.hoisted(
  (): {
    binding: RealSignInBinding["binding"] | null;
    source: TaskSpriteSheetSource | null;
    images: Map<string, LoadedSpriteSheet>;
    readHosts: readonly HostClient<HostRpcRegistry>[];
  } => ({ binding: null, source: null, images: new Map(), readHosts: [] }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));
// Which computer the sheets are asked of, and their images, have their own
// reads; this file needs a computer that is known and images that are held.
vi.mock("@/components/task-bots/use-task-sprite-sheet-source", () => ({
  useTaskSpriteSheetSource: () => bound.source,
  useEnvironmentSpriteSheet: (_environmentId: string, fileName: string) =>
    bound.images.get(fileName) ?? null,
}));
vi.mock("@/hooks/environment/use-sprite-sheet-read-hosts", () => ({
  useSpriteSheetReadHosts: () => bound.readHosts,
}));

interface Mounted {
  readonly signIn: RealSignInBinding;
  readonly removed: RemoveRequest[];
  /** How many times the environment's sheets have been read. */
  readonly listReads: () => number;
  /** The person's role on the team changes while the page stays open. */
  readonly becomes: (role: ConfigurationRole) => void;
}

let mounted: Mounted | null = null;

/**
 * The section on a team's page, read as `role`, on a computer whose
 * environment holds `sheets` and that gives `answer` to a removal.
 */
async function renderSection(options: {
  readonly role: ConfigurationRole;
  readonly sheets: readonly {
    fileName: string;
    columns: number;
    rows: number;
  }[];
  readonly answer: RemoveAnswer;
}): Promise<Mounted> {
  const signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
  let role = options.role;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const removed: RemoveRequest[] = [];
  let listReads = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "avatar-sheets",
    handlers: {
      [LIST]: () => {
        listReads += 1;
        return Promise.resolve({
          outcome: "listed",
          sheets: options.sheets.map((sheet) => ({
            ...sheet,
            sha256: "a".repeat(64),
            byteLength: 10,
          })),
          defaults: { environment: null, tasks: {} },
        });
      },
      [REMOVE]: (request) => {
        removed.push(request);
        return Promise.resolve(options.answer);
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
    [REMOVE]: { major: 1, minor: 0 },
  });
  const client = spine.createRequester(mockRemoteHostEntry);
  bound.readHosts = [client];
  bound.source = {
    client,
    hostId: mockRemoteHostEntry.hostId,
    environmentId: null,
    supported: false,
  };
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <ConfigurationSourceContext.Provider
        value={{
          kind: "pool",
          configuration: "team",
          environmentId: ENVIRONMENT_ID,
          roomId: "room-1",
          providerHandle: null,
          effectiveRole: role,
        }}
      >
        {props.children}
      </ConfigurationSourceContext.Provider>
    </QueryClientProvider>
  );
  const view = render(<EnvironmentAvatarSheets />, { wrapper });
  await screen.findByRole("heading", { name: "Avatar sheets" });
  return {
    signIn,
    removed,
    listReads: () => listReads,
    becomes: (next) => {
      role = next;
      view.rerender(<EnvironmentAvatarSheets />);
    },
  };
}

/** The image of sheet `fileName` as a computer's answer left it in this app. */
async function holdImageOf(fileName: string): Promise<void> {
  await takeSpriteSheetRead(
    ENVIRONMENT_ID,
    fileName,
    {
      outcome: "read",
      mediaType: "image/png",
      sha256: "a".repeat(64),
      bytesBase64: btoa(fileName),
    },
    spriteSheetImagesGeneration(),
  );
}

const TWO_SHEETS = [
  { fileName: ROBOTS, columns: 4, rows: 2 },
  { fileName: CATS, columns: 2, rows: 2 },
];

beforeEach(() => {
  URL.createObjectURL = () => "blob:sheet";
  URL.revokeObjectURL = () => undefined;
  installTranscriptImageBytesBackend(createMemoryTranscriptImageBytesBackend());
});

afterEach(() => {
  cleanup();
  mounted?.signIn.dispose();
  mounted = null;
  bound.binding = null;
  bound.source = null;
  bound.images.clear();
  bound.readHosts = [];
  clearSpriteSheetImages();
  installTranscriptImageBytesBackend(null);
  useAuthStore.getState().setSignedOut();
  resetNegotiatedManifests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("an environment's avatar sheets in settings", () => {
  it("lists each sheet by its name, with its first icons once its image is held", async () => {
    bound.images.set(ROBOTS, { columns: 4, rows: 2, url: "blob:robots" });
    mounted = await renderSection({
      role: "editor",
      sheets: TWO_SHEETS,
      answer: { outcome: "removed" },
    });

    expect(
      screen.getAllByRole("listitem").map((row) => row.textContent),
    ).toEqual(["robotsRemove", "catsRemove"]);
    const icons = Array.from(
      screen.getByTestId(`avatar-sheet-preview-${ROBOTS}`)
        .children as HTMLCollectionOf<HTMLElement>,
    );
    expect(icons).toHaveLength(6);
    // The sixth icon of a 4 by 2 sheet: the second column of the second row.
    expect(icons[5].style.getPropertyValue("--sprite-image")).toBe(
      'url("blob:robots")',
    );
    expect(icons[5].style.getPropertyValue("--sprite-size")).toBe("400% 200%");
    expect(icons[5].style.getPropertyValue("--sprite-position")).toBe(
      `${String((1 / 3) * 100)}% 100%`,
    );
    expect(screen.queryByTestId(`avatar-sheet-preview-${CATS}`)).toBeNull();
  });

  it("says where sheets come from when the environment has none", async () => {
    mounted = await renderSection({
      role: "editor",
      sheets: [],
      answer: { outcome: "removed" },
    });

    expect(
      screen.getByText("Sheets appear here once you add one from a task."),
    ).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("removes a sheet only after the confirmation, then reads the sheets again", async () => {
    mounted = await renderSection({
      role: "editor",
      sheets: TWO_SHEETS,
      answer: { outcome: "removed" },
    });
    const held = mounted;

    fireEvent.click(screen.getByRole("button", { name: "Remove cats" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain('Remove "cats"?');
    expect(dialog.textContent).toContain(
      "Bots using this sheet go back to the default icon, and it stops being the sheet for new bots where it was chosen.",
    );
    expect(held.removed).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));

    await waitFor(() =>
      expect(held.removed).toEqual([
        { environmentId: ENVIRONMENT_ID, fileName: CATS },
      ]),
    );
    await waitFor(() => expect(held.listReads()).toBe(2));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("closes an open confirmation, removing nothing, once the person may no longer change the environment", async () => {
    mounted = await renderSection({
      role: "editor",
      sheets: TWO_SHEETS,
      answer: { outcome: "removed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove cats" }));
    await screen.findByRole("dialog");

    mounted.becomes("viewer");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mounted.removed).toEqual([]);
  });

  it.each(["removed", "not_found"] as const)(
    "stops holding the sheet's image after a removal answered %s",
    async (outcome) => {
      await holdImageOf(CATS);
      mounted = await renderSection({
        role: "editor",
        sheets: TWO_SHEETS,
        answer: { outcome },
      });

      fireEvent.click(screen.getByRole("button", { name: "Remove cats" }));
      fireEvent.click(await screen.findByRole("button", { name: "Remove" }));

      await waitFor(() =>
        expect(readHeldSpriteSheet(ENVIRONMENT_ID, CATS).image).toBeNull(),
      );
    },
  );

  it("says a removal the computer did not make, and keeps the sheet's image", async () => {
    await holdImageOf(ROBOTS);
    mounted = await renderSection({
      role: "editor",
      sheets: TWO_SHEETS,
      answer: { outcome: "not_saved" },
    });
    const told = vi.spyOn(toast, "error");

    fireEvent.click(screen.getByRole("button", { name: "Remove robots" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));

    await waitFor(() =>
      expect(told).toHaveBeenCalledWith("Couldn't remove the avatar sheet."),
    );
    expect(readHeldSpriteSheet(ENVIRONMENT_ID, ROBOTS).image).not.toBeNull();
  });

  it("lists the sheets with no Remove for a person who cannot change the environment", async () => {
    mounted = await renderSection({
      role: "viewer",
      sheets: TWO_SHEETS,
      answer: { outcome: "removed" },
    });

    expect(
      screen.getAllByRole("listitem").map((row) => row.textContent),
    ).toEqual(["robots", "cats"]);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
