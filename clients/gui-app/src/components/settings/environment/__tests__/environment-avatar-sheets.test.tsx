import { type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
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
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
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
import {
  EnvironmentAvatarSheets,
  PersonalAvatarSheets,
} from "@/components/settings/environment/environment-avatar-sheets";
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
import { invalidateSpriteSheetReads } from "@/hooks/environment/use-sprite-sheet-queries";
import {
  clearSpriteSheetImages,
  readHeldSpriteSheet,
  spriteSheetImagesGeneration,
  takeSpriteSheetRead,
} from "@/lib/task-bots/sprite-sheet-images";
import { useAuthStore } from "@/stores/auth/auth-store";

const LIST = "environment.configuration.spriteSheets.list";
const REMOVE = "environment.configuration.spriteSheets.remove";
const SET_DEFAULT = "environment.configuration.spriteSheets.setDefault";
const ENVIRONMENT_ID = "env-1";
const ROBOTS = "robots.avatars-4x2.png";
const CATS = "cats.avatars-2x2.webp";
const DOGS = "dogs.avatars-2x2.webp";

type RemoveRequest = RequestOfMethod<HostRpcRegistry, typeof REMOVE>;
type RemoveAnswer = ResponseOfMethod<HostRpcRegistry, typeof REMOVE>;
type DefaultRequest = RequestOfMethod<HostRpcRegistry, typeof SET_DEFAULT>;

const bound = vi.hoisted(
  (): {
    binding: RealSignInBinding["binding"] | null;
    source: TaskSpriteSheetSource | null;
    viewing: HostClient<HostRpcRegistry> | null;
    images: Map<string, LoadedSpriteSheet>;
    readHosts: readonly HostClient<HostRpcRegistry>[];
    /** The computers each sheet's preview was last told to ask. */
    previewHosts: Map<string, readonly HostClient<HostRpcRegistry>[]>;
    personalClient: HostClient<HostRpcRegistry> | null;
    personalListError: boolean;
    initialDefault: string | null;
    supportsDefault: boolean;
    refetchPersonal: Mock<() => void>;
    startDraft: Mock<(content: JsonContent) => boolean>;
    draftOptions: {
      hostId: string | null;
      required: boolean;
      restoreWorkspace: boolean;
    } | null;
  } => ({
    binding: null,
    source: null,
    viewing: null,
    images: new Map(),
    readHosts: [],
    previewHosts: new Map(),
    personalClient: null,
    personalListError: false,
    initialDefault: null,
    supportsDefault: true,
    refetchPersonal: vi.fn(),
    startDraft: vi.fn(() => true),
    draftOptions: null,
  }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));
// Which computer the sheets are asked of, and their images, have their own
// reads; this file needs a computer that is known and images that are held.
vi.mock("@/hooks/environment/team/use-team-viewing-host", () => ({
  useTeamViewingHost: () => ({ client: bound.viewing }),
}));
vi.mock("@/components/task-bots/use-task-sprite-sheet-source", () => ({
  useTaskSpriteSheetSource: () => bound.source,
  useEnvironmentSpriteSheet: (
    _environmentId: string,
    fileName: string,
    hosts: readonly HostClient<HostRpcRegistry>[],
  ) => {
    bound.previewHosts.set(fileName, hosts);
    return bound.images.get(fileName) ?? null;
  },
}));
vi.mock("@/hooks/environment/use-sprite-sheet-read-hosts", () => ({
  useSpriteSheetReadHosts: () => bound.readHosts,
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    isError: bound.personalListError,
    refetch: bound.refetchPersonal,
    data: bound.personalListError
      ? undefined
      : {
          environments: [
            { environmentId: "team-1", ownerKind: "team" },
            { environmentId: ENVIRONMENT_ID, ownerKind: "user" },
          ],
        },
  }),
}));
vi.mock("@/components/settings/host-scope/use-host-scope", () => ({
  usePersonalHostScope: () => ({ client: bound.personalClient }),
}));
vi.mock("@/hooks/host/use-start-host-landing-draft", () => ({
  useStartHostLandingDraft: (
    hostId: string | null,
    required: boolean,
    options: { restoreWorkspace: boolean },
  ) => {
    bound.draftOptions = { hostId, required, ...options };
    return bound.startDraft;
  },
}));

interface Sheet {
  readonly fileName: string;
  readonly columns: number;
  readonly rows: number;
}

interface Computer {
  readonly client: HostClient<HostRpcRegistry>;
  readonly removed: RemoveRequest[];
  readonly defaultsSet: DefaultRequest[];
  /** How many times the environment's sheets have been read. */
  readonly listReads: () => number;
  /** Whether the computer holds the environment, from its next list read. */
  readonly serves: (served: boolean) => void;
}

/**
 * A computer reached at `entry` whose environment holds `sheets` and that
 * gives `answer` to a removal.
 */
function computerHolding(
  entry: HostDirectoryEntry,
  sheets: readonly Sheet[],
  answer: RemoveAnswer,
): Computer {
  const removed: RemoveRequest[] = [];
  const defaultsSet: DefaultRequest[] = [];
  let defaultSheet = bound.initialDefault;
  let listReads = 0;
  let serving = true;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "avatar-sheets",
    handlers: {
      [LIST]: () => {
        listReads += 1;
        if (!serving) return Promise.resolve({ outcome: "not_served" });
        return Promise.resolve({
          outcome: "listed",
          sheets: sheets.map((sheet) => ({
            ...sheet,
            sha256: "a".repeat(64),
            byteLength: 10,
          })),
          defaults: { environment: defaultSheet, tasks: {} },
        });
      },
      [REMOVE]: (request) => {
        removed.push(request);
        return Promise.resolve(answer);
      },
      [SET_DEFAULT]: (request) => {
        defaultsSet.push(request);
        defaultSheet = request.fileName;
        return Promise.resolve({ outcome: "saved" });
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === entry.hostId ? entry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  recordNegotiatedHostManifest(entry.hostId, {
    [LIST]: { major: 1, minor: 0 },
    [REMOVE]: { major: 1, minor: 0 },
    ...(bound.supportsDefault ? { [SET_DEFAULT]: { major: 1, minor: 0 } } : {}),
  });
  return {
    client: spine.createRequester(entry),
    removed,
    defaultsSet,
    listReads: () => listReads,
    serves: (served) => {
      serving = served;
    },
  };
}

interface Mounted extends Omit<Computer, "client"> {
  readonly signIn: RealSignInBinding;
  /** The person's role on the team changes while the page stays open. */
  readonly becomes: (role: ConfigurationRole) => void;
}

let queryClient: QueryClient;
let mounted: Mounted | null = null;

/**
 * The section on a team's page, read as `role`, with the app's own computer
 * holding `sheets` and giving `answer` to a removal.
 */
async function renderSection(options: {
  readonly role: ConfigurationRole;
  readonly sheets: readonly Sheet[];
  readonly answer: RemoveAnswer;
}): Promise<Mounted> {
  const signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
  let role = options.role;
  const computer = computerHolding(
    mockRemoteHostEntry,
    options.sheets,
    options.answer,
  );
  bound.readHosts = [computer.client, ...bound.readHosts];
  bound.source = {
    client: computer.client,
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
    removed: computer.removed,
    defaultsSet: computer.defaultsSet,
    listReads: computer.listReads,
    serves: computer.serves,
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
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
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
  bound.viewing = null;
  bound.images.clear();
  bound.readHosts = [];
  bound.previewHosts.clear();
  bound.personalClient = null;
  bound.personalListError = false;
  bound.initialDefault = null;
  bound.supportsDefault = true;
  bound.refetchPersonal.mockClear();
  bound.startDraft.mockClear();
  bound.draftOptions = null;
  clearSpriteSheetImages();
  installTranscriptImageBytesBackend(null);
  useAuthStore.getState().setSignedOut();
  resetNegotiatedManifests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("an environment's avatar sheets in settings", () => {
  it("switches the environment default between sheets and clears it", async () => {
    bound.initialDefault = ROBOTS;
    mounted = await renderSection({
      role: "editor",
      sheets: TWO_SHEETS,
      answer: { outcome: "removed" },
    });
    const badge = "Default for new bots";
    const [robots, cats] = screen.getAllByRole("listitem");
    expect(within(robots).getByText(badge)).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Set as default for new bots: cats" }),
    );
    const clear = await screen.findByRole("button", {
      name: "Clear default: cats",
    });
    expect(within(cats).getByText(badge)).toBeTruthy();
    expect(within(robots).queryByText(badge)).toBeNull();
    fireEvent.click(clear);
    await screen.findByRole("button", {
      name: "Set as default for new bots: cats",
    });
    expect(screen.queryByText(badge)).toBeNull();
    expect(mounted.defaultsSet).toEqual([
      { environmentId: ENVIRONMENT_ID, taskId: null, fileName: CATS },
      { environmentId: ENVIRONMENT_ID, taskId: null, fileName: null },
    ]);
  });

  it.each([
    { role: "viewer" as const, supported: true },
    { role: "editor" as const, supported: false },
  ])(
    "shows the default but offers no default changes for $role with support=$supported",
    async ({ role, supported }) => {
      bound.initialDefault = CATS;
      bound.supportsDefault = supported;
      mounted = await renderSection({
        role,
        sheets: TWO_SHEETS,
        answer: { outcome: "removed" },
      });
      expect(screen.getByText("Default for new bots")).toBeTruthy();
      expect(
        screen.queryByRole("button", {
          name: /^(Set as default for new bots|Clear default):/,
        }),
      ).toBeNull();
      expect(mounted.defaultsSet).toEqual([]);
    },
  );
  it("offers to retry a failed Personal environment list", () => {
    bound.personalListError = true;
    render(
      <QueryClientProvider client={queryClient}>
        <PersonalAvatarSheets />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("heading", { name: "Avatar sheets" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(bound.refetchPersonal).toHaveBeenCalledOnce();
  });
  it("reads Personal's sheets from the selected computer", async () => {
    const selected = computerHolding(
      mockLocalHostEntry,
      [{ fileName: DOGS, columns: 2, rows: 2 }],
      { outcome: "removed" },
    );
    const other = computerHolding(mockRemoteHostEntry, TWO_SHEETS, {
      outcome: "removed",
    });
    bound.personalClient = selected.client;
    bound.readHosts = [other.client];
    render(
      <QueryClientProvider client={queryClient}>
        <PersonalAvatarSheets />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByRole("button", { name: "Remove dogs" }),
    ).toBeTruthy();
    expect(selected.listReads()).toBe(1);
    expect(other.listReads()).toBe(0);
    fireEvent.click(
      screen.getByRole("button", { name: "Create avatar sheet" }),
    );
    expect(bound.draftOptions).toEqual({
      hostId: mockLocalHostEntry.hostId,
      required: true,
      restoreWorkspace: false,
    });
    expect(bound.startDraft).toHaveBeenCalledWith({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Use the traycer-sprite-sheets skill to create a 4 × 4 avatar sheet of friendly pixel-art robots. Give each bot a distinct silhouette and color. Show me the preview so I can choose whether to add it.",
            },
          ],
        },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove dogs" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(selected.removed).toEqual([
        { environmentId: ENVIRONMENT_ID, fileName: DOGS },
      ]),
    );
    expect(other.removed).toEqual([]);
  });

  it("lists each sheet by its name, with its first icons once its image is held", async () => {
    bound.images.set(ROBOTS, { columns: 4, rows: 2, url: "blob:robots" });
    mounted = await renderSection({
      role: "editor",
      sheets: TWO_SHEETS,
      answer: { outcome: "removed" },
    });

    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("robots")).toBeTruthy();
    expect(within(rows[1]).getByText("cats")).toBeTruthy();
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
      screen.getByText(/Start a new task with a prompt you can edit/),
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

  it("lists and removes on the team computer Settings is showing, not the app's", async () => {
    const team = computerHolding(
      mockLocalHostEntry,
      [{ fileName: DOGS, columns: 2, rows: 2 }],
      { outcome: "removed" },
    );
    bound.viewing = team.client;
    mounted = await renderSection({
      role: "editor",
      sheets: TWO_SHEETS,
      answer: { outcome: "removed" },
    });

    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).getByText("dogs")).toBeTruthy();
    expect(team.listReads()).toBe(1);
    expect(mounted.listReads()).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "Remove dogs" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));

    await waitFor(() =>
      expect(team.removed).toEqual([
        { environmentId: ENVIRONMENT_ID, fileName: DOGS },
      ]),
    );
    expect(mounted.removed).toEqual([]);
  });

  it("draws previews from the team computer Settings is showing first, then each other read computer once", async () => {
    const team = computerHolding(
      mockLocalHostEntry,
      [{ fileName: DOGS, columns: 2, rows: 2 }],
      { outcome: "removed" },
    );
    bound.viewing = team.client;
    // The team computer is also among the read computers, behind the app's.
    bound.readHosts = [team.client];
    mounted = await renderSection({
      role: "editor",
      sheets: TWO_SHEETS,
      answer: { outcome: "removed" },
    });
    const app = bound.readHosts[0];

    const asked = bound.previewHosts.get(DOGS);
    expect(asked).toHaveLength(2);
    expect(asked?.[0]).toBe(team.client);
    expect(asked?.[1]).toBe(app);
  });

  it("asks the app's computer once for a preview when no team computer is picked", async () => {
    mounted = await renderSection({
      role: "editor",
      sheets: TWO_SHEETS,
      answer: { outcome: "removed" },
    });

    const asked = bound.previewHosts.get(ROBOTS);
    expect(asked).toHaveLength(1);
    expect(asked?.[0]).toBe(bound.readHosts[0]);
  });

  it("does not reopen a confirmation when a list that went away comes back", async () => {
    mounted = await renderSection({
      role: "editor",
      sheets: TWO_SHEETS,
      answer: { outcome: "removed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove cats" }));
    await screen.findByRole("dialog");

    mounted.serves(false);
    await act(() => invalidateSpriteSheetReads(queryClient));
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "Avatar sheets", hidden: true }),
      ).toBeNull(),
    );
    mounted.serves(true);
    await act(() => invalidateSpriteSheetReads(queryClient));
    await screen.findByRole("heading", { name: "Avatar sheets", hidden: true });

    expect(screen.queryByRole("dialog")).toBeNull();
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
