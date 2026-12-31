/**
 * Pins `observeNestedFocusTraversals` against a real `createMemoryHistory`
 * (`@tanstack/history`); destination-level canvas focus is covered in
 * `route-focus-opens-requested-artifact.test.tsx` in epic-canvas.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  createMemoryHistory,
  defaultStringifySearch,
} from "@tanstack/react-router";
import { observeNestedFocusTraversals } from "@/lib/nested-focus-history-traversal";
import {
  lastExplicitNestedFocusIntentSeq,
  lastReturnedToNestedFocusRequestSeq,
  resetNestedFocusNavigationIntentsForTests,
} from "@/lib/nested-focus-navigation-intent";

const EPIC_ID = "epic-traversal";
const TAB_ID = "tab-traversal";

const REQUEST = `/epics/${EPIC_ID}/${TAB_ID}?focusArtifactId=a1&focusedAt=2800`;
const TILE_Y = `${REQUEST}&focusPaneId=pane-1&focusTileInstanceId=inst-y`;
const TILE_Z = `${REQUEST}&focusPaneId=pane-1&focusTileInstanceId=inst-z`;
/** What a return to each request stamps it under. */
const REQUEST_IDENTITY = "artifact:a1|2800";
const AGENT_REQUEST_IDENTITY = "agent:agt-1|2800";
const AGENT_REQUEST = `/epics/${EPIC_ID}/${TAB_ID}?focusAgentPublicId=agt-1&focusedAt=2800`;
const AGENT_TILE_Y = `${AGENT_REQUEST}&focusPaneId=pane-1&focusTileInstanceId=inst-y`;

/**
 * Route sync compares stamps from one monotonic sequence: a return outranks an
 * earlier explicit choice instead of erasing it.
 */
function claimsTheRequestWasLeft(request: string): boolean {
  const chose = lastExplicitNestedFocusIntentSeq(EPIC_ID, TAB_ID);
  return (
    chose > 0 &&
    chose > lastReturnedToNestedFocusRequestSeq(EPIC_ID, TAB_ID, request)
  );
}

afterEach(resetNestedFocusNavigationIntentsForTests);

describe("observeNestedFocusTraversals", () => {
  it("claims the person's choice when a traversal lands on a named tile", () => {
    const history = createMemoryHistory({ initialEntries: [REQUEST, TILE_Y] });
    observeNestedFocusTraversals(history);

    history.back();
    history.forward();

    expect(claimsTheRequestWasLeft(REQUEST_IDENTITY)).toBe(true);
  });

  // Memory history clamps at boundaries (`Math.max(index - 1, 0)`) yet still
  // emits `notify({ type: "BACK" })` without moving, so the observer must
  // compare entry identity rather than trusting the action alone.
  it("claims nothing when a traversal notifies without moving", () => {
    const history = createMemoryHistory({ initialEntries: [TILE_Y] });
    observeNestedFocusTraversals(history);

    history.back();
    history.forward();
    history.go(0);

    expect(claimsTheRequestWasLeft(REQUEST_IDENTITY)).toBe(false);
  });

  // `replaceNestedFocusRoute` writes the route on every tile focus, including
  // the automatic commit that SERVES a pending request. If a write counted as
  // a traversal the request would retire itself the instant it was answered.
  it("claims nothing when the app WRITES an entry naming a tile", () => {
    const history = createMemoryHistory({ initialEntries: [REQUEST] });
    observeNestedFocusTraversals(history);

    history.replace(TILE_Y);
    history.push(TILE_Z);

    expect(claimsTheRequestWasLeft(REQUEST_IDENTITY)).toBe(false);
  });

  // Retirement compares `lastIntentSeq` against a fixed initial baseline, so a
  // return traversal must stamp a restoration rather than merely abstaining.
  it("restores the request when a traversal returns to its own entry", () => {
    const history = createMemoryHistory({ initialEntries: [REQUEST] });
    observeNestedFocusTraversals(history);
    history.push(TILE_Y);
    history.push(TILE_Z);

    history.back();
    expect(claimsTheRequestWasLeft(REQUEST_IDENTITY)).toBe(true);

    history.back();

    expect(claimsTheRequestWasLeft(REQUEST_IDENTITY)).toBe(false);
  });

  it("stamps a return when a traversal reaches an entry that names an agent by its public id and no tile", () => {
    const history = createMemoryHistory({
      initialEntries: [AGENT_REQUEST, AGENT_TILE_Y],
    });
    observeNestedFocusTraversals(history);

    history.back();

    expect(
      lastReturnedToNestedFocusRequestSeq(
        EPIC_ID,
        TAB_ID,
        AGENT_REQUEST_IDENTITY,
      ),
    ).toBeGreaterThan(0);
    expect(claimsTheRequestWasLeft(AGENT_REQUEST_IDENTITY)).toBe(false);
  });

  it("reads an entry that names both an agent and a tile as the person's choice of the tile, not a return", () => {
    const history = createMemoryHistory({
      initialEntries: [`/epics/${EPIC_ID}/${TAB_ID}`, AGENT_TILE_Y],
    });
    observeNestedFocusTraversals(history);

    history.back();
    history.forward();

    expect(
      lastReturnedToNestedFocusRequestSeq(
        EPIC_ID,
        TAB_ID,
        AGENT_REQUEST_IDENTITY,
      ),
    ).toBe(0);
    expect(claimsTheRequestWasLeft(AGENT_REQUEST_IDENTITY)).toBe(true);
  });

  it("stamps nothing for an entry whose public id is empty", () => {
    const history = createMemoryHistory({
      initialEntries: [
        `/epics/${EPIC_ID}/${TAB_ID}?focusAgentPublicId=&focusedAt=2800`,
        AGENT_TILE_Y,
      ],
    });
    observeNestedFocusTraversals(history);

    history.back();

    expect(
      lastReturnedToNestedFocusRequestSeq(
        EPIC_ID,
        TAB_ID,
        AGENT_REQUEST_IDENTITY,
      ),
    ).toBe(0);
    expect(lastExplicitNestedFocusIntentSeq(EPIC_ID, TAB_ID)).toBe(0);
  });

  it("stamps no return when a traversal toward an agent request's entry notifies without moving", () => {
    const history = createMemoryHistory({ initialEntries: [AGENT_REQUEST] });
    observeNestedFocusTraversals(history);

    history.back();
    history.forward();
    history.go(0);

    expect(
      lastReturnedToNestedFocusRequestSeq(
        EPIC_ID,
        TAB_ID,
        AGENT_REQUEST_IDENTITY,
      ),
    ).toBe(0);
  });

  // The stamp names the request it returned to, read as the router reads the
  // entry's search: TanStack writes a JSON-looking string such as "123" with
  // its quotes and strips them again on the way in, so the route's request is
  // `123`, not `"123"`.
  it("records the public-id request an entry carries, as the route reads it", () => {
    const search = defaultStringifySearch({
      focusAgentPublicId: "123",
      focusedAt: 5,
    });
    const request = `/epics/${EPIC_ID}/${TAB_ID}${search.startsWith("?") ? search : `?${search}`}`;
    const history = createMemoryHistory({
      initialEntries: [
        request,
        `${request}&focusPaneId=pane-1&focusTileInstanceId=inst-y`,
      ],
    });
    observeNestedFocusTraversals(history);

    history.back();

    expect(
      lastReturnedToNestedFocusRequestSeq(EPIC_ID, TAB_ID, "agent:123|5"),
    ).toBeGreaterThan(0);
  });

  it("records the bare id's request when an entry names both a bare id and a public id", () => {
    const request = `/epics/${EPIC_ID}/${TAB_ID}?focusArtifactId=a1&focusAgentPublicId=agt-1&focusedAt=5`;
    const history = createMemoryHistory({
      initialEntries: [
        request,
        `${request}&focusPaneId=pane-1&focusTileInstanceId=inst-y`,
      ],
    });
    observeNestedFocusTraversals(history);

    history.back();

    expect(
      lastReturnedToNestedFocusRequestSeq(EPIC_ID, TAB_ID, "artifact:a1|5"),
    ).toBeGreaterThan(0);
    expect(
      lastReturnedToNestedFocusRequestSeq(EPIC_ID, TAB_ID, "agent:agt-1|5"),
    ).toBe(0);
  });

  // The stamp is taken before the router commits the destination, so a route
  // still showing another request reads it: each request's return is its own.
  it("keeps returns to two requests apart: a return to one leaves the other's where it was", () => {
    const history = createMemoryHistory({
      initialEntries: [REQUEST, AGENT_REQUEST, AGENT_TILE_Y],
    });
    observeNestedFocusTraversals(history);

    history.back();
    const agentReturn = lastReturnedToNestedFocusRequestSeq(
      EPIC_ID,
      TAB_ID,
      AGENT_REQUEST_IDENTITY,
    );
    expect(agentReturn).toBeGreaterThan(0);
    expect(
      lastReturnedToNestedFocusRequestSeq(EPIC_ID, TAB_ID, REQUEST_IDENTITY),
    ).toBe(0);

    history.back();

    expect(
      lastReturnedToNestedFocusRequestSeq(EPIC_ID, TAB_ID, REQUEST_IDENTITY),
    ).toBeGreaterThan(agentReturn);
    expect(
      lastReturnedToNestedFocusRequestSeq(
        EPIC_ID,
        TAB_ID,
        AGENT_REQUEST_IDENTITY,
      ),
    ).toBe(agentReturn);
  });
});
