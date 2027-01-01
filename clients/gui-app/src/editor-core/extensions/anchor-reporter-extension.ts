/**
 * Report threadAnchor positions on mount and document changes from local
 * ProseMirror state so overlays match the view. The plugin shares its
 * lifetime with the editor. Partition by stable epicId and artifactId
 * to separate sibling tiles.
 */
import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import {
  scanThreadAnchorsFromDoc,
  type AnchorPositionMap,
} from "@/lib/comments/comment-filter-utils";

export interface AnchorReporterOptions {
  readonly epicId: string;
  readonly artifactId: string;
  /** Owns the report for this editor view until it is destroyed. */
  readonly openReporter: (
    epicId: string,
    artifactId: string,
  ) => {
    report(anchors: AnchorPositionMap): void;
    close(): void;
  };
}

const PLUGIN_KEY = new PluginKey("anchorReporter");

export const AnchorReporter = Extension.create<AnchorReporterOptions>({
  name: "anchorReporter",

  addOptions() {
    return {
      epicId: "",
      artifactId: "",
      openReporter: () => ({
        report: () => undefined,
        close: () => undefined,
      }),
    };
  },

  addProseMirrorPlugins() {
    const { epicId, artifactId, openReporter } = this.options;
    return [
      new Plugin({
        key: PLUGIN_KEY,
        view: (view) => {
          const reporter = openReporter(epicId, artifactId);
          const report = (doc: ProseMirrorNode) => {
            reporter.report(scanThreadAnchorsFromDoc(doc));
          };

          report(view.state.doc);
          return {
            update: (currentView, prevState) => {
              if (prevState.doc === currentView.state.doc) return;
              report(currentView.state.doc);
            },
            destroy: () => reporter.close(),
          };
        },
      }),
    ];
  },
});
