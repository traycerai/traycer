import type {
  BodyEditorBinding,
  BodyEditorHandoff,
  OpenEpicStoreHandle,
  PreparedBodyEditorInstall,
} from "@/stores/epics/open-epic/store";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";

export interface RecordingBodyEditorHandoff {
  readonly handoff: BodyEditorHandoff;
  readonly outgoing: BodyEditorBinding;
  installed(): BodyEditorBinding | null;
  notifyInputSettled(): void;
  unregister(): void;
}

/** Register the mounted editor contract without replacing its real body store. */
export function registerRecordingBodyEditorHandoff(
  source: OpenEpicStoreHandle,
  artifactId: string,
  drain: () => boolean,
): RecordingBodyEditorHandoff {
  const state = source.store.getState();
  const fragment = state.getArtifactFragment(artifactId);
  assertTestFixture(fragment, "expected the outgoing artifact fragment");
  const doc = fragment.doc;
  assertTestFixture(doc, "expected the outgoing fragment document");
  const awareness = state.getArtifactBodyAwareness(artifactId);
  assertTestFixture(awareness, "expected the outgoing awareness");
  const outgoing: BodyEditorBinding = { doc, fragment, awareness };
  let currentBinding = outgoing;
  let installedBinding: BodyEditorBinding | null = null;
  const inputListeners = new Set<() => void>();
  const handoff: BodyEditorHandoff = {
    drain,
    // Input this rig's drain holds back is a composition still open.
    composing: () => !drain(),
    onInputSettled: (listener) => {
      inputListeners.add(listener);
      return () => inputListeners.delete(listener);
    },
    ownsBinding: (binding) =>
      binding.doc === currentBinding.doc &&
      binding.fragment === currentBinding.fragment &&
      binding.awareness === currentBinding.awareness,
    prepareInstall: (binding): PreparedBodyEditorInstall => ({
      install: () => {
        currentBinding = binding;
        installedBinding = binding;
      },
      fallback: (error) => {
        throw error;
      },
      dispose: () => undefined,
    }),
  };
  const unregister = source.registerBodyEditorInstall?.(artifactId, handoff);
  assertTestFixture(unregister, "expected store handoff registration");
  return {
    handoff,
    outgoing,
    installed: () => installedBinding,
    notifyInputSettled: () => {
      for (const listener of [...inputListeners]) listener();
    },
    unregister,
  };
}
