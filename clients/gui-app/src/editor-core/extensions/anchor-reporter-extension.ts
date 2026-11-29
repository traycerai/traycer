/**
 * AnchorReporter - Tiptap extension that pushes the live `threadAnchor`
 * mark positions out of the editor at mount and whenever the doc changes. Replaces
 * the previous imperative `useEffect(editor.on('update'), ...)` wiring in
 * `collab-tile-body.tsx` with a declarative ProseMirror plugin so the
 * subscription lives next to the editor instance and tears down with it.
 *
 * The reporter does NOT touch the Y.Doc directly - it inspects the local
 * ProseMirror state, which is what comment overlays must align to. Any
 * change to the live `threadAnchor` mark set (insert / delete / move via
 * upstream Y update or local edit) is surfaced here.
 *
 * Output is keyed by `(epicId, artifactId)` so multiple tiles for sibling
 * artifacts in the same Epic don't collide.
 */
import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import {
  scanThreadAnchorsFromDoc,
  type AnchorPositionMap,
} from "@/lib/comments/comment-filter-utils";

export interface AnchorReporterOptions {
  /** Stable Epic id; used by the report callback as a partition key. */
  readonly epicId: string;
  /** Stable artifact id; used by the report callback as a partition key. */
  readonly artifactId: string;
  /** Receives the latest anchor map. Identity-equal results are NOT filtered
   *  here - the receiver should de-dupe (the `useAnchorPositionsStore`
   *  already shallow-compares before re-emitting). */
  readonly onAnchorsChanged: (
    epicId: string,
    artifactId: string,
    anchors: AnchorPositionMap,
  ) => void;
}

const PLUGIN_KEY = new PluginKey("anchorReporter");

export const AnchorReporter = Extension.create<AnchorReporterOptions>({
  name: "anchorReporter",

  addOptions() {
    return {
      epicId: "",
      artifactId: "",
      onAnchorsChanged: () => undefined,
    };
  },

  addProseMirrorPlugins() {
    const { epicId, artifactId, onAnchorsChanged } = this.options;
    return [
      new Plugin({
        key: PLUGIN_KEY,
        view: (view) => {
          const report = (doc: ProseMirrorNode) => {
            onAnchorsChanged(epicId, artifactId, scanThreadAnchorsFromDoc(doc));
          };

          report(view.state.doc);
          return {
            update: (currentView, prevState) => {
              if (prevState.doc === currentView.state.doc) return;
              report(currentView.state.doc);
            },
          };
        },
      }),
    ];
  },
});
