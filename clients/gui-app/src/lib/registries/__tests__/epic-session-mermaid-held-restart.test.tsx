import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EditorContent, EditorContext } from "@tiptap/react";
import { EditorView } from "@uiw/react-codemirror";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import * as Y from "yjs";
import { useCollabTileEditor } from "@/components/epic-canvas/renderers/use-collab-tile-editor";
import { editorYjsBinding } from "@/editor-core/yjs-editor-positions";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  openReleaseRig,
  refuseBodyLane,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";

vi.mock("@/editor-core/nodes/mermaid/mermaid-service", () => ({
  deriveMermaidAriaLabel: () => "Diagram",
  deriveMermaidErrorMessage: () => "Error",
  ensureMermaidReady: () => Promise.resolve(),
  parseMermaid: () => Promise.resolve(),
  renderMermaidSvg: () => Promise.resolve({ svg: "" }),
  subscribeMermaidTheme: () => () => {},
}));

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
});

it.each([
  "same-computer-restart",
  "pool-deploy",
  "terminal-guid-reseed",
] as const)(
  "drains a late Mermaid draft into the acknowledged %s replacement",
  async (replacement) => {
    const restore = prepareHeldBodyReleaseWorld();
    onTestFinished(restore);
    const name = `mermaid-${replacement}-final-drain`;
    const makeBody = (
      artifactId: string,
      _paragraphs: readonly string[],
      clientId: number,
    ) => {
      const doc = new Y.Doc();
      doc.clientID = clientId;
      const block = new Y.XmlElement("mermaidBlock");
      block.setAttribute("code", "graph TD");
      doc
        .getXmlFragment(artifactBodyFragmentName(artifactId))
        .insert(0, [block]);
      return doc;
    };
    const rig = await openReleaseRig({
      name,
      paragraphs: [],
      makeBody,
      minors: { pool: 5, computer: 5 },
      staysOnComputer: replacement === "same-computer-restart",
      recordMountedEditor: false,
    });
    const epicId = `epic-${name}`;
    const handle = __getOpenEpicRegistryForTests().peek(epicId);
    assertTestFixture(handle, "expected the displayed handle");
    const state = handle.store.getState();
    const fragment = state.getArtifactFragment(rig.artifactId);
    assertTestFixture(fragment, "expected the live Mermaid fragment");
    const doc = fragment.doc;
    assertTestFixture(doc, "expected Mermaid Y.Doc");
    const awareness = state.getArtifactBodyAwareness(rig.artifactId);
    assertTestFixture(awareness, "expected Mermaid awareness");
    const user = { name: "Synthetic", color: "#112233" };
    let sourceContainer: HTMLElement | null = null;
    const drainObservations: Array<{
      readonly yCodeAtEntry: string;
      readonly sourceAtEntry: string;
      readonly yCodeAtReturn: string;
      readonly drained: boolean;
      readonly view: EditorView;
    }> = [];
    const readCode = () => {
      const node = fragment.get(0);
      if (!(node instanceof Y.XmlElement))
        throw new Error("expected Mermaid Y node");
      const code: unknown = node.getAttribute("code");
      if (typeof code !== "string") throw new Error("expected Mermaid code");
      return code;
    };
    const hook = renderHook(() =>
      useCollabTileEditor({
        doc,
        fragment,
        awareness,
        editable: true,
        user,
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
        registerHandoff: (handoff) => {
          const instrumented = {
            ...handoff,
            drain: () => {
              const content =
                sourceContainer?.querySelector<HTMLElement>(".cm-content");
              const sourceView =
                content === null || content === undefined
                  ? null
                  : EditorView.findFromDOM(content);
              assertTestFixture(
                sourceView,
                "expected Mermaid view at final drain",
              );
              const yCodeAtEntry = readCode();
              const sourceAtEntry = sourceView.state.doc.toString();
              const drained = handoff.drain();
              drainObservations.push({
                yCodeAtEntry,
                sourceAtEntry,
                yCodeAtReturn: readCode(),
                drained,
                view: sourceView,
              });
              return drained;
            },
          };
          const unregister = handle.registerBodyEditorInstall?.(
            rig.artifactId,
            instrumented,
          );
          assertTestFixture(unregister, "expected registered editor handoff");
          return unregister;
        },
      }),
    );
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const editor = hook.result.current;
    assertTestFixture(editor, "expected mounted Mermaid editor");
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorContext.Provider value={{ editor }}>
          <EditorContent editor={editor} />
        </EditorContext.Provider>
      </QueryClientProvider>,
    );
    sourceContainer = view.container;
    fireEvent.click(await view.findByRole("button", { name: "Edit source" }));
    const findSource = () => {
      const content = view.container.querySelector<HTMLElement>(".cm-content");
      return content === null ? null : EditorView.findFromDOM(content);
    };
    await waitFor(() => expect(findSource()).not.toBeNull());
    const source = findSource();
    assertTestFixture(source, "expected Mermaid source editor");
    const currentBlock = fragment.get(0);
    if (!(currentBlock instanceof Y.XmlElement))
      throw new Error("expected Mermaid Y node");
    const currentCode: unknown = currentBlock.getAttribute("code");
    expect(currentCode).toBe("graph TD");
    const mountedSource = source;
    const browser: Window = window;
    const schedule = browser.setTimeout.bind(browser);
    let heldDebounceCount = 0;
    const holdMermaidDebounce = vi
      .spyOn(browser, "setTimeout")
      .mockImplementation((...args: Parameters<typeof browser.setTimeout>) => {
        if (args[1] === 300) {
          heldDebounceCount += 1;
          return schedule(() => {}, 2_147_483_647);
        }
        return schedule(...args);
      });
    try {
      act(() =>
        source.dispatch({
          changes: { from: source.state.doc.length, insert: "\nA-->B" },
        }),
      );
    } finally {
      holdMermaidDebounce.mockRestore();
    }
    expect(heldDebounceCount).toBe(1);
    expect(currentBlock.getAttribute("code")).toBe("graph TD");

    if (replacement === "same-computer-restart") {
      await rig.restartComputer({ paragraphs: [], position: 70 });
    } else if (replacement === "pool-deploy") {
      await rig.newPoolSeeds({ paragraphs: [], position: 70 });
    } else {
      await rig.poolLeaves();
      rig.computerStopsAnswering();
      await rig.computerSeeds({
        paragraphs: [],
        position: 70,
        beforeSeed: async ({ lane, guid }) => {
          const demanded = () =>
            rig
              .computerBodyLanes()
              .find(
                (candidate) =>
                  candidate.artifactId === rig.artifactId && !candidate.closed,
              );
          const prior = rig.computerBodyLanes().length;
          refuseBodyLane(lane);
          await waitFor(() =>
            expect(rig.computerBodyLanes().length).toBe(prior + 1),
          );
          const reopenedOnce = demanded();
          assertTestFixture(
            reopenedOnce,
            "expected first reopened candidate lane",
          );
          expect(reopenedOnce.authorityEpoch).toBe(lane.authorityEpoch);
          refuseBodyLane(reopenedOnce);
          await rig.flushComputerWorker();
          expect(rig.computerBodyLanes()).toHaveLength(prior + 1);
          await rig.reconnectComputerControl();
          await waitFor(() =>
            expect(rig.computerBodyLanes().length).toBe(prior + 2),
          );
          const reopened = demanded();
          assertTestFixture(
            reopened,
            "expected second reopened candidate lane",
          );
          expect(reopened.authorityEpoch).toBe(lane.authorityEpoch);
          expect(findSource()).toBe(mountedSource);
          expect(readCode()).toBe("graph TD");
          return { lane: reopened, guid: `${guid}-body-only-reseed` };
        },
      });
      const cuts = handle.readOwedBodyCuts?.(rig.artifactId) ?? [];
      expect(cuts.some((cut) => cut.isOwed())).toBe(true);
      expect(rig.computerWriteUpdates()).toHaveLength(1);
      await rig.computerReplayLastWriteAndAcknowledge();
      await waitFor(() =>
        expect(cuts.every((cut) => !cut.isOwed())).toBe(true),
      );
      expect(rig.computerWriteUpdates()).toHaveLength(1);
    }

    const saved = new Y.Doc();
    Y.applyUpdate(saved, rig.computerSavedUpdate());
    const savedBlock = saved
      .getXmlFragment(artifactBodyFragmentName(rig.artifactId))
      .get(0);
    if (!(savedBlock instanceof Y.XmlElement))
      throw new Error("expected saved Mermaid Y node");
    const savedCode: unknown = savedBlock.getAttribute("code");
    expect(savedCode).toBe("graph TD\nA-->B");
    expect(drainObservations).toContainEqual({
      yCodeAtEntry: "graph TD",
      sourceAtEntry: "graph TD\nA-->B",
      yCodeAtReturn: "graph TD\nA-->B",
      drained: true,
      view: mountedSource,
    });
    expect(hook.result.current).toBe(editor);
    const successor = __getOpenEpicRegistryForTests().peek(epicId);
    assertTestFixture(successor, "expected successor after held carry");
    const successorFragment = successor.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(successorFragment, "expected successor Mermaid fragment");
    expect(editorYjsBinding(editor)?.type).toBe(successorFragment);
    const retainedContent =
      view.container.querySelector<HTMLElement>(".cm-content");
    expect(
      retainedContent === null ? null : EditorView.findFromDOM(retainedContent),
    ).toBe(mountedSource);
    saved.destroy();
    view.unmount();
    hook.unmount();
  },
);
