import type { TurnManifest } from "@traycer/protocol/host/agent/gui/subscribe-records";
import {
  projectTranscriptRows,
  type TranscriptRowSource,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { rowRecordIds } from "@traycer/protocol/persistence/chat-transcript/read-range";
import { hydratedRecords, type TranscriptWindow } from "./transcript-window";
import type { TurnInput } from "./turn-records";

function owner(source: TranscriptRowSource): string {
  switch (source.kind) {
    case "assistant-slice":
    case "steer":
    case "stopped-turn":
      return "t/" + source.turnKey;
    case "user":
      return "m/" + source.messageId;
    case "setup-card":
      return "e/" + source.eventIds[0];
    default:
      return "e/" + source.eventId;
  }
}

function openingPositions(window: TranscriptWindow) {
  const positions = new Map<string, number>();
  const unnamed: number[] = [];
  for (const span of [...window.staleSpans, ...window.spans]) {
    for (const [offset, id] of span.rowIds.entries()) {
      const ordinal = span.fromOrdinal + offset;
      const name = id || window.skeleton[ordinal]?.rowId;
      if (name) positions.set(name, ordinal);
      else unnamed.push(ordinal);
    }
  }
  let cursor = 0;
  return (rowId: string) => positions.get(rowId) ?? unnamed.at(cursor++);
}

// A preview may predate the first manifest. Empty tags are outside
// the wire domain. They can neither prove a match nor be offered back.
export function openingSelection(
  window: TranscriptWindow,
  chatId: string,
): Extract<TurnInput, { kind: "snapshot" }> {
  const { messages, events, rowContext } = hydratedRecords(window);
  const groups = new Map<string, TurnManifest>();
  const position = openingPositions(window);
  const owners = {
    message: new Map<string, TurnManifest>(),
    event: new Map<string, TurnManifest>(),
  };
  const rows = projectTranscriptRows({
    chatId,
    messages,
    events,
    activeTurnId: null,
  });
  for (const { rowId, source } of rows) {
    const ordinal = position(rowId);
    if (ordinal === undefined) continue;
    const turnId = owner(source);
    let group = groups.get(turnId);
    if (!group) {
      group = {
        turnId,
        state: "present",
        order: [],
        terminal: true,
        placement: {
          epoch: window.epoch,
          indexRevision: window.indexRevision,
          rows: [],
        },
      };
      groups.set(turnId, group);
    }
    group.placement.rows.push({
      rowId,
      ordinal,
      hidden: false,
      context: rowContext[rowId] ?? {},
    });
    const { messageIds, eventIds } = rowRecordIds(source);
    // A stopped turn also references its triggering user row. Give the
    // user record a single owner even when both rows are in the preview.
    for (const id of messageIds) {
      const trigger = owners.message.get(id);
      if (source.kind === "stopped-turn" && trigger)
        group.dependsOn = [trigger.turnId];
      else owners.message.set(id, group);
    }
    for (const id of eventIds) owners.event.set(id, group);
  }
  const heldMessages = messages.filter(({ messageId: id }) => {
    const group = owners.message.get(id);
    group?.order.push({ kind: "message", id, tag: "" });
    return !!group;
  });
  const heldEvents = events.filter(({ eventId: id }) => {
    const group = owners.event.get(id);
    group?.order.push({ kind: "event", id, tag: "" });
    return !!group;
  });
  return {
    kind: "snapshot",
    liveTurnIds: [],
    turns: [...groups.values()],
    bodies: {
      messages: heldMessages,
      events: heldEvents,
      recordTags: {
        messages: Object.fromEntries(
          heldMessages.map((m) => [m.messageId, ""]),
        ),
        events: Object.fromEntries(heldEvents.map((e) => [e.eventId, ""])),
      },
    },
  };
}
