export const htmlArtifactQueryKeys = {
  /** Objects are immutable, so their hashes are the whole question. */
  commentMarkers: (
    pages: readonly {
      readonly captured: { readonly sha256: string };
      readonly live: { readonly sha256: string };
    }[],
  ) =>
    [
      "htmlArtifact.commentMarkers",
      pages.map((page) => [page.captured.sha256, page.live.sha256]),
    ] as const,
};
