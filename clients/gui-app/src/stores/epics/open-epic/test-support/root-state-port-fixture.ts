/**
 * The index-lane record members, inert, for hand-built `OpenEpicStoreHandle`
 * fixtures: a handle with no index lane reads every artifact from its
 * projection and has no row to hold.
 *
 * `OpenEpicStoreHandle` is a type test fixtures MIRROR by hand, so every member
 * added to it is a compile error at each of them. Spreading this means the next
 * member lands here and nowhere else.
 */
export const INERT_ARTIFACT_RECORDS = {
  pinnedArtifactRecordIn: (): null => null,
  holdArtifactRecord: (): (() => void) => () => undefined,
  refreshArtifactRecord: (): void => undefined,
  subscribeArtifactRecords: (): (() => void) => () => undefined,
};
