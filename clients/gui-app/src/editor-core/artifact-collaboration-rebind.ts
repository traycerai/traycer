import {
  Plugin,
  PluginKey,
  type EditorState,
  type PluginView,
  type Transaction,
} from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { ProsemirrorBinding, ySyncPluginKey } from "@tiptap/y-tiptap";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Range } from "@tiptap/core";

type CollaborationDelegateName = "sync" | "undo" | "cursor" | "awareness";
type CollaborationDelegates = Record<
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
const bindingDelegates = new WeakMap<
  ProsemirrorBinding,
  CollaborationDelegates
>();
type RebindActivation = Pick<
  CollaborationRebind,
  "assertFresh" | "candidate" | "withWriteback"
>;
const pendingActivations = new WeakMap<Plugin<unknown>, RebindActivation>();

function syncBinding(value: unknown): ProsemirrorBinding | undefined {
  if (
    typeof value === "object" &&
    value !== null &&
    "binding" in value &&
    value.binding instanceof ProsemirrorBinding
  ) {
    return value.binding;
  }
  return undefined;
}

function registerRebind(value: unknown, rebind: CollaborationRebind): void {
  const binding = syncBinding(value);
  if (binding === undefined)
    throw new Error("Invalid collaboration sync state");
  const {
    sync,
    undo,
    cursor,
    awareness,
    assertFresh,
    candidate,
    withWriteback,
  } = rebind;
  const delegates = { sync, undo, cursor, awareness };
  bindingDelegates.set(binding, delegates);
  const activation = { assertFresh, candidate, withWriteback };
  for (const delegate of Object.values(delegates)) {
    pendingActivations.set(delegate, activation);
  }
}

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
  let initialConfig: Parameters<typeof initialField.init>[0] | null = null;
  // beforeTransaction can dispatch again while the view still has the old
  // state. Route by its binding, which remains stable across reconfiguration.
  const delegateFor = (state: EditorState): Plugin<unknown> => {
    const binding = syncBinding(ySyncPluginKey.getState(state));
    return (
      (binding === undefined
        ? undefined
        : bindingDelegates.get(binding)?.[name]) ?? initial
    );
  };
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
          const fresh: unknown = next.spec.state.init.call(
            next,
            initialConfig,
            newState,
          );
          // The sync state must expose the remote-origin marker on this change.
          if (name !== "sync") return fresh;
          registerRebind(fresh, replacement);
          const value: unknown = next.spec.state.apply.call(
            next,
            transaction,
            fresh,
            oldState,
            newState,
          );
          return value;
        }
        const delegate = delegateFor(oldState);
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
      let current = delegateFor(view.state);
      let inner: PluginView | undefined;
      const detach = () => {
        const retiring = inner;
        inner = undefined;
        retiring?.destroy?.();
      };
      const mount = (nextView: EditorView, previous: EditorState) => {
        const delegate = current;
        inner = delegate.spec.view?.(nextView);
        const activation = pendingActivations.get(delegate);
        pendingActivations.delete(delegate);
        if (activation === undefined) return;
        activation.assertFresh();
        const update = () => inner?.update?.(nextView, previous);
        // Only the view that published a cursor can clear it on blur or close.
        if (name === "cursor") {
          update();
          activation.assertFresh();
          return;
        }
        if (name !== "sync") return;
        if (nextView.state.doc.eq(activation.candidate)) {
          const binding = syncBinding(ySyncPluginKey.getState(nextView.state));
          if (binding === undefined)
            throw new Error("Missing successor binding");
          // Prime the stock sync view for a first edit that clears the body.
          // The mutex suppresses its nested write of the remote projection.
          binding.mux(update);
        } else {
          // Appended normalization is an ordinary successor edit.
          activation.withWriteback(update);
        }
        activation.assertFresh();
      };
      try {
        mount(view, view.state);
      } catch (error) {
        detach();
        throw error;
      }
      let entries = installedViews.get(view);
      if (entries === undefined) {
        entries = new Set();
        installedViews.set(view, entries);
      }
      entries.add(detach);
      const registered = entries;
      return {
        update(nextView, previous) {
          const delegate = delegateFor(nextView.state);
          if (current !== delegate) {
            current = delegate;
            detach();
            mount(nextView, previous);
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
