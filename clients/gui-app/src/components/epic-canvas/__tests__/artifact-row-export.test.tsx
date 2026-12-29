/**
 * A row's Export, as the sidebar and the phone switcher both draw it: on a
 * task read through the index lane the row names itself as one explicit pick
 * and the computer plans the export; on any other task the export is the one
 * the row always ran. Exactly one of the two exporters is mounted, and the
 * other's hook is never called.
 */
import { useEffect, type ReactNode } from "react";
import {
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  ArtifactRowExport,
  type ArtifactRowExportAction,
} from "@/components/epic-canvas/artifact-row-export";
import { openSeededArtifactStore } from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import { epicIndexConfirmationOf } from "@/hooks/epic/use-epic-index-question";
import {
  endFrame,
  entryFrame,
  PLAN_EPOCH,
  stampIndexExportStream,
  type FakeIndexExportStreamClient,
} from "@/lib/host/test-support/fake-index-export-stream-client";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  ArtifactIndexDisplaySessionContext,
  ArtifactIndexSessionContext,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const legacy = vi.hoisted(() => ({
  inputs: [] as unknown[],
  active: 0,
  renders: 0,
}));
const indexed = vi.hoisted(() => ({ active: 0 }));
const saves = vi.hoisted(() => ({
  blobs: [] as Blob[],
  names: [] as string[],
}));
vi.mock("@/hooks/epic/use-epic-export-artifacts-mutation", async () => {
  const { useEffect: useMountEffect } = await import("react");
  return {
    useEpicExportArtifacts: () => {
      legacy.renders += 1;
      useMountEffect(() => {
        legacy.active += 1;
        return () => {
          legacy.active -= 1;
        };
      }, []);
      return {
        isPending: false,
        mutate: (input: unknown) => {
          legacy.inputs.push(input);
        },
      };
    },
  };
});
vi.mock("@/hooks/epic/use-index-artifact-export", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("@/hooks/epic/use-index-artifact-export")
    >();
  const { useEffect: useMountEffect } = await import("react");
  return {
    ...original,
    useIndexArtifactExport: (session: ArtifactIndexSession) => {
      useMountEffect(() => {
        indexed.active += 1;
        return () => {
          indexed.active -= 1;
        };
      }, []);
      return original.useIndexArtifactExport(session);
    },
  };
});
vi.mock("@/lib/files/save-blob-to-disk", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/lib/files/save-blob-to-disk")>();
  return {
    ...original,
    saveBlobToDiskWithAdmission: (blob: Blob, name: string) => {
      saves.blobs.push(blob);
      saves.names.push(name);
      return Promise.resolve({ name, path: null });
    },
  };
});
vi.mock("@/lib/files/saved-file-toast", () => ({
  toastSavedFile: () => undefined,
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

const EPIC_ID = "epic-row-export";
const TAB_ID = "tab-row-export";

let rig: IndexLaneRig;
let handle: OpenedStoreForTest | null = null;
let stream: FakeIndexExportStreamClient;

/** The action the row hands its child, kept for the test to press. */
const probe: { action: ArtifactRowExportAction | null } = { action: null };

function ActionProbe(props: { readonly action: ArtifactRowExportAction }) {
  const { action } = props;
  useEffect(() => {
    probe.action = action;
    return () => {
      probe.action = null;
    };
  }, [action]);
  return (
    <output data-testid="row-export" data-pending={String(action.isPending)} />
  );
}

function Row(props: { readonly artifactId: string }) {
  return (
    <ArtifactRowExport epicId={EPIC_ID} artifactId={props.artifactId}>
      {(action) => <ActionProbe action={action} />}
    </ArtifactRowExport>
  );
}

function Wrapper(props: { readonly children: ReactNode }) {
  if (handle === null) throw new Error("no store");
  return (
    <rig.Wrapper>
      <EpicSessionContext.Provider value={handle}>
        {props.children}
      </EpicSessionContext.Provider>
    </rig.Wrapper>
  );
}

function pressable(): ArtifactRowExportAction {
  if (probe.action === null) throw new Error("the row has no export action");
  return probe.action;
}

function entry(id: string, parentId: string | null) {
  return entryFrame({
    id,
    parentId,
    title: `Spec ${id}`,
    authorityEpoch: PLAN_EPOCH,
  });
}

/** The row's index session, once the task has a confirmed index. */
async function confirmedSession(): Promise<ArtifactIndexSession> {
  const held = renderHook(() => useArtifactIndexSession(), {
    wrapper: Wrapper,
  });
  await waitFor(() => {
    const session = held.result.current;
    expect(
      session === null ? null : epicIndexConfirmationOf(session),
    ).not.toBeNull();
  });
  if (held.result.current === null) throw new Error("no index session");
  return held.result.current;
}

const pinReleases: Array<() => void> = [];

/** Holds `artifactId`'s row pin, as a mounted row menu does, once its answer is live. */
async function holdConfirmedPin(
  session: ArtifactIndexSession,
  artifactId: string,
): Promise<void> {
  pinReleases.push(session.acquirePin(artifactId, "row"));
  const outcome = await session.awaitPinAnswer(artifactId, "row", null);
  expect(outcome.state).toBe("live");
}

async function savedFiles(): Promise<Record<string, string>> {
  await waitFor(() => expect(saves.blobs).toHaveLength(1));
  const bytes = unzipSync(new Uint8Array(await saves.blobs[0].arrayBuffer()));
  return Object.fromEntries(
    Object.entries(bytes).map(([path, content]) => [
      path,
      new TextDecoder().decode(content),
    ]),
  );
}

beforeEach(() => {
  legacy.inputs.length = 0;
  legacy.active = 0;
  legacy.renders = 0;
  indexed.active = 0;
  probe.action = null;
  saves.blobs.length = 0;
  saves.names.length = 0;
  handle = openSeededArtifactStore(EPIC_ID, [], null);
  stream = stampIndexExportStream(handle, mockLocalHostEntry.hostId);
});

afterEach(() => {
  for (const release of pinReleases.splice(0)) release();
  cleanup();
  handle?.dispose();
  handle = null;
  disposeIndexLaneRig();
});

describe("ArtifactRowExport on the index lane", () => {
  beforeEach(() => {
    rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
    rig.lane.upsert([entryOf("a-1", { kind: "spec", title: "Spec a-1" })]);
  });

  it("exports one row with the title and selection from the host plan", async () => {
    stream.servePlan([
      entry("a-1", null),
      endFrame({ entries: 1, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    const session = await confirmedSession();
    await holdConfirmedPin(session, "a-1");
    render(<Row artifactId="a-1" />, { wrapper: Wrapper });

    pressable().mutate({
      artifacts: [{ id: "a-1", title: "Spec a-1" }],
      format: "markdown",
      archive: false,
      archiveTitle: null,
      includeNested: false,
    });

    await waitFor(() => expect(saves.blobs).toHaveLength(1));
    expect(saves.names).toEqual(["Spec a-1.md"]);
    expect(await saves.blobs[0].text()).toBe("Body of a-1");
    expect(stream.plans.map((plan) => plan.request.selection)).toEqual([
      {
        kind: "selection",
        selection: { positions: [], include: ["a-1"], exclude: [] },
        includeNested: false,
      },
    ]);
    expect(stream.bodies.map((body) => body.request)).toEqual([
      {
        epicId: EPIC_ID,
        artifactId: "a-1",
        authorityEpoch: session.store.getState().authorityEpoch,
        identityGuard: null,
      },
    ]);
    expect(legacy.inputs).toEqual([]);
  });

  it("exports a row with its nested Markdown as one ZIP in the plan's folders", async () => {
    stream.servePlan([
      entry("a-1", null),
      entry("c-1", "a-1"),
      endFrame({ entries: 2, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    await holdConfirmedPin(await confirmedSession(), "a-1");
    render(<Row artifactId="a-1" />, { wrapper: Wrapper });

    pressable().mutate({
      artifacts: [{ id: "a-1", title: "Spec a-1" }],
      format: "markdown",
      archive: true,
      archiveTitle: "Spec a-1",
      includeNested: true,
    });

    expect(await savedFiles()).toEqual({
      "Spec a-1/Spec a-1.md": "Body of a-1",
      "Spec a-1/Spec c-1.md": "Body of c-1",
    });
    expect(stream.plans[0].request.selection).toEqual({
      kind: "selection",
      selection: { positions: [], include: ["a-1"], exclude: [] },
      includeNested: true,
    });
  });

  it("saves nothing when the one row's body cannot be read", async () => {
    stream.servePlan([
      entry("a-1", null),
      endFrame({ entries: 1, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    stream.serveBodies((body) =>
      body.emitUnavailable("artifactNotFound", true),
    );
    const session = await confirmedSession();
    await holdConfirmedPin(session, "a-1");
    render(<Row artifactId="a-1" />, { wrapper: Wrapper });

    pressable().mutate({
      artifacts: [{ id: "a-1", title: "Spec a-1" }],
      format: "markdown",
      archive: false,
      archiveTitle: null,
      includeNested: false,
    });

    await waitFor(() => expect(stream.bodies).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByTestId("row-export").dataset.pending).toBe("false"),
    );
    expect(saves.blobs).toHaveLength(0);
  });

  it("mounts only the indexed exporter, and leaves the legacy hook uncalled", async () => {
    await confirmedSession();
    render(<Row artifactId="a-1" />, { wrapper: Wrapper });

    expect(indexed.active).toBe(1);
    expect(legacy.active).toBe(0);
    expect(legacy.renders).toBe(0);
  });
});

describe("ArtifactRowExport on a task without an index session", () => {
  it("runs the export the row always ran, with no query client and no stream", () => {
    render(<Row artifactId="a-1" />);
    const input = {
      artifacts: [{ id: "a-1", title: "Spec a-1" }],
      format: "pdf" as const,
      archive: true,
      archiveTitle: "Spec a-1",
      includeNested: true,
    };

    pressable().mutate(input);

    expect(legacy.inputs).toEqual([input]);
    expect(legacy.active).toBe(1);
    expect(indexed.active).toBe(0);
    expect(stream.opened).toEqual([]);
  });
});

describe("ArtifactRowExport entering and leaving index mode", () => {
  beforeEach(() => {
    rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
    rig.lane.upsert([entryOf("a-1", { kind: "spec", title: "Spec a-1" })]);
  });

  it("keeps one exporter mounted across each change, and never calls the other's hook while it is active", async () => {
    const session = await confirmedSession();
    function Tree(props: { readonly session: ArtifactIndexSession | null }) {
      return (
        <ArtifactIndexDisplaySessionContext.Provider value={props.session}>
          <ArtifactIndexSessionContext.Provider value={props.session}>
            <Row artifactId="a-1" />
          </ArtifactIndexSessionContext.Provider>
        </ArtifactIndexDisplaySessionContext.Provider>
      );
    }
    const view = render(<Tree session={session} />, { wrapper: Wrapper });
    expect([indexed.active, legacy.active, legacy.renders]).toEqual([1, 0, 0]);

    view.rerender(<Tree session={null} />);
    expect([indexed.active, legacy.active]).toEqual([0, 1]);
    const legacyRenders = legacy.renders;
    expect(legacyRenders).toBeGreaterThan(0);

    view.rerender(<Tree session={session} />);
    expect([indexed.active, legacy.active]).toEqual([1, 0]);
    expect(legacy.renders).toBe(legacyRenders);

    view.rerender(<Tree session={null} />);
    expect([indexed.active, legacy.active]).toEqual([0, 1]);
  });
});
