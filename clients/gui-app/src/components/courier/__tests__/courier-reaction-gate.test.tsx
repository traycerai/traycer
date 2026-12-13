import { afterEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR,
  CHAT_SUBSCRIBE_PERSON_REACTION_MINOR,
  chatSubscribeSupportsPersonReaction,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import {
  hostServesPersonReactions,
  useHostServesPersonReactions,
} from "@/components/courier/courier-reaction-gate";

/**
 * Whether a host takes a person's reaction, read through the gate's own
 * exports. The line a host that handles reactions negotiates and the line just
 * below it are spelled once here, from the protocol's constant, so a moved
 * threshold moves only these two.
 */

const REACTIONS_HOST = {
  major: 1,
  minor: CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR,
} as const;
const BELOW_REACTIONS_HOST = {
  major: 1,
  minor: CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR - 1,
} as const;

const HOST = "host-takes-reactions";
const OTHER_HOST = "host-never-handshook";

function negotiate(
  hostId: string,
  line: { readonly major: number; readonly minor: number },
): void {
  recordNegotiatedStreamMethodVersions(
    hostId,
    new Map([["chat.subscribe", line]]),
  );
}

afterEach(() => {
  resetNegotiatedStreamVersions();
});

describe("hostServesPersonReactions, read for the send", () => {
  it("takes none for no host, and for a host that has not handshaken", () => {
    expect(hostServesPersonReactions(null)).toBe(false);
    expect(hostServesPersonReactions(OTHER_HOST)).toBe(false);
  });

  it("takes none from a host on the line just below a reactions host", () => {
    negotiate(HOST, BELOW_REACTIONS_HOST);

    expect(hostServesPersonReactions(HOST)).toBe(false);
  });

  it("takes one from a reactions host, and from that host only", () => {
    negotiate(HOST, REACTIONS_HOST);

    expect(hostServesPersonReactions(HOST)).toBe(true);
    expect(hostServesPersonReactions(OTHER_HOST)).toBe(false);
    negotiate(OTHER_HOST, BELOW_REACTIONS_HOST);
    expect(hostServesPersonReactions(OTHER_HOST)).toBe(false);
  });

  it("follows a host that handshakes again on an older line", () => {
    negotiate(HOST, REACTIONS_HOST);
    expect(hostServesPersonReactions(HOST)).toBe(true);

    negotiate(HOST, BELOW_REACTIONS_HOST);

    expect(hostServesPersonReactions(HOST)).toBe(false);
  });

  it.each([
    ["no handshake", null],
    ["1.52", { major: 1, minor: 52 }],
    ["1.53, the schema half alone", { major: 1, minor: 53 }],
    ["1.55, the released line without the host half", { major: 1, minor: 55 }],
    ["a major 0 line, however high", { major: 0, minor: 99 }],
    [
      "a major 2 line, at the host minor",
      { major: 2, minor: CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR },
    ],
    ["the line just below the host minor", BELOW_REACTIONS_HOST],
  ])("takes none on %s", (_name, line) => {
    if (line !== null) negotiate(HOST, line);

    expect(hostServesPersonReactions(HOST)).toBe(false);
  });

  it.each([
    ["the host minor", REACTIONS_HOST],
    ["a line above it", { major: 1, minor: 60 }],
  ])("takes one on %s", (_name, line) => {
    negotiate(HOST, line);

    expect(hostServesPersonReactions(HOST)).toBe(true);
  });

  it("is stricter than the schema half: 1.53 reads reactions yet offers none", () => {
    const schemaLine = {
      major: 1,
      minor: CHAT_SUBSCRIBE_PERSON_REACTION_MINOR,
    };
    negotiate(HOST, schemaLine);

    expect(chatSubscribeSupportsPersonReaction(schemaLine)).toBe(true);
    expect(hostServesPersonReactions(HOST)).toBe(false);
  });
});

describe("useHostServesPersonReactions, kept current for the offer", () => {
  it("is no for no host and for a host that has not handshaken", () => {
    expect(
      renderHook(() => useHostServesPersonReactions(null)).result.current,
    ).toBe(false);
    expect(
      renderHook(() => useHostServesPersonReactions(OTHER_HOST)).result.current,
    ).toBe(false);
  });

  it("is yes for a reactions host and no for the line below, and follows a new handshake", () => {
    negotiate(HOST, REACTIONS_HOST);
    const { result } = renderHook(() => useHostServesPersonReactions(HOST));
    expect(result.current).toBe(true);

    act(() => {
      negotiate(HOST, BELOW_REACTIONS_HOST);
    });
    expect(result.current).toBe(false);

    act(() => {
      negotiate(HOST, REACTIONS_HOST);
    });
    expect(result.current).toBe(true);
  });

  it("answers for the host it is given only", () => {
    negotiate(HOST, REACTIONS_HOST);

    expect(
      renderHook(() => useHostServesPersonReactions(OTHER_HOST)).result.current,
    ).toBe(false);
  });
});
