# Electron table viewport fixture document equality

The two mounted editors have identical final ProseMirror JSON in both table fixtures. The earlier `equalFinalDoc: false` field came from calling `swap.editor.state.doc.eq(control.editor.state.doc)` across two Tiptap schemas. Each editor allocates its own ProseMirror schema. ProseMirror's `Node.eq` checks `NodeType` object identity in `hasMarkup`, so the comparison already returns false at mount, before any local or peer edits. Serializing both documents, or decoding the ordinary document into the handoff editor's schema before calling `eq`, returns true at mount, after the local edits, on the raw merge, and after repair.

Both arms intentionally exercise the same edits. In the concurrent fixture each editor adds a row after the second row and receives the same peer frame deleting column two. In the single-cell fixture both arms receive the deletion of cell two from row two of their respective clones.

| Fixture | Raw merged table in both arms | Final PM table in both arms and successor Yjs projection | Ordinary Yjs projection immediately after applying the frame |
| --- | --- | --- | --- |
| Concurrent row add and column delete | `[["Cell A"], ["Cell C"], ["", ""]]` | `[["Cell A", ""], ["", "Cell C"], ["", ""]]` | `[["Cell A"], ["Cell C"], ["", ""]]` |
| Single-cell deletion | `[["Cell A", "Cell B"], ["Cell C"]]` | `[["Cell A", "Cell B"], ["Cell C", ""]]` | `[["Cell A", "Cell B"], ["Cell C"]]` |

No final PM node differs between arms. Each root transaction's document equals its own raw Yjs projection. Both arms append a real `fixTablesKey` transaction. In both fixtures the normalized handoff view equals a fresh `readArtifactDocument` projection of the secured successor with the handoff editor's schema. For the ordinary binding, the immediate Yjs read still has the raw ragged rows. Stock y-tiptap's peer observer dispatches the replacement inside `binding.mux` (`dist/y-tiptap.js:764–807`), and the sync view's nested PM→Y write also takes that mutex (`dist/y-tiptap.js:268–273`). The handoff dispatch executes outside the incoming observer and explicitly lets the stock sync view write the appended repair (`artifact-collaboration-rebind.ts:169–187`). This is a durability difference at that point in the ordinary-peer path. The applied PM documents match.

Evidence is in `concurrent.json` and `single-cell.json` beside this file. Each includes full PM JSON for the raw merges, final view docs and persisted projections, plus the root and appended transactions. Both isolated Electron runs completed successfully with lane TMPDIR.

## PR body wording

The real Electron viewport probe showed the same final ProseMirror JSON for ordinary peer updates and handoffs after table repair, and the repaired handoff document matched a fresh projection of the secured successor. The probe's original cross-editor `Node.eq` result reflected separate schema instances. Both views kept the same reading position through the repair.
