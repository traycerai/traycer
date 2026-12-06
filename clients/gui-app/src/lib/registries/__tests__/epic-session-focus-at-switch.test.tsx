import { Editor } from "@tiptap/core";
import { cleanup, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  edits,
  makeBodyFromUpdate,
  occurrences,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  openFocusRig,
  type FocusRig,
} from "@/lib/registries/test-support/epic-session-focus-at-switch-rig";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return { ...actual, useEpicCommentsHaveNoUsableRoom: () => false };
});
vi.mock("@/components/comments", () => ({
  FloatingDraftPopover: () => null,
  ThreadAnchorHoverPopover: () => null,
}));
vi.mock("@/hooks/comments/use-activate-comment-thread", () => ({
  useActivateCommentThread: () => () => undefined,
}));
vi.mock("@/hooks/comments/use-epic-comment-threads", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/comments/use-epic-comment-threads")
    >();
  return {
    ...actual,
    useEpicCommentThreadsForClient: () => ({
      data: undefined,
      dataUpdatedAt: 0,
    }),
  };
});
vi.mock("@/hooks/comments/use-lane-comment-threads", () => ({
  resolveArtifactCommentThreads: () => ({ threads: null }),
  useEpicLaneCommentThreads: () => null,
  useEpicLaneCommentThreadsDroppedAt: () => null,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/lib/attachments/use-artifact-attachment-scope-value", () => ({
  useArtifactAttachmentScopeValue: () => null,
}));
vi.mock("@/lib/comments/comment-editor-registry", () => ({
  registerCommentEditor: () => () => undefined,
}));
vi.mock("@/lib/comments/start-comment-draft", () => ({
  startCommentDraft: () => ({ started: false }),
}));
vi.mock("@/components/epic-canvas/tile-find/tile-find-adapter-context", () => ({
  useRegisterTileFindAdapter: () => undefined,
}));
vi.mock(
  "@/components/epic-canvas/renderers/use-artifact-doc-title-follow",
  () => ({
    useArtifactDocTitleFollow: () => undefined,
  }),
);
vi.mock("@/components/epic-canvas/renderers/use-artifact-link-opener", () => ({
  useArtifactLinkOpener: () => ({ openLink: () => undefined }),
}));
vi.mock(
  "@/components/epic-canvas/renderers/artifact-quote/artifact-quote-popover",
  () => ({
    ArtifactQuotePopover: () => null,
  }),
);
vi.mock(
  "@/components/epic-canvas/renderers/artifact-quote/use-artifact-quote-surface",
  () => ({
    useArtifactQuoteSurface: () => ({
      isOpen: false,
      snapshot: null,
      action: null,
      actions: {
        quoteToChat: () => undefined,
        quoteToNewChat: () => undefined,
      },
      dismiss: () => undefined,
    }),
  }),
);
vi.mock("@/hooks/artifacts/use-artifact-image-paste", () => ({
  useArtifactImagePaste: () => ({ supported: false, paste: {} }),
}));

const CURRENT_MINORS = { pool: 5, computer: 5 };
const BASE = "published words";

let restoreWorld: (() => void) | null = null;
let serial = 0;

beforeEach(() => {
  restoreWorld = prepareHeldBodyReleaseWorld();
});

afterEach(() => {
  cleanup();
  restoreWorld?.();
  restoreWorld = null;
});

function open(
  paragraphs: readonly string[],
  companionParagraphs: readonly string[] | undefined,
): Promise<FocusRig> {
  serial += 1;
  return openFocusRig({
    name: `focus-${String(serial)}`,
    paragraphs,
    ...(companionParagraphs === undefined ? {} : { companionParagraphs }),
    minors: CURRENT_MINORS,
    staysOnComputer: false,
  });
}

/** The person typed `keys` at the caret, the pool answered them and then left. */
async function typedAndAnswered(rig: FocusRig, keys: string): Promise<void> {
  await rig.press(keys);
  await rig.poolAnswersAll(72);
  await rig.servers.poolLeaves();
}

function expectInTheEditor(rig: FocusRig): void {
  expect(rig.focusOwner(), "the editor still has the focus").toBe("editor");
}

describe("the document stays typeable while the window moves from the pool to the computer", () => {
  it("a word typed before the move and one directly after it, caret at the end, stand once in order", async () => {
    const rig = await open([BASE], undefined);
    await rig.clickInto(0, BASE.length);
    await typedAndAnswered(rig, " vda");
    await rig.servers.computerSeeds({
      paragraphs: [`${BASE} vda`],
      position: 72,
    });

    expectInTheEditor(rig);
    await rig.press(" vdb");
    await rig.reaches([`${BASE} vda vdb`]);
    expect(occurrences(rig.servers.snapshot().computer, "vda")).toBe(1);
    expect(occurrences(rig.servers.snapshot().computer, "vdb")).toBe(1);
  }, 20_000);

  it("publishes the successor writer grant only after both editors stay installed", async () => {
    const rig = await open([BASE], ["companion words"]);
    const epicId = `epic-focus-${String(serial)}`;
    const registry = __getOpenEpicRegistryForTests();
    const outgoing = registry.peek(epicId);
    expect(outgoing).not.toBeNull();
    const companionId = rig.servers.companionArtifactId;
    if (companionId === null) throw new Error("expected companion document");
    await rig.clickInto(0, BASE.length);
    const original = rig.editorRoot();
    const originalCompanion = rig.companionEditorRoot();
    expect(original).not.toBeNull();
    expect(originalCompanion).not.toBeNull();
    expect(original?.getAttribute("contenteditable")).toBe("true");
    expect(originalCompanion?.getAttribute("contenteditable")).toBe("true");
    expect(rig.focusOwner()).toBe("editor");
    await rig.typeKeys("A");
    await rig.servers.send();
    await rig.servers.poolAnswers(72, 0);

    const setEditable = vi.spyOn(Editor.prototype, "setEditable");
    onTestFinished(() => setEditable.mockRestore());
    await rig.servers.poolLeaves();
    const releases: {
      artifactId: string;
      before: string | undefined;
      after: string | undefined;
    }[] = [];
    const grantSamples: {
      artifactId: string;
      samePrimary: boolean;
      sameCompanion: boolean;
      primaryConnected: boolean | undefined;
      companionConnected: boolean | undefined;
      primaryEditable: string | null | undefined;
      companionEditable: string | null | undefined;
      focus: string;
    }[] = [];
    const originalRelease = registry.releaseHeldArtifactBody.bind(registry);
    const releaseSpy = vi
      .spyOn(registry, "releaseHeldArtifactBody")
      .mockImplementation((body, successor, publish, accept) => {
        const before =
          successor.store.getState().displayedWriterByArtifactId[
            body.artifactId
          ];
        const stopGrantSample = successor.store.subscribe((state) => {
          if (
            before === undefined &&
            state.displayedWriterByArtifactId[body.artifactId] === "writable"
          )
            grantSamples.push({
              artifactId: body.artifactId,
              samePrimary: rig.editorRoot() === original,
              sameCompanion: rig.companionEditorRoot() === originalCompanion,
              primaryConnected: original?.isConnected,
              companionConnected: originalCompanion?.isConnected,
              primaryEditable: original?.getAttribute("contenteditable"),
              companionEditable:
                originalCompanion?.getAttribute("contenteditable"),
              focus: rig.focusOwner(),
            });
        });
        let result: boolean;
        try {
          result = originalRelease(body, successor, publish, accept);
        } finally {
          stopGrantSample();
        }
        if (result)
          releases.push({
            artifactId: body.artifactId,
            before,
            after:
              successor.store.getState().displayedWriterByArtifactId[
                body.artifactId
              ],
          });
        return result;
      });
    onTestFinished(() => releaseSpy.mockRestore());
    let successorWriterValues: ("writable" | "lost" | undefined)[] = [];
    let sourceWriterValues: ("writable" | "lost" | undefined)[] = [];
    const heldStateAtWriterPublication: (string | null)[] = [];
    let writerBeforeReact: "writable" | "lost" | undefined;
    let companionWriterBeforeReact: "writable" | "lost" | undefined;
    let stopSuccessor: (() => void) | null = null;
    let stopSource: (() => void) | null = null;
    onTestFinished(() => {
      stopSuccessor?.();
      stopSource?.();
    });

    await rig.servers.computerSeeds({
      paragraphs: [BASE],
      position: 71,
      afterSeedBeforeReact: (successor) => {
        expect(registry.peek(epicId)).toBe(successor);
        expect(
          successor.store.getState().artifactRooms.readOnlyByArtifactId?.[
            rig.servers.artifactId
          ],
        ).not.toBe(true);
        expect(
          successor.store.getState().artifactRooms.readOnlyByArtifactId?.[
            companionId
          ],
        ).not.toBe(true);
        writerBeforeReact =
          successor.store.getState().displayedWriterByArtifactId[
            rig.servers.artifactId
          ];
        companionWriterBeforeReact =
          successor.store.getState().displayedWriterByArtifactId[companionId];
        expect(rig.editorRoot()?.getAttribute("contenteditable")).toBe("true");
        expect(rig.editorRoot()).toBe(original);
        expect(original?.isConnected).toBe(true);
        expect(original?.getAttribute("contenteditable")).toBe("true");
        expect(rig.focusOwner()).toBe("editor");

        successorWriterValues = [undefined];
        const sourceHandle =
          registry.heldArtifactBody(epicId, rig.servers.artifactId)?.source ??
          outgoing;
        sourceWriterValues = [
          sourceHandle?.store.getState().displayedWriterByArtifactId[
            rig.servers.artifactId
          ],
        ];
        stopSuccessor = successor.store.subscribe((state) => {
          const writer =
            state.displayedWriterByArtifactId[rig.servers.artifactId];
          const companionWriter =
            state.displayedWriterByArtifactId[companionId];
          successorWriterValues.push(writer);
          if (writer === "writable" || companionWriter === "writable") {
            heldStateAtWriterPublication.push(
              registry.heldArtifactBody(epicId, rig.servers.artifactId)?.source
                .hostId ?? null,
            );
          }
        });
        stopSource =
          sourceHandle?.store.subscribe((state) => {
            sourceWriterValues.push(
              state.displayedWriterByArtifactId[rig.servers.artifactId],
            );
          }) ?? null;
      },
    });

    await rig.servers.computerEdits(() => {}, 72, "now");
    await waitFor(async () => {
      await rig.servers.drive();
      expect(rig.servers.snapshot().held).toBeNull();
    });

    await waitFor(() =>
      expect(
        registry.peek(epicId)?.store.getState().displayedWriterByArtifactId[
          rig.servers.artifactId
        ],
      ).toBe("writable"),
    );
    await waitFor(() =>
      expect(
        registry.peek(epicId)?.store.getState().displayedWriterByArtifactId[
          companionId
        ],
      ).toBe("writable"),
    );
    expect(rig.editorRoot()).toBe(original);
    expect(rig.companionEditorRoot()).toBe(originalCompanion);
    expect(rig.companionText()).toEqual(["companion words"]);
    expect(original?.getAttribute("contenteditable")).toBe("true");
    expect(originalCompanion?.getAttribute("contenteditable")).toBe("true");
    expect(rig.focusOwner()).toBe("editor");
    expect(setEditable.mock.calls.some(([editable]) => !editable)).toBe(false);
    expect(successorWriterValues).toContain("writable");
    expect(successorWriterValues).not.toContain("lost");
    expect(sourceWriterValues).not.toContain("lost");
    expect(heldStateAtWriterPublication).toContain(null);
    for (const artifactId of [rig.servers.artifactId, companionId]) {
      expect(grantSamples).toContainEqual({
        artifactId,
        samePrimary: true,
        sameCompanion: true,
        primaryConnected: true,
        companionConnected: true,
        primaryEditable: "true",
        companionEditable: "true",
        focus: "editor",
      });
    }

    await rig.press("X");
    expect(rig.text()).toEqual([`${BASE}AX`]);
    expect(rig.servers.computerSaved()).toEqual([`${BASE}AX`]);
    expect({
      primary: writerBeforeReact,
      companion: companionWriterBeforeReact,
    }).toEqual({ primary: "writable", companion: "writable" });
    expect(releases).toContainEqual({
      artifactId: rig.servers.artifactId,
      before: undefined,
      after: "writable",
    });
    expect(releases).toContainEqual({
      artifactId: companionId,
      before: undefined,
      after: "writable",
    });
  }, 20_000);

  it("does not keep the copied writer grant after the successor revokes access", async () => {
    const rig = await open([BASE], undefined);
    const epicId = `epic-focus-${String(serial)}`;
    const registry = __getOpenEpicRegistryForTests();
    await rig.clickInto(0, BASE.length);
    await rig.servers.poolLeaves();
    await rig.servers.computerSeeds({ paragraphs: [BASE], position: 71 });
    await waitFor(() =>
      expect(rig.editorRoot()?.getAttribute("contenteditable")).toBe("true"),
    );
    await waitFor(() => {
      expect(
        registry.heldArtifactBody(epicId, rig.servers.artifactId),
      ).toBeNull();
      expect(
        registry.peek(epicId)?.store.getState().displayedWriterByArtifactId[
          rig.servers.artifactId
        ],
      ).toBe("writable");
    });
    const before = rig.servers.computerSaved();

    await rig.servers.computerRevokesAccess();

    await waitFor(() =>
      expect(registry.peek(epicId)?.store.getState().accessLost).toBe(true),
    );
    await rig.press("X");
    expect(rig.editorRoot()).toBeNull();
    expect(rig.servers.computerSaved()).toEqual(before);
  }, 20_000);

  it("the same with the caret in the middle of a line that has text after it", async () => {
    const rig = await open([BASE], undefined);
    await rig.clickInto(0, "published".length);
    await typedAndAnswered(rig, " vda");
    await rig.servers.computerSeeds({
      paragraphs: ["published vda words"],
      position: 72,
    });

    expectInTheEditor(rig);
    expect(rig.caret(), "the caret is right after vda").toEqual({
      paragraph: 0,
      offset: "published vda".length,
      selected: "",
    });
    await rig.press(" vdb");
    await rig.reaches(["published vda vdb words"]);
  }, 20_000);

  it.each([
    {
      label: "at the end of the line",
      at: BASE.length,
      typed: " vda",
      copy: ["top line plus", "other published words vda"],
      caret: "other published words vda".length,
      expected: ["top line plus", "other published words vda vdb"],
    },
    {
      label: "in the middle of the line",
      at: "published".length,
      typed: " vda",
      copy: ["top line plus", "other published vda words"],
      caret: "other published vda".length,
      expected: ["top line plus", "other published vda vdb words"],
    },
  ])(
    "another person's words come with the copy, before the caret and in a line above: the caret $label still goes to the same place",
    async ({ at, typed, copy, caret, expected }) => {
      const rig = await open(["top line", BASE], undefined);
      await rig.clickInto(1, at);
      await typedAndAnswered(rig, typed);
      await rig.servers.computerSeeds({ paragraphs: copy, position: 72 });

      expectInTheEditor(rig);
      expect(rig.caret(), "the caret is at the same place in the text").toEqual(
        {
          paragraph: 1,
          offset: caret,
          selected: "",
        },
      );
      await rig.press(" vdb");
      await rig.reaches(expected);
    },
    20_000,
  );

  it("keeps typing in the computer's document before and after it replays the pool edit", async () => {
    const rig = await open([BASE], undefined);
    rig.servers.otherWindowTypesOnPool("vn2a");
    const lagging = rig.servers.poolSavedUpdate();
    await rig.clickInto(0, BASE.length);
    await typedAndAnswered(rig, " vn2b");
    await rig.servers.computerSeeds({
      paragraphs: [`${BASE} vn2a`],
      position: 71,
      makeBody: makeBodyFromUpdate(lagging),
    });
    expect(
      rig.servers.snapshot().held,
      "the pool edit is incorporated without parking the pool document",
    ).toBeNull();
    expect(rig.text()).toEqual([`${BASE} vn2a vn2b`]);

    expectInTheEditor(rig);
    await rig.press(" vdc");
    expect(rig.servers.computerSaved()).toEqual([`${BASE} vn2a vn2b vdc`]);
    await rig.servers.computerEdits(
      edits.applyUpdate(rig.servers.poolSavedUpdate()),
      72,
      "now",
    );
    expect(
      rig.servers.snapshot().held,
      "the computer update is current without a parked body",
    ).toBeNull();
    expect(rig.text()).toEqual([`${BASE} vn2a vn2b vdc`]);
    expect(rig.servers.snapshot().computer).toEqual([`${BASE} vn2a vn2b vdc`]);

    expectInTheEditor(rig);
    await rig.press(" vdd");
    await rig.reaches([`${BASE} vn2a vn2b vdc vdd`]);
  }, 20_000);

  it("a selection held during the move is the text the next key replaces", async () => {
    const rig = await open([BASE], undefined);
    await rig.clickInto(0, 0);
    await rig.selectRange(0, "published ".length, BASE.length);
    await rig.servers.poolLeaves();
    await rig.servers.computerSeeds({
      paragraphs: ["above line", BASE],
      position: 72,
    });

    expectInTheEditor(rig);
    expect(rig.caret(), "words is still selected").toEqual({
      paragraph: 1,
      offset: "published ".length,
      selected: "words",
    });
    await rig.press("X");
    await rig.reaches(["above line", "published X"]);
  }, 20_000);

  it("the move from a computer to the pool keeps the focus and the next key", async () => {
    const rig = await open([BASE], undefined);
    await rig.servers.poolLeaves();
    await rig.servers.computerSeeds({ paragraphs: [BASE], position: 72 });
    await rig.clickInto(0, BASE.length);
    await rig.press(" vda");
    await rig.servers.secondPoolSeeds([`${BASE} vda`], 74);

    expectInTheEditor(rig);
    await rig.press(" vdb");
    await rig.reaches([`${BASE} vda vdb`]);
  }, 20_000);

  it("with two documents open, the one the person was typing in keeps the keys", async () => {
    const companionBefore = ["a different document"];
    const companionAfter = ["a different document revised on the computer"];
    const rig = await open([BASE], companionBefore);
    expect(rig.companionText()).toEqual(companionBefore);
    await rig.clickInto(0, "published".length);
    await typedAndAnswered(rig, " vda");
    await rig.servers.computerSeeds({
      paragraphs: ["published vda words"],
      companionParagraphs: companionAfter,
      position: 72,
    });
    await waitFor(() => expect(rig.companionText()).toEqual(companionAfter));

    expectInTheEditor(rig);
    await rig.press(" vdb");
    await rig.reaches(["published vda vdb words"]);
    expect(rig.companionText()).toEqual(companionAfter);
  }, 20_000);
});

it("a pool rollout keeps the focus and caret for the first key after the new pool's document appears", async () => {
  const rig = await open([BASE], undefined);
  await rig.clickInto(0, "published".length);
  await rig.press(" vda");
  await rig.poolAnswersAll(72);
  expect(rig.servers.snapshot().pool).toEqual(["published vda words"]);

  await rig.servers.newPoolSeeds({
    paragraphs: ["published vda words"],
    position: 73,
    receipt: "pool-document",
  });

  expectInTheEditor(rig);
  expect(rig.caret()).toEqual({
    paragraph: 0,
    offset: "published vda".length,
    selected: "",
  });
  await rig.press(" vdb");
  await rig.reaches(["published vda vdb words"]);
}, 20_000);

describe("guards: a move takes the focus from nobody", () => {
  it("the focus in the chat input stays there, and the keys are typed there", async () => {
    const rig = await open([BASE], undefined);
    await rig.clickInto(0, BASE.length);
    await typedAndAnswered(rig, " vda");
    await rig.clickIntoChatInput();
    await rig.servers.computerSeeds({
      paragraphs: [`${BASE} vda`],
      position: 72,
    });

    expect(rig.focusOwner()).toBe("chat-input");
    await rig.press("hello");
    expect(rig.chatInputValue()).toBe("hello");
    await rig.reaches([`${BASE} vda`]);
  }, 20_000);

  it("no editor had the focus: none takes it", async () => {
    const rig = await open([BASE], undefined);
    await rig.servers.poolLeaves();
    await rig.servers.computerSeeds({
      paragraphs: ["above line", BASE],
      position: 72,
    });

    expect(rig.focusOwner()).toBe("elsewhere");
    await rig.reaches(["above line", BASE]);
  }, 20_000);

  it("the line with the caret was deleted by the other person: the caret goes near it and the key is kept once", async () => {
    const rig = await open(["first line", "second line"], undefined);
    await rig.clickInto(1, "second line".length);
    await typedAndAnswered(rig, " vda");
    await rig.servers.computerSeeds({
      paragraphs: ["first line"],
      position: 72,
    });

    expectInTheEditor(rig);
    await rig.press(" vdb");
    await waitFor(() => expect(rig.text().join("\n")).toContain("vdb"));
    expect(occurrences(rig.text(), "vdb"), "vdb is in the editor once").toBe(1);
    await rig.servers.drive();
    expect(occurrences(rig.servers.snapshot().computer, "vdb")).toBe(1);
    expect(rig.text().at(0)).toContain("first line");
  }, 20_000);
});
