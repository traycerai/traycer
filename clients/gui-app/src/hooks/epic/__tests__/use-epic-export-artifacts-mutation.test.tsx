import { toastSavedFile } from "@/lib/files/saved-file-toast";
import { useAuthStore } from "@/stores/auth/auth-store";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { createElement } from "react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import * as Y from "yjs";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/lib/logger", async (original) => {
  const actual = await original<typeof import("@/lib/logger")>();
  return {
    ...actual,
    appLogger: { ...actual.appLogger, errorSummary: vi.fn() },
  };
});

vi.mock("@/lib/runner-error-toast", () => ({
  toastFromRunnerError: vi.fn(),
}));

vi.mock("@/lib/files/saved-file-toast", () => ({
  toastSavedFile: vi.fn(),
}));

const track = vi.hoisted(() => vi.fn());

vi.mock("@/lib/analytics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/analytics")>();
  return {
    ...actual,
    Analytics: { getInstance: () => ({ track }) },
  };
});

const acquireResidentArtifactBodyLease = vi.hoisted(() => vi.fn());
const getArtifactFragment = vi.hoisted(() => vi.fn());
const createArtifactExport = vi.hoisted(() => vi.fn());
const serializeArtifactMarkdown = vi.hoisted(() => vi.fn());
// The export refusal gate reads this straight from the store, before any
// lease is taken - an id absent here (the common case: export often runs
// before this session has resolved the record) must not throw, only one
// whose KIND is known and non-Markdown must.
const artifactRecords = vi.hoisted(() => ({
  current: {} as Record<
    string,
    { readonly kind: string; readonly title: string }
  >,
}));
const artifactTree = vi.hoisted(() => ({
  current: {
    rootIds: [] as string[],
    childrenByParent: {},
    nodeById: {},
  },
}));

vi.mock("@/lib/artifacts/artifact-export", () => ({
  createArtifactExport,
  serializeArtifactMarkdown,
}));

const saveBlobToDiskWithAdmission = vi.hoisted(() =>
  vi.fn<
    typeof import("@/lib/files/save-blob-to-disk").saveBlobToDiskWithAdmission
  >(),
);
const pauseReason = vi.hoisted(() => ({ current: null as string | null }));

vi.mock("@/lib/files/save-blob-to-disk", () => ({
  saveBlobToDiskWithAdmission,
  openSavedFile: vi.fn(),
  hasSeparateDownloadRoute: () => false,
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  useOpenEpicHandle: () => ({
    store: {
      subscribe: () => () => undefined,
      getState: () => ({
        artifactRecordMode: WHOLE_LIST_MODE,
        snapshotLoaded: true,
        poolTaskStatus: null,
        writeSessionEnded: false,
        accessLost: false,
        epicDeleted: null,
        acquireResidentArtifactBodyLease,
        getArtifactFragment,
        artifacts: { byId: artifactRecords.current },
        tree: artifactTree.current,
        durabilityPauseReason: pauseReason.current,
      }),
    },
  }),
}));

import { toast } from "sonner";
import { AnalyticsEvent } from "@/lib/analytics";
import { useEpicRecoveryExportArtifacts } from "@/hooks/epic/use-epic-export-artifacts-mutation";

function makeWrapper(): ({ children }: { children: ReactNode }) => ReactNode {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  return ({ children }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

describe("useEpicRecoveryExportArtifacts", () => {
  beforeEach(() => {
    artifactRecords.current = {};
    pauseReason.current = null;
    vi.mocked(toast.warning).mockReset();
    vi.mocked(toastSavedFile).mockClear();
    artifactTree.current = { rootIds: [], childrenByParent: {}, nodeById: {} };
    saveBlobToDiskWithAdmission.mockReset();
    saveBlobToDiskWithAdmission.mockResolvedValue(null);
    track.mockReset();
    acquireResidentArtifactBodyLease.mockReset();
    getArtifactFragment.mockReset();
    createArtifactExport.mockReset();
    serializeArtifactMarkdown.mockReset();
    serializeArtifactMarkdown.mockReturnValue("# body");
    acquireResidentArtifactBodyLease.mockImplementation(() => ({
      release: vi.fn(),
      resident: Promise.resolve(),
    }));
    getArtifactFragment.mockReturnValue(new Y.Doc().getXmlFragment("body"));
    createArtifactExport.mockResolvedValue({
      blob: new Blob(["export"]),
      suggestedName: "export.md",
    });
  });

  it("rejects an empty artifact selection with the export validation error", async () => {
    const { result } = renderHook(() => useEpicRecoveryExportArtifacts(), {
      wrapper: makeWrapper(),
    });

    await expect(
      result.current.mutateAsync({
        artifacts: [],
        format: "markdown",
        archive: true,
        archiveTitle: null,
        includeNested: false,
      }),
    ).rejects.toThrow("Select at least one artifact to export.");
  });

  it("surfaces the loading copy and releases an unavailable body", async () => {
    const release = vi.fn();
    // Residency SETTLES and the fragment is still absent: the artifact has no
    // body this client can materialize at all, which is the case that must
    // still fail fast with the loading copy rather than park the export.
    acquireResidentArtifactBodyLease.mockImplementation(() => ({
      release,
      resident: Promise.resolve(),
    }));
    getArtifactFragment.mockReturnValue(null);
    const { result } = renderHook(() => useEpicRecoveryExportArtifacts(), {
      wrapper: makeWrapper(),
    });

    await expect(
      result.current.mutateAsync({
        artifacts: [{ id: "artifact-a", title: "Design" }],
        format: "markdown",
        archive: false,
        archiveTitle: null,
        includeNested: false,
      }),
    ).rejects.toThrow("“Design” is still loading.");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("takes artifact body leases sequentially and releases the first on a second failure", async () => {
    const firstFragment = new Y.Doc().getXmlFragment("first");
    const events: string[] = [];
    const firstRelease = vi.fn(() => {
      events.push("release:artifact-a");
    });
    const secondRelease = vi.fn(() => {
      events.push("release:artifact-b");
    });
    acquireResidentArtifactBodyLease.mockImplementation(
      (artifactId: string) => {
        events.push(`acquire:${artifactId}`);
        return {
          release: events.length === 1 ? firstRelease : secondRelease,
          resident: Promise.resolve(),
        };
      },
    );
    getArtifactFragment.mockImplementation((artifactId: string) => {
      events.push(`fragment:${artifactId}`);
      return artifactId === "artifact-a" ? firstFragment : null;
    });
    const { result } = renderHook(() => useEpicRecoveryExportArtifacts(), {
      wrapper: makeWrapper(),
    });

    await expect(
      result.current.mutateAsync({
        artifacts: [
          { id: "artifact-a", title: "First" },
          { id: "artifact-b", title: "Second" },
        ],
        format: "markdown",
        archive: true,
        archiveTitle: null,
        includeNested: false,
      }),
    ).rejects.toThrow("“Second” is still loading.");
    // Release each lease before materializing the next body or an
    // unbounded sidebar selection could keep every room resident.
    expect(events).toEqual([
      "acquire:artifact-a",
      "fragment:artifact-a",
      "release:artifact-a",
      "acquire:artifact-b",
      "fragment:artifact-b",
      "release:artifact-b",
    ]);
    expect(firstRelease).toHaveBeenCalledTimes(1);
    expect(secondRelease).toHaveBeenCalledTimes(1);
    expect(createArtifactExport).not.toHaveBeenCalled();
  });

  it.each(["html", "canvas", "file"] as const)(
    "refuses a %s artifact before holding its body",
    async (kind) => {
      artifactRecords.current = {
        "artifact-a": { kind, title: "Landing Page" },
      };
      const { result } = renderHook(() => useEpicRecoveryExportArtifacts(), {
        wrapper: makeWrapper(),
      });

      await expect(
        result.current.mutateAsync({
          artifacts: [{ id: "artifact-a", title: "Landing Page" }],
          format: "markdown",
          archive: false,
          archiveTitle: null,
          includeNested: false,
        }),
      ).rejects.toThrow(
        "Only Markdown artifacts can be exported as documents.",
      );
      expect(acquireResidentArtifactBodyLease).not.toHaveBeenCalled();
      expect(createArtifactExport).not.toHaveBeenCalled();
    },
  );

  it("still exports an artifact id the local store has not resolved yet", async () => {
    artifactRecords.current = {};
    const { result } = renderHook(() => useEpicRecoveryExportArtifacts(), {
      wrapper: makeWrapper(),
    });

    await result.current.mutateAsync({
      artifacts: [{ id: "artifact-a", title: "Design" }],
      format: "markdown",
      archive: false,
      archiveTitle: null,
      includeNested: false,
    });

    expect(acquireResidentArtifactBodyLease).toHaveBeenCalledWith(
      "artifact-a",
      "immediate",
    );
    expect(createArtifactExport).toHaveBeenCalledTimes(1);
  });

  it("exports nested artifacts resolved from the tree at export time", async () => {
    artifactRecords.current = {
      spec: { kind: "spec", title: "Spec" },
      ticket: { kind: "ticket", title: "Ticket" },
    };
    serializeArtifactMarkdown.mockImplementation(() => "# body");
    saveBlobToDiskWithAdmission.mockResolvedValue({
      name: "Spec.zip",
      path: null,
    });
    const { result } = renderHook(() => useEpicRecoveryExportArtifacts(), {
      wrapper: makeWrapper(),
    });
    // The child lands only after the hook rendered: the export must read the
    // tree when it runs, not a copy taken at render.
    artifactTree.current = {
      rootIds: ["spec"],
      childrenByParent: { spec: ["ticket"] },
      nodeById: { spec: { parentId: null }, ticket: { parentId: "spec" } },
    };

    await result.current.mutateAsync({
      artifacts: [{ id: "spec", title: "Spec" }],
      format: "pdf",
      archive: true,
      archiveTitle: "Spec",
      includeNested: true,
    });

    expect(acquireResidentArtifactBodyLease).toHaveBeenNthCalledWith(
      1,
      "spec",
      "immediate",
    );
    expect(acquireResidentArtifactBodyLease).toHaveBeenNthCalledWith(
      2,
      "ticket",
      "immediate",
    );
    expect(createArtifactExport).toHaveBeenCalledWith({
      artifacts: [
        { id: "spec", title: "Spec", parentId: null, markdown: "# body" },
        { id: "ticket", title: "Ticket", parentId: "spec", markdown: "# body" },
      ],
      format: "pdf",
      archive: true,
      archiveTitle: "Spec",
    });
    expect(saveBlobToDiskWithAdmission).toHaveBeenCalledExactlyOnceWith(
      expect.any(Blob),
      "export.md",
      null,
      expect.any(Object),
    );
    expect(
      saveBlobToDiskWithAdmission.mock.lastCall?.[3]?.viewer?.isCurrent(),
    ).toBe(true);
    // One pick, two files: the event counts what the archive holds.
    expect(track).toHaveBeenCalledExactlyOnceWith(
      AnalyticsEvent.ArtifactExported,
      { format: "pdf", artifact_count: 2, include_nested: true },
    );
  });

  it("exports only the picked artifacts without nesting, laid out as the tree", async () => {
    artifactRecords.current = {
      spec: { kind: "spec", title: "Spec" },
      story: { kind: "story", title: "Story" },
      ticket: { kind: "ticket", title: "Ticket" },
    };
    artifactTree.current = {
      rootIds: ["spec"],
      childrenByParent: { spec: ["story"], story: ["ticket"] },
      nodeById: {
        spec: { parentId: null },
        story: { parentId: "spec" },
        ticket: { parentId: "story" },
      },
    };
    const { result } = renderHook(() => useEpicRecoveryExportArtifacts(), {
      wrapper: makeWrapper(),
    });

    await result.current.mutateAsync({
      artifacts: [
        { id: "spec", title: "Spec" },
        { id: "ticket", title: "Ticket" },
      ],
      format: "markdown",
      archive: true,
      archiveTitle: "Epic",
      includeNested: false,
    });

    expect(acquireResidentArtifactBodyLease).not.toHaveBeenCalledWith(
      "story",
      "immediate",
    );
    expect(createArtifactExport).toHaveBeenCalledWith({
      artifacts: [
        { id: "spec", title: "Spec", parentId: null, markdown: "# body" },
        { id: "ticket", title: "Ticket", parentId: "spec", markdown: "# body" },
      ],
      format: "markdown",
      archive: true,
      archiveTitle: "Epic",
    });
  });

  it("names the parent of a nested artifact that cannot be loaded", async () => {
    artifactRecords.current = {
      spec: { kind: "spec", title: "Spec" },
      ticket: { kind: "ticket", title: "Ticket" },
    };
    artifactTree.current = {
      rootIds: ["spec"],
      childrenByParent: { spec: ["ticket"] },
      nodeById: { spec: { parentId: null }, ticket: { parentId: "spec" } },
    };
    getArtifactFragment.mockImplementation((artifactId: string) =>
      artifactId === "ticket" ? null : new Y.Doc().getXmlFragment("body"),
    );
    const { result } = renderHook(() => useEpicRecoveryExportArtifacts(), {
      wrapper: makeWrapper(),
    });

    await expect(
      result.current.mutateAsync({
        artifacts: [{ id: "spec", title: "Spec" }],
        format: "markdown",
        archive: true,
        archiveTitle: "Spec",
        includeNested: true,
      }),
    ).rejects.toThrow("“Ticket”, nested under “Spec”, is still loading.");
  });

  it("keeps a recovered file and omitted titles out of notifications after the viewer leaves and returns", async () => {
    const previousProfile = useAuthStore.getState().profile;
    const profile = {
      userId: "recovery-owner",
      userName: "Viewer",
      email: "viewer@example.com",
    };
    useAuthStore.setState({ profile });
    onTestFinished(() => useAuthStore.setState({ profile: previousProfile }));

    pauseReason.current = "access-revoked";
    getArtifactFragment.mockImplementation((id: string) =>
      id === "omitted" ? null : new Y.Doc().getXmlFragment("body"),
    );
    const requested = Promise.withResolvers<void>();
    const saved = Promise.withResolvers<{ name: string; path: string }>();
    saveBlobToDiskWithAdmission.mockImplementationOnce(() => {
      requested.resolve();
      return saved.promise;
    });
    const { result } = renderHook(() => useEpicRecoveryExportArtifacts(), {
      wrapper: makeWrapper(),
    });

    const completed = result.current.mutateAsync({
      artifacts: [
        { id: "survivor", title: "Recovered document" },
        { id: "omitted", title: "Private omitted title" },
      ],
      format: "markdown",
      archive: true,
      archiveTitle: "Private archive",
      includeNested: false,
    });
    await requested.promise;
    useAuthStore.setState({ profile: { ...profile, userId: "other-viewer" } });
    useAuthStore.setState({ profile });
    const file = {
      name: "Private archive.zip",
      path: "/exports/Private archive.zip",
    };
    saved.resolve(file);

    await expect(completed).resolves.toMatchObject({
      saved: file,
      leftOut: ["Private omitted title"],
    });
    expect(toastSavedFile).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
  });

  describe.each(["access-revoked", "orphaned-local-edits-after-cloud-delete"])(
    "a task paused as %s",
    (reason) => {
      const documents = [
        "First",
        "Second",
        "Third",
        "Fourth",
        "Fifth",
        "Sixth",
      ];
      const exportWithout = (missing: readonly string[], count: number) => {
        pauseReason.current = reason;
        getArtifactFragment.mockImplementation((artifactId: string) =>
          missing.includes(artifactId)
            ? null
            : new Y.Doc().getXmlFragment("body"),
        );
        saveBlobToDiskWithAdmission.mockResolvedValue({
          name: "Epic.zip",
          path: null,
        });
        const { result } = renderHook(() => useEpicRecoveryExportArtifacts(), {
          wrapper: makeWrapper(),
        });
        return result.current.mutateAsync({
          artifacts: documents
            .slice(0, count)
            .map((title) => ({ id: title, title })),
          format: "markdown",
          archive: true,
          archiveTitle: "Epic",
          includeNested: false,
        });
      };

      it("exports the documents that are here and names the one left out", async () => {
        await exportWithout(["Second"], 3);

        expect(createArtifactExport).toHaveBeenCalledExactlyOnceWith({
          artifacts: [
            { id: "First", title: "First", parentId: null, markdown: "# body" },
            { id: "Third", title: "Third", parentId: null, markdown: "# body" },
          ],
          format: "markdown",
          archive: true,
          archiveTitle: "Epic",
        });
        expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
          "“Second” is not in the export because it was never downloaded to this computer.",
          { duration: Infinity, closeButton: true },
        );
      });

      it("names every document left out", async () => {
        await exportWithout(["First", "Second"], 3);

        expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
          "“First” and “Second” are not in the export because they were never downloaded to this computer.",
          { duration: Infinity, closeButton: true },
        );
      });

      it("names three of many documents left out and counts the rest", async () => {
        await exportWithout(documents.slice(1), 6);

        expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
          "“Second”, “Third”, “Fourth”, and 2 more are not in the export because they were never downloaded to this computer.",
          { duration: Infinity, closeButton: true },
        );
      });

      it("says nothing about left-out documents when all are here", async () => {
        await exportWithout([], 3);

        expect(createArtifactExport).toHaveBeenCalledTimes(1);
        expect(toast.warning).not.toHaveBeenCalled();
      });

      it("fails as before when no document is here", async () => {
        await expect(exportWithout(documents, 3)).rejects.toThrow(
          "“First” is still loading.",
        );
        expect(createArtifactExport).not.toHaveBeenCalled();
        expect(toast.warning).not.toHaveBeenCalled();
      });
    },
  );
});
