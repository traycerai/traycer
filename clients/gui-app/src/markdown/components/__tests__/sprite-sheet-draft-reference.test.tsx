/**
 * A sheet an agent drafted, named in a reply: its chip through the REAL
 * render path (`AgentReferenceMarkdown` over `TraycerMarkdown`), and the menu
 * beside it against a computer that keeps the environment's sheets.
 */
import {
  startEnvironmentListClock,
  advanceEnvironmentTime,
} from "@/hooks/environment/__tests__/environment-list-test-clock";
import { createFakeEnvironmentCloudTransport } from "../../../../__tests__/create-fake-runner-host";
import { useCanEditEnvironment } from "@/hooks/environment/use-can-edit-environment";
import { SpriteSheetDraftReference } from "../sprite-sheet-draft-reference";
import { useMemo, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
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
import { AgentReferenceMarkdown } from "@/components/chat/segments/agent-reference-markdown";
import { SpriteSheetPreviewAction } from "@/components/html-artifact/sprite-sheet-preview-action";
import { useSpriteSheetDraftMenu } from "@/components/task-bots/use-sprite-sheet-draft-menu";
import {
  useEnvironmentSpriteSheet,
  type TaskSpriteSheetSource,
} from "@/components/task-bots/use-task-sprite-sheet-source";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import type { ProjectedArtifactFile } from "@/lib/artifacts/projected-artifact-file";
import {
  createMemoryTranscriptImageBytesBackend,
  installTranscriptImageBytesBackend,
} from "@/lib/attachments/transcript-image-bytes-store";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import type {
  ArtifactManifest,
  ArtifactManifestEntry,
  ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving";
import { clearSpriteSheetImages } from "@/lib/task-bots/sprite-sheet-images";
import { MarkdownLinkContext } from "@/markdown/links/markdown-link-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";

const LIST = "environment.configuration.spriteSheets.list";
const ADD = "environment.configuration.spriteSheets.add";
const SET_DEFAULT = "environment.configuration.spriteSheets.setDefault";
const READ = "environment.configuration.spriteSheets.read";
const TASK_ID = "4f14b1e2-9c3a-4b7d-8e21-7a2c5d6f9b10";
const OTHER_TASK_ID = "9b6f0c1d-2e3f-4a5b-8c7d-6e5f4a3b2c1d";
const ENVIRONMENT_ID = "env-1";
const ARTIFACTS = `/home/someone/.traycer/epics/${TASK_ID}/artifacts`;
const CREW = "Space Crew.avatars-4x4.png";
const CREW_PATH = `${ARTIFACTS}/sprite-sheets/${CREW}`;
const CONTENT = "sheet-bytes";

type AddRequest = RequestOfMethod<HostRpcRegistry, typeof ADD>;
type AddAnswer = ResponseOfMethod<HostRpcRegistry, typeof ADD>;
type SetDefaultRequest = RequestOfMethod<HostRpcRegistry, typeof SET_DEFAULT>;
type ReadRequest = RequestOfMethod<HostRpcRegistry, typeof READ>;

const bound = vi.hoisted(
  (): {
    binding: RealSignInBinding["binding"] | null;
    source: TaskSpriteSheetSource | null;
    canEdit: boolean;
  } => ({ binding: null, source: null, canEdit: true }),
);

/**
 * What the task's file holds at each read, by how many came before it, and
 * what an addition waits for before the computer answers it.
 */
const pace: {
  content: (earlierReads: number) => Promise<string>;
  additionAnswered: Promise<void>;
} = {
  content: () => Promise.resolve(CONTENT),
  additionAnswered: Promise.resolve(),
};

/** A promise and the call that resolves it. */
function gate<T>(): {
  readonly held: Promise<T>;
  readonly release: (value: T) => void;
} {
  let release: (value: T) => void = () => undefined;
  const held = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { held, release };
}
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));
// Where a task's sheets come from, and the person's role in its environment,
// have their own reads; this file needs a task whose computer, environment
// and role are known.
vi.mock(
  "@/components/task-bots/use-task-sprite-sheet-source",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/use-task-sprite-sheet-source")
    >()),
    useTaskSpriteSheetSource: () => bound.source,
  }),
);
vi.mock("@/hooks/environment/use-can-edit-environment", () => ({
  useCanEditEnvironment: vi.fn(() => bound.canEdit),
}));

interface Mounted {
  readonly queryClient: QueryClient;
  readonly signIn: RealSignInBinding;
  readonly added: AddRequest[];
  readonly defaults: SetDefaultRequest[];
  /** The sheets whose image was read from the task's computer. */
  readonly imagesRead: ReadRequest[];
  /** The artifact paths whose file a press asked the task for. */
  readonly filesAsked: string[];
  /** How many times the environment's sheets have been read. */
  readonly listReads: () => number;
  /** The task's computer. */
  readonly client: HostClient<HostRpcRegistry>;
  readonly wrapper: (props: { readonly children: ReactNode }) => ReactNode;
}

/** A task whose reply is drawn, and the way to take the reply down alone. */
interface MountedReply extends Mounted {
  readonly removeReply: () => void;
}

let mounted: Mounted | null = null;

/**
 * Task `TASK_ID`, whose environment holds the sheets `held` and whose
 * computer gives `answer` to an addition. The task shows a file of
 * `byteLength` bytes at every path asked.
 */
async function mountTask(options: {
  readonly held: readonly string[];
  readonly answer: AddAnswer;
  readonly byteLength: number;
}): Promise<Mounted> {
  const signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const added: AddRequest[] = [];
  const defaults: SetDefaultRequest[] = [];
  const filesAsked: string[] = [];
  const imagesRead: ReadRequest[] = [];
  let listReads = 0;
  let fileReads = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "sheet-draft",
    handlers: {
      [LIST]: () => {
        listReads += 1;
        return Promise.resolve({
          outcome: "listed",
          sheets: options.held.map((fileName) => ({
            fileName,
            columns: 4,
            rows: 4,
            sha256: "a".repeat(64),
            byteLength: 10,
          })),
          defaults: { environment: null, tasks: {} },
        });
      },
      [ADD]: async (request) => {
        added.push(request);
        await pace.additionAnswered;
        return options.answer;
      },
      [READ]: (request) => {
        imagesRead.push(request);
        return Promise.resolve({ outcome: "not_found" });
      },
      [SET_DEFAULT]: (request) => {
        defaults.push(request);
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
    [ADD]: { major: 1, minor: 0 },
    [SET_DEFAULT]: { major: 1, minor: 0 },
  });
  const client = spine.createRequester(mockRemoteHostEntry);
  bound.source = {
    client,
    hostId: mockRemoteHostEntry.hostId,
    environmentId: ENVIRONMENT_ID,
    supported: true,
  };
  const file: ProjectedArtifactFile = {
    byteLength: options.byteLength,
    read: async () =>
      new Blob([await pace.content(fileReads++)], { type: "image/png" }),
  };
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <MarkdownLinkContext.Provider
        value={{
          openFileLink: () => true,
          supersedePendingFileLink: () => undefined,
          taskArtifactFiles: {
            taskId: TASK_ID,
            find: (path) => {
              filesAsked.push(path);
              return file;
            },
          },
        }}
      >
        {props.children}
      </MarkdownLinkContext.Provider>
    </QueryClientProvider>
  );
  return {
    queryClient,
    signIn,
    added,
    defaults,
    imagesRead,
    filesAsked,
    listReads: () => listReads,
    client,
    wrapper,
  };
}

/** `markdown` as a reply in the task {@link mountTask} mounts. */
async function renderReply(options: {
  readonly markdown: string;
  readonly held: readonly string[];
  readonly answer: AddAnswer;
  readonly byteLength: number;
}): Promise<MountedReply> {
  const task = await mountTask(options);
  const reply = render(
    <AgentReferenceMarkdown
      isStreaming={false}
      markdown={options.markdown}
      proseSize="compact"
      quotable={false}
      components={null}
    />,
    { wrapper: task.wrapper },
  );
  return { ...task, removeReply: reply.unmount };
}

async function openSheetMenu(action: "Add" | "Replace"): Promise<void> {
  fireEvent.keyDown(
    await screen.findByRole("button", {
      name: `${action} avatar sheet Space Crew`,
    }),
    { key: "Enter" },
  );
  await screen.findAllByRole("menuitem");
}

/** The reply naming the drafted sheet in a link, with its menu open. */
async function openCrewMenu(options: {
  readonly held: readonly string[];
  readonly answer: AddAnswer;
  readonly byteLength: number;
}): Promise<MountedReply> {
  const reply = await renderReply({
    ...options,
    markdown: `I drew [the crew sheet](<${CREW_PATH}>).`,
  });
  const action = options.held.includes(CREW) ? "Replace" : "Add";
  await openSheetMenu(action);
  return reply;
}

/** A mark elsewhere in the app drawn from the drafted sheet's name. */
function CrewMark(props: {
  readonly client: HostClient<HostRpcRegistry>;
}): ReactNode {
  const hosts = useMemo(() => [props.client], [props.client]);
  return useEnvironmentSpriteSheet(ENVIRONMENT_ID, CREW, hosts)?.url ?? null;
}

function choose(name: string): void {
  fireEvent.click(screen.getByRole("menuitem", { name }));
}

const CREW_ADDITION = {
  environmentId: ENVIRONMENT_ID,
  fileName: CREW,
  bytesBase64: btoa(CONTENT),
};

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
  bound.canEdit = true;
  vi.mocked(useCanEditEnvironment).mockReset();
  pace.content = () => Promise.resolve(CONTENT);
  pace.additionAnswered = Promise.resolve();
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
  clearSpriteSheetImages();
  installTranscriptImageBytesBackend(null);
  useAuthStore.getState().setSignedOut();
  resetNegotiatedManifests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("an artifact path in a reply", () => {
  it("is a sheet's chip with its menu only for a sheet's name in this task's sprite-sheets folder", async () => {
    mounted = await renderReply({
      held: [],
      answer: { outcome: "saved" },
      byteLength: CONTENT.length,
      markdown: [
        `A link: [the crew sheet](<${CREW_PATH}>)`,
        `In code: \`${CREW_PATH}\``,
        `Bare: ${ARTIFACTS}/sprite-sheets/robots.avatars-4x2.webp.`,
        `Another folder: ${ARTIFACTS}/designs/robots.avatars-4x2.webp`,
        `No sheet's name: ${ARTIFACTS}/sprite-sheets/robots.webp`,
        `Another task: ${ARTIFACTS.replace(TASK_ID, OTHER_TASK_ID)}/sprite-sheets/robots.avatars-4x2.webp`,
      ].join("\n\n"),
    });

    const menus = await screen.findAllByRole("button", {
      name: /^Add avatar sheet /,
    });
    expect(menus.map((menu) => menu.getAttribute("aria-label"))).toEqual([
      "Add avatar sheet Space Crew",
      "Add avatar sheet Space Crew",
      "Add avatar sheet robots",
    ]);
    expect(
      Array.from(
        document.querySelectorAll('[data-traycer-ref="artifact"]'),
        (chip) => chip.textContent,
      ),
    ).toEqual([
      "the crew sheet",
      "Space Crew",
      "robots",
      "robots.avatars-4x2.webp",
      "robots.webp",
      "robots.avatars-4x2.webp",
    ]);
  });
});

describe("a drafted sheet's menu", () => {
  it("adds the file's bytes under its name, and reads the environment's sheets again", async () => {
    mounted = await openCrewMenu({
      held: [],
      answer: { outcome: "saved" },
      byteLength: CONTENT.length,
    });
    const held = mounted;
    const told = vi.spyOn(toast, "success");

    choose("Add as an avatar sheet");

    await waitFor(() =>
      expect(held.added).toEqual([{ ...CREW_ADDITION, replace: false }]),
    );
    expect(held.filesAsked).toEqual([CREW_PATH]);
    await waitFor(() => expect(held.listReads()).toBe(2));
    expect(told).toHaveBeenCalledWith('Added the avatar sheet "Space Crew".');
    expect(held.defaults).toEqual([]);
  });

  it("names the added sheet for this task's new bots, or for the whole environment's", async () => {
    mounted = await openCrewMenu({
      held: [],
      answer: { outcome: "saved" },
      byteLength: CONTENT.length,
    });
    const held = mounted;

    choose("Add and use for new bots in this task");

    await waitFor(() =>
      expect(held.defaults).toEqual([
        { environmentId: ENVIRONMENT_ID, taskId: TASK_ID, fileName: CREW },
      ]),
    );
    expect(held.added).toEqual([{ ...CREW_ADDITION, replace: false }]);

    fireEvent.keyDown(
      screen.getByRole("button", { name: "Add avatar sheet Space Crew" }),
      { key: "Enter" },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", {
        name: "Add and use for new bots in every task",
      }),
    );

    await waitFor(() =>
      expect(held.defaults.at(1)).toEqual({
        environmentId: ENVIRONMENT_ID,
        taskId: null,
        fileName: CREW,
      }),
    );
  });

  it("offers Replace for a name the environment has, and overwrites only after the confirmation", async () => {
    mounted = await openCrewMenu({
      held: [CREW],
      answer: { outcome: "saved" },
      byteLength: CONTENT.length,
    });
    const held = mounted;
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Replace the avatar sheet"]);

    choose("Replace the avatar sheet");

    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(
      "Bots using this sheet will show the new icons.",
    );
    expect(held.filesAsked).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Replace" }));

    await waitFor(() =>
      expect(held.added).toEqual([{ ...CREW_ADDITION, replace: true }]),
    );
  });

  it("says a sheet of that name is already there when the list was behind, and reads it again", async () => {
    mounted = await openCrewMenu({
      held: [],
      answer: { outcome: "exists" },
      byteLength: CONTENT.length,
    });
    const held = mounted;
    const told = vi.spyOn(toast, "error");

    choose("Add and use for new bots in this task");

    await waitFor(() =>
      expect(told).toHaveBeenCalledWith(
        'There is already an avatar sheet named "Space Crew".',
      ),
    );
    await waitFor(() => expect(held.listReads()).toBe(2));
    // Nothing was added, so nothing is named for new bots.
    expect(held.defaults).toEqual([]);
  });

  it("refuses a file over the size a sheet may be, sending nothing", async () => {
    mounted = await openCrewMenu({
      held: [],
      answer: { outcome: "saved" },
      byteLength: 8 * 1024 * 1024 + 1,
    });
    const held = mounted;
    const told = vi.spyOn(toast, "error");

    choose("Add as an avatar sheet");

    await waitFor(() =>
      expect(told).toHaveBeenCalledWith('"Space Crew" is larger than 8 MB.'),
    );
    expect(held.added).toEqual([]);
  });

  it("re-enables the drafted sheet actions when the environment list recovers in the open menu", async () => {
    const real = await vi.importActual<
      typeof import("@/hooks/environment/use-can-edit-environment")
    >("@/hooks/environment/use-can-edit-environment");
    vi.mocked(useCanEditEnvironment).mockImplementation(
      real.useCanEditEnvironment,
    );
    mounted = await mountTask({
      held: [],
      answer: { outcome: "saved" },
      byteLength: CONTENT.length,
    });
    const auth = mounted.signIn.auth;
    const environments = [
      {
        environmentId: ENVIRONMENT_ID,
        label: "Personal",
        ownerId: "user-a",
        ownerKind: "user" as const,
        roomId: "room-a",
        kind: "personal" as const,
        effectiveRole: "owner" as const,
        hostCount: 1,
        providerHandle: null,
      },
    ];
    const reads = vi
      .spyOn(auth, "listEnvironments")
      .mockResolvedValueOnce({ kind: "no_response" })
      .mockResolvedValue({ kind: "ok", list: { environments } });
    const cloud = auth.environmentCloud();
    vi.spyOn(auth, "environmentCloud").mockReturnValue({
      ...cloud,
      transport: createFakeEnvironmentCloudTransport({
        environments: () => environments,
      }),
    });
    startEnvironmentListClock();
    render(
      <SpriteSheetDraftReference
        taskId={TASK_ID}
        draft={{ fileName: CREW, title: "Space Crew" }}
        file={() => null}
      >
        Sheet
      </SpriteSheetDraftReference>,
      { wrapper: mounted.wrapper },
    );
    await advanceEnvironmentTime(1_000);
    expect(reads).toHaveBeenCalledTimes(1);
    const trigger = () =>
      screen.getByRole("button", { name: "Add avatar sheet Space Crew" });
    const add = () =>
      screen.getByRole("menuitem", { name: "Add as an avatar sheet" });
    fireEvent.keyDown(trigger(), { key: "Enter" });
    expect(add().getAttribute("aria-disabled")).toBe("true");
    // Losing the sheet list removes the open menu without a close event.
    const { queryClient } = mounted;
    const sheetList = queryClient
      .getQueryCache()
      .getAll()
      .find((query) => query.queryKey.includes(LIST));
    if (!sheetList) throw new Error("Expected the task’s sheet list");
    const listed = sheetList.state.data;
    queryClient.setQueryData(sheetList.queryKey, { outcome: "not_served" });
    await advanceEnvironmentTime(1_000);
    expect(
      screen.queryByRole("button", { name: "Add avatar sheet Space Crew" }),
    ).toBeNull();
    queryClient.setQueryData(sheetList.queryKey, listed);
    await advanceEnvironmentTime(30_000);
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(reads).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(trigger(), { key: "Enter" });
    expect(add().getAttribute("aria-disabled")).toBe("true");
    await advanceEnvironmentTime(1_000);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(add().getAttribute("aria-disabled")).not.toBe("true");
  });

  it("is shown, with nothing to press, to a person who cannot change the environment", async () => {
    bound.canEdit = false;
    mounted = await openCrewMenu({
      held: [],
      answer: { outcome: "saved" },
      byteLength: CONTENT.length,
    });

    expect(
      screen
        .getAllByRole("menuitem")
        .map((item) => [item.textContent, item.getAttribute("aria-disabled")]),
    ).toEqual([
      ["Add as an avatar sheet", "true"],
      ["Add and use for new bots in this task", "true"],
      ["Add and use for new bots in every task", "true"],
    ]);
  });

  it("sends nothing for a person who cannot change the environment", async () => {
    bound.canEdit = false;
    mounted = await mountTask({
      held: [],
      answer: { outcome: "saved" },
      byteLength: CONTENT.length,
    });
    const held = mounted;
    let asked = 0;
    const menu = renderHook(
      () =>
        useSpriteSheetDraftMenu({
          taskId: TASK_ID,
          draft: { fileName: CREW, title: "Space Crew" },
          file: () => {
            asked += 1;
            return null;
          },
        }),
      { wrapper: held.wrapper },
    );
    await waitFor(() => expect(menu.result.current?.disabled).toBe(true));

    act(() => menu.result.current?.add(null));

    // The file is asked for at a press that goes on to send.
    expect(asked).toBe(0);
  });

  it("holds an open Replace confirmation back once the task starts moving", async () => {
    mounted = await openCrewMenu({
      held: [CREW],
      answer: { outcome: "saved" },
      byteLength: CONTENT.length,
    });
    const held = mounted;
    choose("Replace the avatar sheet");
    const dialog = await screen.findByRole("dialog");

    act(() => {
      useTaskMoveDialogStore.getState().setFrozenTask(TASK_ID, {
        moveId: "move-1",
        toName: "Another team",
        line: "Moving",
      });
    });

    expect(dialog.textContent).toContain("This task is moving");
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    expect(held.filesAsked).toEqual([]);
  });

  it("has a mark drawing the saved sheet read its image again after the reply is gone", async () => {
    const answered = gate<void>();
    pace.additionAnswered = answered.held;
    const reply = await openCrewMenu({
      held: [],
      answer: { outcome: "saved" },
      byteLength: CONTENT.length,
    });
    mounted = reply;
    const question = { environmentId: ENVIRONMENT_ID, fileName: CREW };
    render(<CrewMark client={reply.client} />, { wrapper: reply.wrapper });
    await waitFor(() => expect(reply.imagesRead).toEqual([question]));
    choose("Add as an avatar sheet");
    await waitFor(() => expect(reply.added).toHaveLength(1));

    reply.removeReply();
    answered.release();

    await waitFor(() => expect(reply.imagesRead).toEqual([question, question]));
  });

  it("reads a second replacement's file only once the first has reached the computer", async () => {
    const first = gate<string>();
    const sentAtEachRead: number[] = [];
    mounted = await renderReply({
      held: [CREW],
      answer: { outcome: "saved" },
      byteLength: CONTENT.length,
      markdown: `A link: [the crew sheet](<${CREW_PATH}>)\n\nIn code: \`${CREW_PATH}\``,
    });
    const held = mounted;
    pace.content = (earlierReads) => {
      sentAtEachRead.push(held.added.length);
      return earlierReads === 0 ? first.held : Promise.resolve("second");
    };
    const menus = await screen.findAllByRole("button", {
      name: "Replace avatar sheet Space Crew",
    });
    for (const menu of menus) {
      fireEvent.keyDown(menu, { key: "Enter" });
      fireEvent.click(
        await screen.findByRole("menuitem", {
          name: "Replace the avatar sheet",
        }),
      );
      fireEvent.click(await screen.findByRole("button", { name: "Replace" }));
    }

    first.release("first");

    await waitFor(() =>
      expect(held.added.map((addition) => atob(addition.bytesBase64))).toEqual([
        "first",
        "second",
      ]),
    );
    expect(sentAtEachRead).toEqual([0, 1]);
  });

  it.each([
    ["the file is read", "Add as an avatar sheet"],
    ["the sheet is saved", "Add and use for new bots in this task"],
  ] as const)(
    "sends nothing more once another account signs in while %s",
    async (_step, choice) => {
      const read = gate<string>();
      const answered = gate<void>();
      const savesFirst = choice !== "Add as an avatar sheet";
      if (savesFirst) pace.additionAnswered = answered.held;
      else pace.content = () => read.held;
      mounted = await openCrewMenu({
        held: [],
        answer: { outcome: "saved" },
        byteLength: CONTENT.length,
      });
      const held = mounted;
      // Hidden from the tree while its own menu is open.
      const menu = screen.getByRole("button", {
        name: "Add avatar sheet Space Crew",
        hidden: true,
      });
      choose(choice);
      await waitFor(() => expect(menu).toHaveProperty("disabled", true));
      if (savesFirst) await waitFor(() => expect(held.added).toHaveLength(1));

      await held.signIn.switchTo("user-b");
      read.release(CONTENT);
      answered.release();

      await waitFor(() => expect(menu).toHaveProperty("disabled", false));
      expect(held.added).toHaveLength(savesFirst ? 1 : 0);
      expect(held.defaults).toEqual([]);
    },
  );
});

/** A file of an artifact page, holding {@link CONTENT}'s size under `sha256`. */
function pageFile(sha256: string): ArtifactManifestEntry {
  return { sha256, byteLength: CONTENT.length, mediaType: "image/png" };
}

const indexPage = { ...pageFile("1".repeat(64)), mediaType: "text/html" };

/** The page's object reader, serving {@link CONTENT} for whichever SHA. */
function contentReader() {
  return vi.fn<ArtifactReadSpan>(() =>
    Promise.resolve({
      bytes: new TextEncoder().encode(CONTENT),
      totalBytes: CONTENT.length,
      mediaType: "image/png",
    }),
  );
}

/** The action on the page previewing the drafted sheet, its image at `sha256`. */
function CrewPreview(props: {
  readonly sha256: string;
  readonly readSpan: ArtifactReadSpan;
}): ReactNode {
  return (
    <SpriteSheetPreviewAction
      taskId={TASK_ID}
      source={{
        treePath: "sprite-sheets/Space Crew",
        entryPath: "index.html",
        manifest: {
          files: {
            "index.html": indexPage,
            [CREW]: pageFile(props.sha256),
          },
        },
        readSpan: props.readSpan,
      }}
    />
  );
}

describe("a drafted sheet's preview page", () => {
  it("reads only the sheet's object, at the press, and adds its bytes", async () => {
    mounted = await mountTask({
      held: [],
      answer: { outcome: "saved" },
      byteLength: CONTENT.length,
    });
    const held = mounted;
    const readSpan = contentReader();
    const imageSha = "2".repeat(64);
    render(<CrewPreview sha256={imageSha} readSpan={readSpan} />, {
      wrapper: held.wrapper,
    });
    await openSheetMenu("Add");
    expect(readSpan).not.toHaveBeenCalled();

    choose("Add as an avatar sheet");

    await waitFor(() =>
      expect(held.added).toEqual([{ ...CREW_ADDITION, replace: false }]),
    );
    expect(
      readSpan.mock.calls.map(([sha256, offset, length]) => [
        sha256,
        offset,
        length,
      ]),
    ).toEqual([[imageSha, 0, CONTENT.length]]);
    expect(held.filesAsked).toEqual([]);
  });

  it("drops an open Replace confirmation once the image changes", async () => {
    mounted = await mountTask({
      held: [CREW],
      answer: { outcome: "saved" },
      byteLength: CONTENT.length,
    });
    const held = mounted;
    const readSpan = contentReader();
    const page = render(
      <CrewPreview sha256={"2".repeat(64)} readSpan={readSpan} />,
      { wrapper: held.wrapper },
    );
    await openSheetMenu("Replace");
    choose("Replace the avatar sheet");
    await screen.findByRole("dialog");

    page.rerender(<CrewPreview sha256={"3".repeat(64)} readSpan={readSpan} />);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(readSpan).not.toHaveBeenCalled();
    expect(held.added).toEqual([]);
  });

  it("offers nothing for two sheets, a page outside the drafts folder, another title's sheet, or a page other than the index", async () => {
    mounted = await mountTask({
      held: [],
      answer: { outcome: "saved" },
      byteLength: CONTENT.length,
    });
    const readSpan = contentReader();
    const image = pageFile("2".repeat(64));
    const rejected: {
      treePath: string;
      entryPath: string;
      files: ArtifactManifest["files"];
    }[] = [
      {
        treePath: "sprite-sheets/robots",
        entryPath: "index.html",
        files: {
          "robots.avatars-4x2.png": image,
          "robots.avatars-4x4.png": image,
        },
      },
      {
        treePath: "designs/robots",
        entryPath: "index.html",
        files: { "robots.avatars-4x2.png": image },
      },
      {
        treePath: "sprite-sheets/machines",
        entryPath: "index.html",
        files: { "robots.avatars-4x2.png": image },
      },
      {
        treePath: "sprite-sheets/aliens",
        entryPath: "notes.html",
        files: {
          "notes.html": indexPage,
          "aliens.avatars-4x2.png": image,
        },
      },
    ];
    render(
      <>
        {rejected.map(({ treePath, entryPath, files }) => (
          <SpriteSheetPreviewAction
            key={treePath}
            taskId={TASK_ID}
            source={{
              treePath,
              entryPath,
              manifest: { files: { "index.html": indexPage, ...files } },
              readSpan,
            }}
          />
        ))}
        <CrewPreview sha256={image.sha256} readSpan={readSpan} />
      </>,
      { wrapper: mounted.wrapper },
    );

    // The valid page beside them shows the sheets have been listed.
    await screen.findByRole("button", {
      name: "Add avatar sheet Space Crew",
    });
    expect(
      screen
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Add avatar sheet Space Crew"]);
  });
});
