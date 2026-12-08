import { act, renderHook, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { Plugin, type Transaction } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { readCollaborationRebind } from "@/editor-core/artifact-collaboration-rebind";
import type { CollaborationBinding } from "@/editor-core/prepare-collaboration-transaction";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "../use-collab-tile-editor";

function body(text: string) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  const paragraph = new Y.XmlElement("paragraph");
  const content = new Y.XmlText();
  content.insert(0, text);
  paragraph.insert(0, [content]);
  fragment.insert(0, [paragraph]);
  return { doc, fragment, awareness: new Awareness(doc) };
}

/** The paragraph's text node: where the platform puts composed characters. */
function paragraphTextNode(editor: Editor): Text {
  const node = editor.view.dom.querySelector("p")?.firstChild;
  if (!(node instanceof Text)) throw new Error("Expected paragraph text");
  return node;
}

function startComposition(editor: Editor): void {
  editor.view.dom.dispatchEvent(
    new CompositionEvent("compositionstart", { bubbles: true }),
  );
}

/** What the platform does per keystroke: change the DOM text, then report it. */
function composeText(editor: Editor, text: string): void {
  paragraphTextNode(editor).data = text;
  for (const type of ["beforeinput", "input"])
    editor.view.dom.dispatchEvent(
      new InputEvent(type, {
        bubbles: true,
        isComposing: true,
        inputType: "insertCompositionText",
      }),
    );
}

function endComposition(editor: Editor, data: string): void {
  editor.view.dom.dispatchEvent(
    new CompositionEvent("compositionend", { bubbles: true, data }),
  );
}

function copyOf(source: CollaborationBinding): CollaborationBinding {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(source.doc));
  return {
    doc,
    fragment: doc.getXmlFragment("default"),
    awareness: new Awareness(doc),
  };
}

async function openEditor(
  binding: CollaborationBinding,
  normalization: "append" | "clear" | "none",
) {
  const registration: { handoff: EditorHandoff | null } = { handoff: null };
  const hook = renderHook(() =>
    useCollabTileEditor({
      ...binding,
      editable: true,
      user: { name: "Synthetic", color: "#112233" },
      onCommentShortcut: null,
      anchorScope: null,
      placeholderText: "Start",
      titlePlaceholderText: "Title",
      registerHandoff: (handoff) => {
        registration.handoff = handoff;
        return () => {
          registration.handoff = null;
        };
      },
    }),
  );
  await waitFor(() => expect(hook.result.current).not.toBeNull());
  const editor = hook.result.current;
  const handoff = registration.handoff;
  if (editor === null || handoff === null)
    throw new Error("Expected editor and handoff");
  void act(() => {
    editor.registerPlugin(
      new Plugin({
        appendTransaction(transactions, _oldState, state) {
          if (
            normalization === "none" ||
            !transactions.some(
              (transaction) =>
                readCollaborationRebind(transaction) !== undefined,
            )
          )
            return null;
          if (normalization === "clear")
            return state.tr.delete(1, state.doc.content.size - 1);
          if (state.doc.textContent.endsWith("!")) return null;
          return state.tr.insertText("!", state.doc.content.size - 1);
        },
      }),
    );
  });
  return { editor, handoff, hook };
}

describe("transactional editor handoff", () => {
  it("refreshes the second prepared editor after the first normalizes the shared successor", async () => {
    const firstBody = body("old first");
    const secondBody = body("old second");
    const successor = body("secured");
    const first = await openEditor(firstBody, "append");
    const second = await openEditor(secondBody, "append");
    const writes: string[] = [];
    successor.doc.on("update", () => writes.push(successor.fragment.toJSON()));
    try {
      const firstInstall = first.handoff.prepareInstall(successor);
      const secondInstall = second.handoff.prepareInstall(successor);
      if (firstInstall === null || secondInstall === null)
        throw new Error("Expected both preparations");
      const views = [first.editor.view, second.editor.view];
      act(() => {
        firstInstall.install();
        secondInstall.install();
      });
      expect(first.hook.result.current).toBe(first.editor);
      expect(second.hook.result.current).toBe(second.editor);
      expect(first.editor.view).toBe(views[0]);
      expect(second.editor.view).toBe(views[1]);
      expect([
        first.editor.state.doc.textContent,
        second.editor.state.doc.textContent,
      ]).toEqual(["secured!", "secured!"]);
      expect(writes).toEqual(["<paragraph>secured!</paragraph>"]);
      expect([
        firstBody.fragment.toJSON(),
        secondBody.fragment.toJSON(),
      ]).toEqual([
        "<paragraph>old first</paragraph>",
        "<paragraph>old second</paragraph>",
      ]);
    } finally {
      first.hook.unmount();
      second.hook.unmount();
      for (const binding of [firstBody, secondBody, successor])
        binding.doc.destroy();
    }
  });

  it("rebuilds on the secured successor when stock write-back skips clearing to the default", async () => {
    const outgoing = body("old");
    const successor = body("secured");
    const outgoingBefore = Y.encodeStateAsUpdate(outgoing.doc);
    const successorBefore = Y.encodeStateAsUpdate(successor.doc);
    const { editor, handoff, hook } = await openEditor(outgoing, "clear");
    try {
      const proposal = handoff.prepareInstall(successor);
      if (proposal === null) throw new Error("Expected preparation");
      act(() => {
        let fault: unknown;
        try {
          proposal.install();
        } catch (error) {
          fault = error;
        }
        expect(fault).toEqual(
          new Error("Successor projection differs after normalization"),
        );
        proposal.fallback(fault);
      });
      expect(editor.isDestroyed).toBe(true);
      await waitFor(() =>
        expect(hook.result.current?.state.doc.textContent).toBe("secured"),
      );
      expect(Y.encodeStateAsUpdate(successor.doc)).toEqual(successorBefore);
      expect(Y.encodeStateAsUpdate(outgoing.doc)).toEqual(outgoingBefore);
    } finally {
      hook.unmount();
      outgoing.doc.destroy();
      successor.doc.destroy();
    }
  });

  it("installs the successor during a composition and keeps the composed text once", async () => {
    const outgoing = body("old");
    const { editor, handoff, hook } = await openEditor(outgoing, "none");
    const view = editor.view;
    const successor = { doc: null as Y.Doc | null };
    try {
      act(() => {
        startComposition(editor);
        composeText(editor, "olde");
      });
      expect(editor.view.composing).toBe(true);
      act(() => {
        expect(handoff.drain()).toBe(true);
      });
      expect(outgoing.fragment.toJSON()).toBe("<paragraph>olde</paragraph>");
      const candidate = copyOf(outgoing);
      successor.doc = candidate.doc;
      const proposal = handoff.prepareInstall(candidate);
      if (proposal === null) throw new Error("Expected preparation");
      act(() => proposal.install());
      expect(editor.view).toBe(view);
      expect(editor.view.composing).toBe(true);
      expect(editor.isDestroyed).toBe(false);
      act(() => composeText(editor, "olden"));
      act(() => endComposition(editor, "olden"));
      await waitFor(() =>
        expect(candidate.fragment.toJSON()).toBe(
          "<paragraph>olden</paragraph>",
        ),
      );
      expect(editor.state.doc.textContent).toBe("olden");
      expect(outgoing.fragment.toJSON()).toBe("<paragraph>olde</paragraph>");
    } finally {
      hook.unmount();
      outgoing.doc.destroy();
      successor.doc?.destroy();
    }
  });

  it("rebuilds an install that threw only after the composition ends", async () => {
    const outgoing = body("old");
    const successor = body("secured");
    const { editor, handoff, hook } = await openEditor(outgoing, "clear");
    const attempt = () => {
      if (!handoff.drain()) return;
      const proposal = handoff.prepareInstall(successor);
      if (proposal === null) return;
      try {
        proposal.install();
      } catch (error) {
        proposal.fallback(error);
      }
    };
    const stop = handoff.onInputSettled(() => act(attempt));
    try {
      act(() => {
        startComposition(editor);
        composeText(editor, "olde");
      });
      act(attempt);
      expect(editor.view.composing).toBe(true);
      expect(editor.isDestroyed).toBe(false);
      expect(handoff.prepareInstall(successor)).toBeNull();
      act(() => endComposition(editor, "olde"));
      await waitFor(() => expect(editor.isDestroyed).toBe(true));
      await waitFor(() =>
        expect(hook.result.current?.state.doc.textContent).toBe("secured"),
      );
    } finally {
      stop();
      hook.unmount();
      outgoing.doc.destroy();
      successor.doc.destroy();
    }
  });

  it.each([
    "root dispatch sibling",
    "root dispatch target",
    "normalization observer",
  ])("falls back after a foreign successor write during %s", async (phase) => {
    const outgoing = body("old");
    const successor = body("secured");
    const writeToTarget = phase === "root dispatch target";
    const { editor, handoff, hook } = await openEditor(
      outgoing,
      writeToTarget ? "none" : "append",
    );
    const sibling = successor.doc.getText("sibling");
    const beforePublication =
      phase === "root dispatch sibling" || writeToTarget;
    const foreignWrite = () => {
      if (writeToTarget) {
        const paragraph = successor.fragment.get(0);
        const text =
          paragraph instanceof Y.XmlElement ? paragraph.get(0) : undefined;
        if (!(text instanceof Y.XmlText))
          throw new Error("Expected successor text");
        successor.doc.transact(
          () => text.insert(text.length, " peer"),
          ySyncPluginKey,
        );
        return;
      }
      if (sibling.length === 0)
        successor.doc.transact(
          () => sibling.insert(0, "foreign"),
          ySyncPluginKey,
        );
    };
    try {
      const proposal = handoff.prepareInstall(successor);
      if (proposal === null) throw new Error("Expected preparation");
      if (beforePublication) {
        editor.on("beforeTransaction", ({ transaction }) => {
          if (readCollaborationRebind(transaction) !== undefined)
            foreignWrite();
        });
      } else successor.doc.on("update", foreignWrite);
      act(() => {
        let fault: unknown;
        try {
          proposal.install();
        } catch (error) {
          fault = error;
        }
        expect(fault).toEqual(new Error("Binding changed during handoff"));
        proposal.fallback(fault);
      });
      expect(editor.isDestroyed).toBe(true);
      const expectedText =
        "secured" +
        (beforePublication ? "" : "!") +
        (writeToTarget ? " peer" : "");
      await waitFor(() =>
        expect(hook.result.current?.state.doc.textContent).toBe(expectedText),
      );
      expect(sibling.toJSON()).toBe(writeToTarget ? "" : "foreign");
      expect(outgoing.fragment.toJSON()).toBe("<paragraph>old</paragraph>");
    } finally {
      successor.doc.off("update", foreignWrite);
      hook.unmount();
      outgoing.doc.destroy();
      successor.doc.destroy();
    }
  });

  it("falls back with the peer text when an update listener advances the normalized successor", async () => {
    const outgoing = body("old");
    const successor = body("secured");
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(successor.doc));
    const basis = Y.encodeStateVector(successor.doc);
    const paragraph = peer.getXmlFragment("default").get(0);
    const text =
      paragraph instanceof Y.XmlElement ? paragraph.get(0) : undefined;
    if (!(text instanceof Y.XmlText)) throw new Error("Expected peer text");
    text.insert(0, "Peer ");
    const peerFrame = Y.encodeStateAsUpdate(peer, basis);
    const { editor, handoff, hook } = await openEditor(outgoing, "append");
    const writes: [boolean, string][] = [];
    const onUpdate = (
      _update: Uint8Array,
      _origin: unknown,
      doc: Y.Doc,
      transaction: Y.Transaction,
    ) => {
      writes.push([transaction.local, successor.fragment.toJSON()]);
      if (writes.length === 1) Y.applyUpdate(doc, peerFrame, "synthetic peer");
    };
    try {
      const proposal = handoff.prepareInstall(successor);
      if (proposal === null) throw new Error("Expected preparation");
      successor.doc.on("update", onUpdate);
      act(() => {
        let fault: unknown;
        try {
          proposal.install();
        } catch (error) {
          fault = error;
        }
        expect(fault).toEqual(
          new Error("Successor projection differs after normalization"),
        );
        proposal.fallback(fault);
      });
      expect(editor.isDestroyed).toBe(true);
      await waitFor(() =>
        expect(hook.result.current?.state.doc.textContent).toBe(
          "Peer secured!",
        ),
      );
      expect(successor.fragment.toJSON()).toBe(
        "<paragraph>Peer secured!</paragraph>",
      );
      expect(writes).toEqual([
        [true, "<paragraph>secured!</paragraph>"],
        [false, "<paragraph>Peer secured!</paragraph>"],
      ]);
      expect(outgoing.fragment.toJSON()).toBe("<paragraph>old</paragraph>");
    } finally {
      successor.doc.off("update", onUpdate);
      hook.unmount();
      peer.destroy();
      outgoing.doc.destroy();
      successor.doc.destroy();
    }
  });

  it("installs a nonidentical projection through the retained view and ordinary transaction path", async () => {
    const outgoing = body("old body");
    const successor = body("new body");
    const handoff: { current: EditorHandoff | null } = { current: null };
    const hook = renderHook(() =>
      useCollabTileEditor({
        ...outgoing,
        editable: true,
        user: { name: "Synthetic", color: "#112233" },
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
        registerHandoff: (value) => {
          handoff.current = value;
          return () => {
            handoff.current = null;
          };
        },
      }),
    );
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const editor = hook.result.current;
    if (editor === null || handoff.current === null)
      throw new Error("Expected editor and handoff");
    const view = editor.view;
    let ordinaryUpdates = 0;
    editor.on("update", () => {
      ordinaryUpdates += 1;
    });
    const metadata: unknown[] = [];
    let pluginViews = 0;
    let pluginViewDestroys = 0;
    act(() => {
      editor.registerPlugin(
        new Plugin({
          state: {
            init: () => 0,
            apply: (transaction, value) => {
              if (transaction.docChanged)
                metadata.push(transaction.getMeta(ySyncPluginKey));
              return value + Number(transaction.docChanged);
            },
          },
          view: () => {
            pluginViews += 1;
            return {
              destroy: () => {
                pluginViewDestroys += 1;
              },
            };
          },
        }),
      );
    });
    expect(pluginViews).toBe(1);
    let transactions = 0;
    const onTransaction = () => {
      transactions += 1;
    };
    editor.on("transaction", onTransaction);
    const prepared = handoff.current.prepareInstall(successor);
    if (prepared === null) throw new Error("Expected prepared install");
    metadata.length = 0;
    const before = transactions;
    act(() => prepared.install());
    expect(editor.view).toBe(view);
    expect(editor.view.state.doc.textContent).toBe("new body");
    expect(transactions - before).toBe(1);
    expect(metadata).toEqual([{ isChangeOrigin: true }]);
    expect(pluginViews).toBe(1);
    expect(pluginViewDestroys).toBe(0);
    expect(ordinaryUpdates).toBeGreaterThan(0);
    expect(JSON.stringify(outgoing.fragment.toJSON())).toContain("old body");
    expect(JSON.stringify(successor.fragment.toJSON())).toContain("new body");
    act(() =>
      editor.view.dispatch(
        editor.state.tr.insertText("!", editor.state.doc.content.size - 1),
      ),
    );
    expect(JSON.stringify(successor.fragment.toJSON())).toContain("new body!");
    expect(JSON.stringify(outgoing.fragment.toJSON())).toContain("old body");
    hook.unmount();
    outgoing.awareness.destroy();
    successor.awareness.destroy();
    outgoing.doc.destroy();
    successor.doc.destroy();
  });

  it("keeps undo on successor edits and sends the first key to the successor once", async () => {
    const outgoing = body("old");
    const successor = body("next");
    const handoff: { current: EditorHandoff | null } = { current: null };
    const hook = renderHook(() =>
      useCollabTileEditor({
        ...outgoing,
        editable: true,
        user: { name: "Synthetic", color: "#112233" },
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
        registerHandoff: (value) => {
          handoff.current = value;
          return () => {
            handoff.current = null;
          };
        },
      }),
    );
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const editor = hook.result.current;
    if (editor === null || handoff.current === null)
      throw new Error("Expected editor and handoff");
    const install = handoff.current.prepareInstall(successor);
    if (install === null) throw new Error("Expected prepared install");
    act(() => install.install());
    act(() => editor.view.dispatch(editor.view.state.tr.insertText("!", 5)));
    expect(JSON.stringify(successor.fragment.toJSON())).toContain("next!");
    expect(JSON.stringify(outgoing.fragment.toJSON())).toContain("old");
    act(() => {
      editor.commands.undo();
    });
    expect(editor.state.doc.textContent).toBe("next");
    expect(JSON.stringify(outgoing.fragment.toJSON())).toContain("old");
    hook.unmount();
    outgoing.awareness.destroy();
    successor.awareness.destroy();
    outgoing.doc.destroy();
    successor.doc.destroy();
  });

  it("uses a metadata-only transaction for an identical projection while notifying its recipient", async () => {
    const outgoing = body("same");
    const successor = body("same");
    const handoff: { current: EditorHandoff | null } = { current: null };
    const hook = renderHook(() =>
      useCollabTileEditor({
        ...outgoing,
        editable: true,
        user: { name: "Synthetic", color: "#112233" },
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText: "Start",
        titlePlaceholderText: "Title",
        registerHandoff: (value) => {
          handoff.current = value;
          return () => {
            handoff.current = null;
          };
        },
      }),
    );
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const editor = hook.result.current;
    if (editor === null || handoff.current === null)
      throw new Error("Expected editor and handoff");
    const view = editor.view;
    const received: Transaction[] = [];
    const recipient = ({ transaction }: { transaction: Transaction }) => {
      received.push(transaction);
    };
    editor.on("transaction", recipient);
    const install = handoff.current.prepareInstall(successor);
    if (install === null) throw new Error("Expected prepared install");
    act(() => install.install());
    expect(editor.view).toBe(view);
    expect(editor.state.doc.textContent).toBe("same");
    expect(received).toHaveLength(1);
    expect(received[0]?.docChanged).toBe(false);
    act(() => editor.view.dispatch(editor.view.state.tr.insertText("!", 5)));
    expect(JSON.stringify(successor.fragment.toJSON())).toContain("same!");
    expect(JSON.stringify(outgoing.fragment.toJSON())).toContain("same");
    hook.unmount();
    outgoing.awareness.destroy();
    successor.awareness.destroy();
    outgoing.doc.destroy();
    successor.doc.destroy();
  });
});
