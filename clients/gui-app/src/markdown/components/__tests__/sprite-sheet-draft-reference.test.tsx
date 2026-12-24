/**
 * A sheet an agent drafted, named in a reply: its chip through the REAL
 * render path (`AgentReferenceMarkdown` over `TraycerMarkdown`), and the menu
 * beside it against a computer that keeps the environment's sheets.
 */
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
import { AgentReferenceMarkdown } from "@/components/chat/segments/agent-reference-markdown";
import type { TaskSpriteSheetSource } from "@/components/task-bots/use-task-sprite-sheet-source";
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
import { clearSpriteSheetImages } from "@/lib/task-bots/sprite-sheet-images";
import { MarkdownLinkContext } from "@/markdown/links/markdown-link-context";
import { useAuthStore } from "@/stores/auth/auth-store";

const LIST = "environment.configuration.spriteSheets.list";
const ADD = "environment.configuration.spriteSheets.add";
const SET_DEFAULT = "environment.configuration.spriteSheets.setDefault";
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

const bound = vi.hoisted(
  (): {
    binding: RealSignInBinding["binding"] | null;
    source: TaskSpriteSheetSource | null;
    canEdit: boolean;
    readHosts: readonly never[];
  } => ({ binding: null, source: null, canEdit: true, readHosts: [] }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));
// Where a task's sheets come from, and the person's role in its environment,
// have their own reads; this file needs a task whose computer, environment
// and role are known.
vi.mock("@/components/task-bots/use-task-sprite-sheet-source", () => ({
  useTaskSpriteSheetSource: () => bound.source,
}));
vi.mock("@/hooks/environment/use-sprite-sheet-read-hosts", () => ({
  useSpriteSheetReadHosts: () => bound.readHosts,
}));
vi.mock("@/hooks/environment/use-can-edit-environment", () => ({
  useCanEditEnvironment: () => bound.canEdit,
}));

interface Mounted {
  readonly signIn: RealSignInBinding;
  readonly added: AddRequest[];
  readonly defaults: SetDefaultRequest[];
  /** The artifact paths whose file a press asked the task for. */
  readonly filesAsked: string[];
  /** How many times the environment's sheets have been read. */
  readonly listReads: () => number;
}

let mounted: Mounted | null = null;

/**
 * `markdown` as a reply in task `TASK_ID`, whose environment holds the sheets
 * `held` and whose computer gives `answer` to an addition. The task shows a
 * file of `byteLength` bytes at every path asked.
 */
async function renderReply(options: {
  readonly markdown: string;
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
  let listReads = 0;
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
      [ADD]: (request) => {
        added.push(request);
        return Promise.resolve(options.answer);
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
  bound.source = {
    client: spine.createRequester(mockRemoteHostEntry),
    hostId: mockRemoteHostEntry.hostId,
    environmentId: ENVIRONMENT_ID,
    supported: true,
  };
  const file: ProjectedArtifactFile = {
    byteLength: options.byteLength,
    read: () => Promise.resolve(new Blob([CONTENT], { type: "image/png" })),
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
  render(
    <AgentReferenceMarkdown
      isStreaming={false}
      markdown={options.markdown}
      proseSize="compact"
      quotable={false}
      components={null}
    />,
    { wrapper },
  );
  return {
    signIn,
    added,
    defaults,
    filesAsked,
    listReads: () => listReads,
  };
}

/** The reply naming the drafted sheet in a link, with its menu open. */
async function openCrewMenu(options: {
  readonly held: readonly string[];
  readonly answer: AddAnswer;
  readonly byteLength: number;
}): Promise<Mounted> {
  const reply = await renderReply({
    ...options,
    markdown: `I drew [the crew sheet](<${CREW_PATH}>).`,
  });
  const action = options.held.includes(CREW) ? "Replace" : "Add";
  fireEvent.keyDown(
    await screen.findByRole("button", {
      name: `${action} avatar sheet Space Crew`,
    }),
    { key: "Enter" },
  );
  await screen.findAllByRole("menuitem");
  return reply;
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
});
