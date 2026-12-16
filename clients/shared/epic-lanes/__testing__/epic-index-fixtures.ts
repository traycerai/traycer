/**
 * Index rows, level keys and a wired adapter for tests of the index lane, so
 * the shared and the app's tests build the same fixtures.
 */
import type {
  EpicIndexActivity,
  EpicIndexArtifact,
  EpicIndexDeletedArtifact,
  EpicIndexFilter,
  EpicIndexLevelKey,
  EpicIndexPosition,
  EpicIndexReadMarks,
  EpicIndexSort,
} from "@traycer/protocol/host/epic/index-subscribe";
import { EpicIndexStreamClient } from "../../host-transport/epic-index-stream-client";
import {
  createEpicIndexLaneAdapter,
  type EpicIndexLaneAdapter,
  type EpicIndexLaneEvent,
  type EpicIndexRange,
  type EpicIndexStreamClientFactory,
} from "../epic-index-lane-adapter";
import type { FakeEpicIndexLane, FakeIndexEntry } from "./fake-epic-index-lane";

export const NO_FILTER: EpicIndexFilter = {
  statuses: [],
  kinds: [],
  read: "all",
};

export const SORT_BY_NAME: EpicIndexSort = {
  field: "name",
  direction: "asc",
};

export function levelKey(
  position: EpicIndexPosition,
  sort: EpicIndexSort,
  filter: EpicIndexFilter,
): EpicIndexLevelKey {
  return { position, sort, filter };
}

/** The task root, by name, unfiltered. */
export const ROOT_LEVEL: EpicIndexLevelKey = levelKey(
  { kind: "root" },
  SORT_BY_NAME,
  NO_FILTER,
);

export const UNREAD_ROOT_LEVEL: EpicIndexLevelKey = levelKey(
  { kind: "root" },
  SORT_BY_NAME,
  { ...NO_FILTER, read: "unread" },
);

export interface EntryFields {
  readonly title: string;
  readonly parentId: string | null;
  readonly relativePath: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly activity: EpicIndexActivity | null;
  readonly kind: EpicIndexArtifact["kind"];
}

const SHA = "a".repeat(64);

/** A live artifact; `overrides` change the fields a case cares about. */
export function entryOf(
  id: string,
  overrides: Partial<EntryFields>,
): FakeIndexEntry {
  const fields: EntryFields = {
    title: id,
    parentId: null,
    relativePath: null,
    createdAt: 1,
    updatedAt: 1,
    activity: null,
    kind: "spec",
    ...overrides,
  };
  const common = {
    id,
    title: fields.title,
    parentId: fields.parentId,
    folderName: id,
    layout: "file" as const,
    relativePath: fields.relativePath,
    createdAt: fields.createdAt,
    updatedAt: fields.updatedAt,
    createdManually: false,
  };
  const artifact: EpicIndexArtifact =
    fields.kind === "ticket" || fields.kind === "story"
      ? { ...common, kind: fields.kind, status: 0, assignee: "" }
      : { ...common, kind: fields.kind };
  return {
    artifact,
    activity: fields.activity,
    content:
      fields.kind === "file"
        ? {
            refs: "object",
            object: {
              sha256: SHA,
              byteLength: 12,
              mediaType: "text/plain",
              status: "published",
            },
          }
        : null,
  };
}

export function markerOf(id: string): EpicIndexDeletedArtifact {
  return {
    kind: "spec",
    id,
    title: id,
    parentId: null,
    folderName: null,
    createdAt: null,
    createdManually: false,
    deletedAt: 5,
  };
}

/** `count` root artifacts named `a000`, `a001`, ... so name order is id order. */
export function rootEntries(count: number): FakeIndexEntry[] {
  return Array.from({ length: count }, (_, index) =>
    entryOf(`a${String(index).padStart(5, "0")}`, {}),
  );
}

export interface WiredIndexLane {
  readonly adapter: EpicIndexLaneAdapter;
  readonly events: EpicIndexLaneEvent[];
  eventsOfKind<Kind extends EpicIndexLaneEvent["kind"]>(
    kind: Kind,
  ): Extract<EpicIndexLaneEvent, { readonly kind: Kind }>[];
}

export interface WireOptions {
  readonly readMarks: () => EpicIndexReadMarks | null;
  /** Revisions the consumer holds; `null` when it holds none. */
  readonly heldRevision: (
    key: EpicIndexLevelKey,
    range: EpicIndexRange,
  ) => string | null;
}

/** The factory a session or an adapter opens its stream client with, over `lane`. */
export function indexStreamClientFactory(
  lane: FakeEpicIndexLane,
): EpicIndexStreamClientFactory {
  return (epicId, callbacks, readMarksProvider) =>
    new EpicIndexStreamClient({
      wsStreamClient: lane,
      epicId,
      readMarksProvider,
      callbacks,
    });
}

/** An adapter over the real stream client, attached to `lane`. */
export function wireAdapter(
  lane: FakeEpicIndexLane,
  options: WireOptions,
): WiredIndexLane {
  const adapter = createEpicIndexLaneAdapter({
    epicId: "epic-1",
    streamClientFactory: indexStreamClientFactory(lane),
    readMarks: options.readMarks,
    heldRevision: options.heldRevision,
  });
  const events: EpicIndexLaneEvent[] = [];
  adapter.attach({ emit: (event) => events.push(event) });
  return {
    adapter,
    events,
    eventsOfKind: <Kind extends EpicIndexLaneEvent["kind"]>(kind: Kind) =>
      events.filter(
        (event): event is Extract<EpicIndexLaneEvent, { kind: Kind }> =>
          event.kind === kind,
      ),
  };
}
