/**
 * The person keeps typing in an artifact while the window moves from the pool
 * to the computer: where the caret and the next key go, and when the
 * successor's writer grant is published. The stubs and shared setup are in
 * `epic-session-focus-at-switch-test-support.ts`.
 */
import {
  BASE,
  closeFocusWorld,
  CURRENT_MINORS,
  expectInTheEditor,
  openFocusWorld,
  openNumbered,
  typedAndAnswered,
} from "./epic-session-focus-at-switch-test-support";
import { Editor } from "@tiptap/core";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { act, waitFor } from "@testing-library/react";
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
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  openFocusRig,
  type FocusRig,
} from "@/lib/registries/test-support/epic-session-focus-at-switch-rig";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type {
  BodyEditorBinding,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

function bodyBinding(
  handle: OpenEpicStoreHandle | null,
  artifactId: string,
): BodyEditorBinding | null {
  const state = handle?.store.getState();
  const fragment = state?.getArtifactFragment(artifactId);
  const awareness = state?.getArtifactBodyAwareness(artifactId);
  const doc = fragment?.doc;
  return doc && awareness ? { doc, fragment, awareness } : null;
}

beforeEach(openFocusWorld);
afterEach(closeFocusWorld);

// The cases here name the epic the rig opened from this count, so the count
// and the `open` that advances it stay beside them.
let serial = 0;

function open(
  paragraphs: readonly string[],
  companionParagraphs: readonly string[] | undefined,
): Promise<FocusRig> {
  serial += 1;
  return openNumbered(serial, paragraphs, companionParagraphs);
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

  it("observes a successor requested during mounted editor fallback", async () => {
    serial += 1;
    const rig = await openFocusRig({
      name: `focus-${String(serial)}`,
      paragraphs: ["First"],
      minors: CURRENT_MINORS,
      staysOnComputer: false,
      useRealProvider: true,
    });
    const { artifactId } = rig.servers;
    const epicId = `epic-focus-${String(serial)}`;
    const registry = __getOpenEpicRegistryForTests();
    const first = registry.peek(epicId);
    const firstBinding = bodyBinding(first, artifactId);
    const root = rig.editorRoot();
    if (
      first === null ||
      firstBinding === null ||
      root === null ||
      !("editor" in root) ||
      !(root.editor instanceof Editor)
    )
      throw new Error("expected the registered First editor");
    const editor = root.editor;
    const fault = new Error("Secured install transaction fault");
    let installingSecured = false;
    const failInstall = () => {
      if (installingSecured) throw fault;
    };
    editor.on("transaction", failInstall);
    onTestFinished(() => {
      editor.off("transaction", failInstall);
    });

    let secured: BodyEditorBinding | null = null;
    let releaseNextPool: (() => void) | null = null;
    let fallbackDelivered = false;
    let observingPool = false;
    let firstPoolPublication: {
      readonly held: string | null;
      readonly ownsSecured: boolean;
      readonly text: readonly string[];
    } | null = null;
    const editors = () => first.readBodyEditorHandoffs?.(artifactId) ?? [];
    const owns = (binding: BodyEditorBinding | null) =>
      binding !== null &&
      editors().some((current) => current.ownsBinding(binding));
    const handoff = editors().at(0);
    if (handoff === undefined) throw new Error("expected the mounted handoff");
    const prepare = handoff.prepareInstall;
    const prepareSpy = vi
      .spyOn(handoff, "prepareInstall")
      .mockImplementation((binding) => {
        secured = binding;
        const prepared = prepare(binding);
        if (prepared === null) return null;
        return {
          dispose: () => prepared.dispose(),
          install: () => {
            installingSecured = true;
            try {
              prepared.install();
            } finally {
              installingSecured = false;
            }
          },
          fallback: (error) => {
            expect(error).toBe(fault);
            prepared.fallback(error);
            expect(owns(secured)).toBe(false);
            expect(registry.peek(epicId)?.mountedBodyIds?.()).not.toContain(
              artifactId,
            );
            expect(rig.text()).toEqual([]);
            if (releaseNextPool === null)
              throw new Error("expected staged pool");
            observingPool = true;
            releaseNextPool();
            fallbackDelivered = true;
          },
        };
      });
    onTestFinished(() => prepareSpy.mockRestore());
    const unsubscribe = registry.subscribe(() => {
      const active = registry.peek(epicId);
      if (
        !observingPool ||
        firstPoolPublication !== null ||
        active?.hostId !== "pool"
      )
        return;
      firstPoolPublication = {
        held:
          registry.heldArtifactBody(epicId, artifactId)?.source.hostId ?? null,
        ownsSecured: owns(secured),
        text: rig.text(),
      };
    });
    onTestFinished(unsubscribe);

    expect(owns(firstBinding)).toBe(true);
    await rig.servers.poolLeaves();
    await rig.servers.computerSeeds({
      paragraphs: ["Secured"],
      position: 72,
      beforeSeed: async (context) => {
        releaseNextPool = await rig.servers.stageSecondPool();
        return context;
      },
    });
    await waitFor(() => expect(firstPoolPublication).not.toBeNull());
    expect(fallbackDelivered).toBe(true);
    expect(firstPoolPublication).toEqual({
      held: "host-a",
      ownsSecured: true,
      text: ["Secured"],
    });

    await rig.servers.seedStagedSecondPool(["Latest"], 74);
    await waitFor(() => {
      const latest = bodyBinding(registry.peek(epicId), artifactId);
      expect(registry.heldArtifactBody(epicId, artifactId)).toBeNull();
      expect(rig.text()).toEqual(["Latest"]);
      expect(owns(latest)).toBe(true);
      expect(owns(secured)).toBe(false);
    });
  }, 20_000);

  it("waits for an owning editor while the outgoing body is mounted", async () => {
    serial += 1;
    const registration = { unregister: null as (() => void) | null };
    const rig = await openFocusRig({
      name: `focus-${String(serial)}`,
      paragraphs: ["First"],
      minors: CURRENT_MINORS,
      staysOnComputer: false,
      useRealProvider: true,
      beforeEditorMount: () => {
        const source = __getOpenEpicRegistryForTests().peek(
          `epic-focus-${String(serial)}`,
        );
        const register = source?.registerBodyEditorInstall;
        if (source === null || register === undefined)
          throw new Error("expected the source registration");
        const registrationSpy = vi
          .spyOn(source, "registerBodyEditorInstall")
          .mockImplementation((artifactId, editor) => {
            const unregister = register(artifactId, editor);
            registration.unregister = unregister;
            return unregister;
          });
        onTestFinished(() => registrationSpy.mockRestore());
      },
    });
    const { artifactId } = rig.servers;
    const epicId = `epic-focus-${String(serial)}`;
    const registry = __getOpenEpicRegistryForTests();
    const source = registry.peek(epicId);
    const handoff = source?.readBodyEditorHandoffs?.(artifactId)[0];
    if (source === null || handoff === undefined)
      throw new Error("expected the mounted editor registration");
    const originalRoot = rig.editorRoot();
    const ownsBinding = vi.spyOn(handoff, "ownsBinding").mockReturnValue(false);
    onTestFinished(() => ownsBinding.mockRestore());

    await rig.servers.poolLeaves();
    await rig.servers.computerSeeds({ paragraphs: ["Secured"], position: 72 });
    await rig.servers.drive();
    expect(source.mountedBodyIds?.()).toContain(artifactId);
    expect(registry.heldArtifactBody(epicId, artifactId)?.source).toBe(source);
    expect(rig.editorRoot()).toBe(originalRoot);
    expect(rig.text()).toEqual(["First"]);

    if (registration.unregister === null)
      throw new Error("expected original registration");
    act(() => registration.unregister?.());
    await rig.servers.drive();
    expect(registry.heldArtifactBody(epicId, artifactId)?.source).toBe(source);
    expect(source.readBodyEditorHandoffs?.(artifactId)).toEqual([]);
    ownsBinding.mockRestore();
    const outgoing = bodyBinding(source, artifactId);
    if (outgoing === null) throw new Error("expected the held binding");
    expect(handoff.ownsBinding(outgoing)).toBe(true);
    let unregisterWake: (() => void) | undefined;
    act(() => {
      unregisterWake = source.registerBodyEditorInstall?.(artifactId, handoff);
    });
    onTestFinished(() => unregisterWake?.());
    await waitFor(async () => {
      await rig.servers.drive();
      expect(registry.heldArtifactBody(epicId, artifactId)).toBeNull();
      expect(rig.text()).toEqual(["Secured"]);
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

  it("keeps typing while the computer receives the pool edit", async () => {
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
      "the pool document stays available until the acknowledged edit arrives",
    ).toBe(POOL_HOST_ID);
    expect(rig.text()).toEqual([`${BASE} vn2b`]);

    expectInTheEditor(rig);
    await rig.press(" vdc");
    expect(rig.text()).toEqual([`${BASE} vn2b vdc`]);
    expect(rig.servers.computerSaved()).toEqual([`${BASE} vn2a`]);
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
});
