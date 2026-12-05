# PR 4818 cold review

**Request changes for one P2 viewport regression.** The live PR and branch both point to `9533f0f334d33f2745eb581218346b31b818aed9`. The live PR base, integration branch and merge base agree at `96d281786c20833d3261232d0376368d17d565f9`.

## P2 · Swapping the document scrolls past an unchanged diagram

The production call path is `CollabTileBodyEditor` passing its actual scroll container to `useCollabTileEditor`, then the registered install capturing and restoring the viewport. When the top of the viewport is inside the upper half of a Mermaid atom, ProseMirror's coordinate hit lands before the atom. `TextSelection.near` selects the atom, whose selection head is after it. The capture measures the position before the atom but maps the position after it. Restoration takes the difference between those distinct positions and scrolls the container by roughly the block height, even when only text well below the viewport changed.

The Electron fixture uses the production hook, the real ProseMirror view and Mermaid node view, a 220 px diagram and a normal scrollable container. An independent successor changed only the trailing text. The hit was at position 22, the selection head was 23, and the computed offset was 236 px. The retained editor moved from scrollTop 63 to 299. The ordinary Yjs control applied the same text change and stayed at 63. Final ProseMirror contents matched, the original view was retained, and the successor owned the retained binding.

Use the same document position for the pre-install coordinate and the position passed to the mapping. Mapping the coordinate hit directly preserves the side of the atom chosen by ProseMirror. Cover an edit below an untouched atom with the viewport starting inside the atom.

- [Capture](../../clients/gui-app/src/components/epic-canvas/renderers/use-collab-tile-editor.ts#L134)
- [Restoration](../../clients/gui-app/src/components/epic-canvas/renderers/use-collab-tile-editor.ts#L575)
- [Production scroller](../../clients/gui-app/src/components/epic-canvas/renderers/collab-tile-body.tsx#L1013)
- [Electron test fixture](browser/viewport.tsx)
- [Exact Electron result](browser/result.log)

## Validation

- 26 changed test files and four neighboring files ran individually. All 249 cases passed. They cover first Cut with editable and initially read-only views, first successor key and undo, unread body input and composition gates, genuine permission loss and focused editing while changing server, real hidden composer restoration, anchor and gesture parity, and Mermaid timer and retained source behavior.
- The independent stock TrailingNode probe passed. Two registrations on one outgoing document prepared before either installed against one successor. Both original views survived, exactly one successor normalization was written, and a subsequent edit from the second view reached both views on the successor. The outgoing Yjs snapshot stayed byte-identical. See [the probe](stock-normalization.probe.test.tsx) and [its log](stock-normalization.log).
- The no-append stock sync priming runs under the successor binding mutex. The Cut cases saw zero install transactions, then exactly one successor write. Hidden draft restoration legitimately opened an empty Yjs transaction and emitted zero body updates. The hook's empty-transaction check covers changed types, the delete set and the state-vector delta.
- For an actual append the post-stock projection is compared with the installed ProseMirror document before the root Tiptap transaction notification. The synthetic update-listener mismatch probe falls back with the peer's text intact. The source trace of worker message delivery and renderer body listeners agrees with the stated task invariant. No finding relies on inbound application from inside a local Yjs `beforeTransaction` listener.
- `git diff --check` passed. No tracked edits, CI, full compile, full build, full lint or full test suite.

The Electron result proves this viewport case in a synthetic fixture. Native IME, native drag delivery, other real-layout cases and live server transitions remain outside this review. T2 owns custody, replay and delayed acknowledgements.
