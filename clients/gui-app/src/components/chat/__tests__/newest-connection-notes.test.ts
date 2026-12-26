import { describe, expect, it } from "vitest";
import { connectionNoteId } from "@traycer/protocol/persistence/epic/connection-note-id";
import { newestConnectionNotes } from "@/components/chat/newest-connection-notes";
import {
  model,
  skeletonEntry,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

const FIRST = connectionNoteId("install-a", "1");
const SECOND = connectionNoteId("install-a", "2");
const OTHER = connectionNoteId("install-b", "1");

/** A window whose index names `rowIds`, a hole where one is `undefined`. */
function indexOf(rowIds: ReadonlyArray<string | undefined>): TranscriptWindow {
  return windowOf({
    rowCount: rowIds.length,
    spans: [],
    skeleton: rowIds.map((rowId) =>
      rowId === undefined ? undefined : skeletonEntry(rowId),
    ),
    skeletonComplete: !rowIds.includes(undefined),
    invalidated: false,
  });
}

describe("newestConnectionNotes", () => {
  it("takes the last note of each connection where there is no window", () => {
    const messages = [FIRST, OTHER, "message-1", SECOND].map(model);

    expect(newestConnectionNotes(messages, null)).toEqual(
      new Set([SECOND, OTHER]),
    );
  });

  it.each([
    {
      name: "takes a newer note only the index names over an older loaded one",
      index: [FIRST, SECOND],
      loaded: [FIRST],
      newest: [SECOND],
    },
    {
      name: "takes a live note the index does not name yet",
      index: [FIRST],
      loaded: [FIRST, SECOND],
      newest: [SECOND],
    },
    {
      name: "keeps what is known around a hole in the index",
      index: [FIRST, undefined, OTHER],
      loaded: [],
      newest: [FIRST, OTHER],
    },
  ])("$name", ({ index, loaded, newest }) => {
    expect(newestConnectionNotes(loaded.map(model), indexOf(index))).toEqual(
      new Set(newest),
    );
  });

  it("counts a changed account as its connection's newest word", () => {
    const ended = model(FIRST);
    const changed = {
      ...model(SECOND),
      externalMessage: {
        sender: { displayName: null, provider: "pagerduty" },
        replyable: false,
        late: false,
        note: { kind: "account_changed" as const, from: "acme", to: "globex" },
      },
    };

    expect(newestConnectionNotes([ended, changed], null)).toEqual(
      new Set([SECOND]),
    );
  });
});
