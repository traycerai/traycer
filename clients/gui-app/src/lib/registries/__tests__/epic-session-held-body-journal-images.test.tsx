import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Editor } from "@tiptap/core";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import * as Y from "yjs";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { poolHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { artifactImageFinishResponseFixtures } from "@traycer/protocol/host/epic/unary-schemas";
import type { FetchArtifactAttachmentRequest } from "@traycer/protocol/host/epic/artifact-attachment";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import { createAppQueryClient } from "@/lib/query-client";
import {
  endProcess,
  holdInstalls,
  installHeldBodyJournalSuiteHooks,
  nextName,
  suite,
} from "@/lib/registries/test-support/held-body-journal-suite";
import {
  FIRST_ACCOUNT,
  startWorld,
  type World,
  type WorldOptions,
} from "@/lib/registries/test-support/held-body-worlds";

const notify = vi.hoisted(() => vi.fn<(message: unknown) => void>());

vi.mock("@/lib/reportable-error-toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/reportable-error-toast")>()),
  reportableErrorToast: notify,
}));

const HASH = "b".repeat(64);
const SRC = `images/${HASH}.png`;
const MESSAGE = "Couldn't add the image to this artifact.";
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

installHeldBodyJournalSuiteHooks();
beforeEach(() => notify.mockClear());

interface ImageServer {
  readonly hasBytes: boolean;
  readonly attachmentMinor: number;
  readonly rejectCommit: boolean;
  readonly parkRetry?: boolean;
}

function imageTransport(options: ImageServer) {
  let rejectCommit = options.rejectCommit;
  let retryStarted = false;
  let releaseRetry: (() => void) | null = null;
  const fetches: FetchArtifactAttachmentRequest[] = [];
  const events: string[] = [];
  const buildHostClients: NonNullable<
    WorldOptions["buildHostClients"]
  > = async () => {
    const { recordNegotiatedHostManifest } =
      await import("@traycer-clients/shared/host-transport/negotiated-manifest-registry");
    const computer = { ...mockLocalHostEntry, hostId: "host-a" };
    const pool = poolHostDirectoryEntry("wss://pool.example.invalid/rpc");
    if (pool === null) throw new Error("expected a pool entry");
    for (const { hostId } of [computer, pool]) {
      recordNegotiatedHostManifest(hostId, {
        "epic.prepareArtifactImage": { major: 1, minor: 0 },
        "epic.finishArtifactImage": { major: 1, minor: 0 },
        "epic.fetchArtifactAttachment": {
          major: 1,
          minor: options.attachmentMinor,
        },
      });
    }
    const client = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(createAppQueryClient()),
      findHostById: (hostId) =>
        [computer, pool].find((entry) => entry.hostId === hostId) ?? null,
      schedulingPolicy: hostRpcSchedulingPolicy,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "journal-image-request",
        handlers: {
          "epic.prepareArtifactImage": () => {
            events.push("prepare");
            return {
              ok: true,
              operationId: `image-${String(events.length)}`,
              attachmentHash: HASH,
              mediaType: "image/png",
              src: SRC,
            };
          },
          "epic.finishArtifactImage": (request) => {
            if (!request.commit) {
              events.push("abort");
              return artifactImageFinishResponseFixtures.abort.aborted;
            }
            if (rejectCommit) {
              if (options.parkRetry === true && retryStarted) {
                events.push("parked");
                return new Promise((_resolve, reject) => {
                  releaseRetry = () => {
                    rejectCommit = false;
                    events.push("departed");
                    reject(new Error("the serving server left"));
                  };
                });
              }
              retryStarted = true;
              events.push("read-only");
              const error = HostRpcError.fromWireEnvelope(
                { code: "E_EPIC_READ_ONLY", message: "The task is read-only." },
                "journal-image-commit",
                "epic.finishArtifactImage",
              );
              markTargetAnswer(error);
              throw error;
            }
            events.push("committed");
            return artifactImageFinishResponseFixtures.commit.committed;
          },
          "epic.fetchArtifactAttachment": (request) => {
            fetches.push(request);
            return options.hasBytes
              ? { ok: true, bytesBase64: PNG, mediaType: "image/png" }
              : { ok: false, reason: "missing" };
          },
        },
      }),
    });
    client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "synthetic",
        identity: {
          userId: FIRST_ACCOUNT,
          username: FIRST_ACCOUNT,
          providerHandle: null,
        },
      }),
    );
    const clients = new Map([
      [computer.hostId, client.createRequester(computer)],
      [pool.hostId, client.createRequester(pool)],
    ]);
    return (hostId) => clients.get(hostId) ?? null;
  };
  return {
    buildHostClients,
    events,
    fetches,
    allowCommit: () => {
      rejectCommit = false;
    },
    releaseRetry: () => releaseRetry?.(),
  };
}

function bodyOf(world: World): Y.XmlFragment {
  const fragment = world
    .peekHandle()
    ?.store.getState()
    .getArtifactFragment(world.artifactId);
  if (fragment === null || fragment === undefined)
    throw new Error("expected the mounted body");
  return fragment;
}

async function pasteWhileOwed(world: World): Promise<void> {
  const { buildArtifactExtensions, deriveCollabUser } =
    await import("@/editor-core");
  const { useArtifactImagePaste } =
    await import("@/hooks/artifacts/use-artifact-image-paste");
  const { RunnerHostProvider } =
    await import("@/providers/runner-host-provider");
  const handle = world.peekHandle();
  const fragment = bodyOf(world);
  const awareness = handle?.store
    .getState()
    .getArtifactBodyAwareness(world.artifactId);
  if (
    handle === null ||
    fragment.doc === null ||
    awareness === null ||
    awareness === undefined
  )
    throw new Error("expected a collaborative editor binding");
  const {
    EpicSessionContext,
    EpicSessionHostClientContext,
    getEpicSessionHandleHostClient,
  } = world.registry;
  const editor = new Editor({
    editable: true,
    extensions: buildArtifactExtensions({
      doc: fragment.doc,
      fragment,
      awareness,
      user: deriveCollabUser({
        userName: "Person",
        email: "p@example.invalid",
      }),
      onCommentShortcut: null,
      placeholderText: "Start writing…",
      titlePlaceholderText: "Untitled",
    }),
  });
  onTestFinished(() => editor.destroy());

  function PasteSurface() {
    const { paste } = useArtifactImagePaste(
      editor,
      world.epicId,
      world.artifactId,
      {
        canInsert: () => true,
        subscribe: () => () => undefined,
      },
    );
    return (
      <div
        data-testid="image-paste"
        data-pending={paste.isIngestingImages}
        onPaste={paste.onPaste}
      />
    );
  }
  const view = render(
    <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
      <QueryClientProvider client={createAppQueryClient()}>
        <EpicSessionContext.Provider value={handle}>
          <EpicSessionHostClientContext.Provider
            value={getEpicSessionHandleHostClient(handle)}
          >
            <PasteSurface />
          </EpicSessionHostClientContext.Provider>
        </EpicSessionContext.Provider>
      </QueryClientProvider>
    </RunnerHostProvider>,
  );
  editor.commands.setTextSelection(editor.state.doc.resolve(1).end());
  const file = new File(
    [Uint8Array.from(atob(PNG), (byte) => byte.charCodeAt(0))],
    "shot.png",
    {
      type: "image/png",
    },
  );
  const target = view.container.querySelector('[data-testid="image-paste"]');
  if (!(target instanceof HTMLElement))
    throw new Error("expected the paste surface");
  fireEvent.paste(target, {
    clipboardData: {
      files: [file],
      types: ["Files"],
      items: [{ kind: "file", type: file.type, getAsFile: () => file }],
      getData: () => "",
    },
  });
  await waitFor(() => expect(target.dataset.pending).toBe("true"));
  await waitFor(() => expect(target.dataset.pending).toBe("false"));
  expect(fragment.toJSON()).toContain(SRC);
  await world.rig.drive();
  expect(world.rig.poolDelivery()).toMatchObject({
    inFlight: true,
    owed: true,
  });
  await waitFor(async () =>
    expect((await journalKeys()).length).toBeGreaterThan(0),
  );
}

describe("images in the kept body after an app restart", () => {
  it.each([
    {
      title: "definitely missing bytes",
      hasBytes: false,
      attachmentMinor: 1,
      kept: false,
    },
    {
      title: "bytes retained by the server",
      hasBytes: true,
      attachmentMinor: 1,
      kept: true,
    },
    {
      title: "an inconclusive answer from a 1.0 server",
      hasBytes: false,
      attachmentMinor: 0,
      kept: true,
    },
  ])(
    "restores a pasted image with $title",
    async ({ hasBytes, attachmentMinor, kept }) => {
      const name = nextName();
      const before = imageTransport({
        hasBytes: false,
        attachmentMinor: 1,
        rejectCommit: true,
      });
      const first = await startWorld({
        name,
        userId: FIRST_ACCOUNT,
        buildHostClients: before.buildHostClients,
      });
      await pasteWhileOwed(first);
      expect(before.events).toEqual([
        "prepare",
        "read-only",
        "prepare",
        "read-only",
      ]);
      expect(notify).not.toHaveBeenCalled();
      endProcess();

      const after = imageTransport({
        hasBytes,
        attachmentMinor,
        rejectCommit: false,
      });
      const second = await startWorld({
        name,
        userId: FIRST_ACCOUNT,
        buildHostClients: after.buildHostClients,
      });
      await waitFor(async () => {
        await second.rig.drive();
        expect(bodyOf(second).toJSON().includes(SRC)).toBe(kept);
        if (!kept) expect(notify).toHaveBeenCalledTimes(1);
      });

      expect(after.fetches).toEqual([
        { epicId: second.epicId, artifactId: second.artifactId, hash: HASH },
      ]);
      await second.rig.poolAnswers(undefined, undefined);
      if (second.rig.poolDelivery().owed)
        await second.rig.poolAnswers(undefined, undefined);
      await waitFor(async () => expect(await journalKeys()).toEqual([]));
      const saved = new Y.Doc();
      onTestFinished(() => saved.destroy());
      Y.applyUpdate(saved, second.rig.poolSavedUpdate());
      expect(
        saved
          .getXmlFragment(artifactBodyFragmentName(second.artifactId))
          .toJSON()
          .includes(SRC),
      ).toBe(kept);
      expect(
        saved
          .getXmlFragment(artifactBodyFragmentName(second.artifactId))
          .toJSON(),
      ).toContain("published words");
      expect(after.events).toEqual([]);
      expect(notify.mock.calls.map(([message]) => message)).toEqual(
        kept ? [] : [MESSAGE],
      );
    },
    20_000,
  );
});

describe("an owed image while held body edits are retaken in one process", () => {
  it("keeps an image owed by the receiving window while a prior writer's edit is given back and retaken", async () => {
    const name = nextName();
    const earlier = imageTransport({
      hasBytes: false,
      attachmentMinor: 1,
      rejectCommit: true,
    });
    const first = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      buildHostClients: earlier.buildHostClients,
    });
    await pasteWhileOwed(first);
    const firstKeys = await journalKeys();
    const firstWriters = new Set(firstKeys.map((key) => key[3]));
    const firstRecords = new Set(firstKeys.map((key) => key[4]));
    const firstLocks = suite.locks.heldNames();
    expect(firstLocks.length).toBeGreaterThan(0);

    const transport = imageTransport({
      hasBytes: false,
      attachmentMinor: 1,
      rejectCommit: true,
      parkRetry: true,
    });
    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      buildHostClients: transport.buildHostClients,
      tapWorkerFatals: true,
    });
    await pasteWhileOwed(second);
    await waitFor(() => expect(transport.events).toContain("parked"));
    const fetchesBeforeRetake = transport.fetches.length;
    const installs = holdInstalls(second);

    suite.locks.release(firstLocks);
    const secondWriter = (await journalKeys())
      .map((key) => key[3])
      .find((writer) => !firstWriters.has(writer));
    if (secondWriter === undefined)
      throw new Error("expected the second writer");
    await waitFor(async () => {
      const keys = await journalKeys();
      const retaken = new Set(
        keys.filter((key) => key[3] === secondWriter).map((key) => key[4]),
      );
      expect([...firstRecords].every((record) => retaken.has(record))).toBe(
        true,
      );
    });
    await second.rig.drive();

    const sessionsBefore = second.rig.transportSpy.sessions.length;
    const fatal = second.rig.workerFatals.at(-1);
    if (fatal === undefined) throw new Error("expected the window's worker");
    act(() => fatal());
    act(() => second.retryTask());
    await second.rig.replacementPoolSeeds(
      sessionsBefore,
      ["published words"],
      undefined,
    );
    installs();

    await waitFor(async () => {
      await second.rig.drive();
      expect(bodyOf(second).toJSON()).toContain(SRC);
    });
    expect(notify).not.toHaveBeenCalled();

    transport.releaseRetry();
    await waitFor(async () => {
      await second.rig.drive();
      expect(
        transport.events.filter((event) => event === "committed"),
      ).toHaveLength(1);
    });
    expect(transport.fetches).toHaveLength(fetchesBeforeRetake);
    expect(bodyOf(second).toJSON()).toContain(SRC);
    expect(notify).not.toHaveBeenCalled();
  }, 20_000);
});
