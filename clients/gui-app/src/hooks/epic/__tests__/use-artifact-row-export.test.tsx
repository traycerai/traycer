/**
 * A row's Export, as the sidebar and the phone switcher both call it: on a
 * task read through the index lane the row names itself as one explicit pick
 * and the computer plans the export; on any other task the export is the one
 * the row always ran.
 */
import type { ReactNode } from "react";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { openSeededArtifactStore } from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import { epicIndexConfirmationOf } from "@/hooks/epic/use-epic-index-question";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useArtifactRowExport } from "@/hooks/epic/use-artifact-row-export";
import {
  endFrame,
  entryFrame,
  PLAN_EPOCH,
  stampIndexExportStream,
  type FakeIndexExportStreamClient,
} from "@/lib/host/test-support/fake-index-export-stream-client";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const legacy = vi.hoisted(() => ({ inputs: [] as unknown[] }));
const saves = vi.hoisted(() => ({
  blobs: [] as Blob[],
  names: [] as string[],
}));
vi.mock("@/hooks/epic/use-epic-export-artifacts-mutation", () => ({
  useEpicExportArtifacts: () => ({
    isPending: false,
    mutate: (input: unknown) => {
      legacy.inputs.push(input);
    },
  }),
}));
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

function entry(id: string, parentId: string | null) {
  return entryFrame({
    id,
    parentId,
    title: `Spec ${id}`,
    identityGuard: `guard-${id}`,
    authorityEpoch: PLAN_EPOCH,
  });
}

async function mount(artifactId: string) {
  const view = renderHook(() => useArtifactRowExport(EPIC_ID, artifactId), {
    wrapper: Wrapper,
  });
  // The row exports once the index session has a confirmed index.
  const held = renderHook(() => useArtifactIndexSession(), {
    wrapper: Wrapper,
  });
  await waitFor(() => {
    const session = held.result.current;
    expect(
      session === null ? null : epicIndexConfirmationOf(session),
    ).not.toBeNull();
  });
  return view;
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
  saves.blobs.length = 0;
  saves.names.length = 0;
  handle = openSeededArtifactStore(EPIC_ID, [], null);
  stream = stampIndexExportStream(handle, mockLocalHostEntry.hostId);
});

afterEach(() => {
  cleanup();
  handle?.dispose();
  handle = null;
  disposeIndexLaneRig();
});

describe("useArtifactRowExport on the index lane", () => {
  beforeEach(() => {
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
    rig.lane.upsert([entryOf("a-1", { kind: "spec", title: "Spec a-1" })]);
  });

  it("exports one row as its own explicit pick, with no nested rows", async () => {
    stream.servePlan([
      entry("a-1", null),
      endFrame({ entries: 1, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    const view = await mount("a-1");

    view.result.current.mutate({
      artifacts: [{ id: "a-1", title: "Spec a-1" }],
      format: "markdown",
      archive: false,
      archiveTitle: null,
      includeNested: false,
    });

    await waitFor(() => expect(saves.blobs).toHaveLength(1));
    expect(saves.names).toEqual(["Spec a-1.md"]);
    expect(await saves.blobs[0].text()).toBe("Body of a-1");
    expect(stream.plans[0].request).toEqual({
      epicId: EPIC_ID,
      selection: {
        kind: "selection",
        selection: { positions: [], include: ["a-1"], exclude: [] },
        includeNested: false,
      },
    });
    expect(stream.bodies.map((body) => body.identityGuard)).toEqual([
      "guard-a-1",
    ]);
    expect(legacy.inputs).toEqual([]);
  });

  it("exports a row with its nested Markdown as one ZIP in the plan's folders", async () => {
    stream.servePlan([
      entry("a-1", null),
      entry("c-1", "a-1"),
      endFrame({ entries: 2, skipped: 0, authorityEpoch: PLAN_EPOCH }),
    ]);
    const view = await mount("a-1");

    view.result.current.mutate({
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
    stream.serveBodies((body) => body.emitUnavailable("identityChanged", true));
    const view = await mount("a-1");

    view.result.current.mutate({
      artifacts: [{ id: "a-1", title: "Spec a-1" }],
      format: "markdown",
      archive: false,
      archiveTitle: null,
      includeNested: false,
    });

    await waitFor(() => expect(stream.bodies).toHaveLength(1));
    await waitFor(() => expect(view.result.current.isPending).toBe(false));
    expect(saves.blobs).toHaveLength(0);
  });
});

describe("useArtifactRowExport on a task without an index session", () => {
  beforeEach(() => {
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: false });
  });

  it("runs the export the row always ran and opens no stream", () => {
    const view = renderHook(() => useArtifactRowExport(EPIC_ID, "a-1"), {
      wrapper: Wrapper,
    });
    const input = {
      artifacts: [{ id: "a-1", title: "Spec a-1" }],
      format: "pdf" as const,
      archive: true,
      archiveTitle: "Spec a-1",
      includeNested: true,
    };

    view.result.current.mutate(input);

    expect(legacy.inputs).toEqual([input]);
    expect(stream.opened).toEqual([]);
  });
});
