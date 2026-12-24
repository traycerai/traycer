/**
 * The traversal observer's policy, against a REAL `createMemoryHistory`.
 *
 * Every case here exists because of something the installed
 * `@tanstack/history` actually does, not because of what a traversal sounds
 * like it should mean. The destination-level consequences - which artifact
 * ends up focused on the canvas - are pinned in
 * `components/epic-canvas/__tests__/route-focus-opens-requested-artifact.test.tsx`
 * through the real route hook; this file pins the decision the observer makes.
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

/** The pending request's own entry: an artifact asked for, no tile named. */
const REQUEST = `/epics/${EPIC_ID}/${TAB_ID}?focusArtifactId=a1&focusedAt=2800`;
/** A destination naming a tile, under the SAME request key. */
const TILE_Y = `${REQUEST}&focusPaneId=pane-1&focusTileInstanceId=inst-y`;
const TILE_Z = `${REQUEST}&focusPaneId=pane-1&focusTileInstanceId=inst-z`;
/** What a return to each request stamps it under. */
const REQUEST_IDENTITY = "artifact:a1|2800";
const AGENT_REQUEST_IDENTITY = "agent:agt-1|2800";
/** An agent asked for by its public id, no tile named. */
const AGENT_REQUEST = `/epics/${EPIC_ID}/${TAB_ID}?focusAgentPublicId=agt-1&focusedAt=2800`;
/** A destination naming a tile, under the SAME agent request key. */
const AGENT_TILE_Y = `${AGENT_REQUEST}&focusPaneId=pane-1&focusTileInstanceId=inst-y`;

/**
 * Whether the tab's signals currently say the person has turned AWAY from a
 * waiting request - the ordering route sync reads, not the raw stamp. A return
 * does not erase the earlier choice; it outranks it, because both are stamped
 * from one sequence and the higher stamp is what happened last.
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

  // A traversal ACTION is not proof that anything committed. Memory history
  // clamps (`index = Math.max(index - 1, 0)`) and `createHistory` still calls
  // `handleIndexChange` → `notify({type:"BACK"})` with the location
  // unchanged, so all three of these notify while standing still. Claiming a
  // choice here would cancel the artifact the route is opening because a step
  // did NOT happen - which is why the observer reads entry identity and not
  // the action alone.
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

  // The sequence that abstention alone does not fix. Retirement is
  // `lastIntentSeq > baseline.lastIntentSeq` against a baseline captured when
  // the request's key first arrived and never recut, so a stamp left by the
  // first Back outlives it: without RESTORING on the return, the person's own
  // Back permanently cancels the artifact they asked for.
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

  // An agent request carries its public id and no artifact id. The return to
  // its entry is the same question, and answering "nothing" for it would leave
  // the request's refusal standing for the person who came back.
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
