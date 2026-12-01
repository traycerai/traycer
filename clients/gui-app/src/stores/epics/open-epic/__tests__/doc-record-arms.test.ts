/**
 * Whether this host still leaves the epic doc as a chat record source.
 *
 * `epic.listChatRecords` is off the released floor, so a host that does not
 * answer it keeps its chats only in the doc. A host that answers the method
 * at any minor covers every chat: the registry hydrates doc-only rows before
 * any resolver runs. An unknown handshake fails closed with the doc still on.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  recordNegotiatedHostMethods,
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { readEpicDocRecordArms } from "@/stores/epics/open-epic/doc-record-arms";

const HOST = "host-1";

beforeEach(() => {
  resetNegotiatedManifests();
});

afterEach(() => {
  resetNegotiatedManifests();
});

/**
 * Record a manifest carrying versions, which is what a real `openAck` does.
 * `recordNegotiatedHostMethods` is the name-only path and clears versions.
 */
function negotiate(entries: Readonly<Record<string, [number, number]>>): void {
  recordNegotiatedHostManifest(
    HOST,
    Object.fromEntries(
      Object.entries(entries).map(([method, [major, minor]]) => [
        method,
        { major, minor },
      ]),
    ),
  );
}

describe("a host that does not answer epic.listChatRecords", () => {
  it("keeps the doc arm on when nothing is recorded", () => {
    expect(readEpicDocRecordArms(HOST)).toEqual({ chats: true });
  });

  it("keeps it on for a host that negotiated other methods but not the list", () => {
    negotiate({ "epic.subscribe": [1, 3], "epic.renameChat": [1, 0] });
    expect(readEpicDocRecordArms(HOST)).toEqual({ chats: true });
  });
});

describe("a host that answers epic.listChatRecords", () => {
  it("switches the chat arm off at any minor, including the first", () => {
    negotiate({ "epic.listChatRecords": [1, 0] });
    expect(readEpicDocRecordArms(HOST)).toEqual({ chats: false });
  });

  it("keeps the chat arm off at a later minor", () => {
    negotiate({ "epic.listChatRecords": [1, 7] });
    expect(readEpicDocRecordArms(HOST)).toEqual({ chats: false });
  });
});

describe("fail-closed means the doc stays on", () => {
  it("answers doc for a session with no host bound yet", () => {
    expect(readEpicDocRecordArms(null)).toEqual({ chats: true });
  });

  it("answers doc for a host whose handshake has not completed", () => {
    negotiate({ "epic.listChatRecords": [1, 7] });
    expect(readEpicDocRecordArms("some-other-host")).toEqual({ chats: true });
  });

  it("switches the chat arm off from a name-only recording", () => {
    // Presence alone is the chat condition. A name-only recording carries no
    // minor and still names the method.
    recordNegotiatedHostMethods(HOST, ["epic.listChatRecords"]);
    expect(readEpicDocRecordArms(HOST)).toEqual({ chats: false });
  });

  it("is self-correcting: a host upgraded in place moves the arm", () => {
    negotiate({ "epic.subscribe": [1, 3] });
    expect(readEpicDocRecordArms(HOST)).toEqual({ chats: true });
    negotiate({ "epic.listChatRecords": [1, 7] });
    expect(readEpicDocRecordArms(HOST)).toEqual({ chats: false });
  });
});
