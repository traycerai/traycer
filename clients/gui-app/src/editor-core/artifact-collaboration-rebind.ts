import {
  Plugin,
  PluginKey,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type { ProsemirrorBinding } from "@tiptap/y-tiptap";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Range } from "@tiptap/core";

export type CollaborationDelegateName =
  | "sync"
  | "undo"
  | "cursor"
  | "awareness";
export type CollaborationDelegates = Record<
  CollaborationDelegateName,
  Plugin<unknown>
>;
export type CollaborationRebind = CollaborationDelegates & {
  readonly outgoing: ProsemirrorBinding;
  readonly assertFresh: () => void;
  readonly candidate: ProseMirrorNode;
  readonly withWriteback: (write: () => void) => void;
  readonly anchors: Map<symbol, Range | null>;
};

/** Internal metadata for the one transaction that switches collaboration. */
export const artifactCollaborationRebindKey =
  new PluginKey<CollaborationRebind>("artifactCollaborationRebind");
export function readCollaborationRebind(
  transaction: Transaction,
): CollaborationRebind | undefined {
  const value: unknown = transaction.getMeta(artifactCollaborationRebindKey);
  return value as CollaborationRebind | undefined;
}
const installedViews = new WeakMap<EditorView, Set<() => void>>();

/** Retire outgoing collaboration observers before publishing the new state. */
export function detachCollaborationViews(view: EditorView): void {
  for (const detach of installedViews.get(view) ?? []) detach();
}

/** Stable plugin identity, with only the underlying collaboration view rebound. */
export function rebindableCollaborationPlugin(
  initial: Plugin<unknown>,
  name: CollaborationDelegateName,
): Plugin<unknown> {
  const initialField = initial.spec.state;
  if (initialField === undefined)
    throw new Error("Collaboration plugin has no state field");
  let delegate = initial;
  let assertFresh: (() => void) | null = null;
  let currentRebind: CollaborationRebind | null = null;
  let initialConfig: Parameters<typeof initialField.init>[0] | null = null;
  return new Plugin({
    ...initial.spec,
    state: {
      init(config, state) {
        initialConfig = config;
        const value: unknown = initialField.init.call(initial, config, state);
        return value;
      },
      apply(
        transaction: Transaction,
        value: unknown,
        oldState: EditorState,
        newState: EditorState,
      ) {
        const replacement = readCollaborationRebind(transaction);
        if (replacement !== undefined) {
          const next: unknown = Reflect.get(replacement, name);
          if (
            !(next instanceof Plugin) ||
            next.spec.state === undefined ||
            initialConfig === null
          )
            throw new Error("Invalid collaboration rebind");
          delegate = next;
          currentRebind = replacement;
          assertFresh = replacement.assertFresh;
          const fresh: unknown = next.spec.state.init.call(
            next,
            initialConfig,
            newState,
          );
          // The sync state must expose the remote-origin marker on this change.
          if (name !== "sync") return fresh;
          const value: unknown = next.spec.state.apply.call(
            next,
            transaction,
            fresh,
            oldState,
            newState,
          );
          return value;
        }
        const field = delegate.spec.state;
        if (field === undefined)
          throw new Error("Collaboration plugin lost its state field");
        const nextValue: unknown = field.apply.call(
          delegate,
          transaction,
          value,
          oldState,
          newState,
        );
        return nextValue;
      },
    },
    view(view: EditorView) {
      let current = delegate;
      let inner = current.spec.view?.(view);
      const detach = () => {
        const retiring = inner;
        inner = undefined;
        retiring?.destroy?.();
      };
      let entries = installedViews.get(view);
      if (entries === undefined) {
        entries = new Set();
        installedViews.set(view, entries);
      }
      entries.add(detach);
      const registered = entries;
      return {
        update(nextView, previous) {
          if (current !== delegate) {
            detach();
            current = delegate;
            inner = current.spec.view?.(nextView);
            assertFresh?.();
            // The root projection is remote. Appended normalization is an
            // ordinary successor edit and must be written by the new binding.
            if (
              name === "sync" &&
              currentRebind !== null &&
              !nextView.state.doc.eq(currentRebind.candidate)
            ) {
              currentRebind.withWriteback(() =>
                inner?.update?.(nextView, previous),
              );
              assertFresh?.();
            }
            return;
          }
          inner?.update?.(nextView, previous);
        },
        destroy() {
          detach();
          registered.delete(detach);
          if (registered.size === 0) installedViews.delete(view);
        },
      };
    },
  });
}
