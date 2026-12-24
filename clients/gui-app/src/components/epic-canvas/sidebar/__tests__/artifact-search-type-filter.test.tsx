/**
 * Text search under the Type filter, through the real
 * `useArtifactSearchResults` and `useEpicSearchArtifacts` and the real
 * left-panel store's type filter. Only the host query is stood in for: it
 * records the request each call asks for and answers each one from the
 * response registered for it, so a test lands a response in the slot of a
 * request that is no longer current.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import type {
  SearchArtifactHit,
  SearchArtifactsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  clearArtifactTypeFilters,
  toggleArtifactKindInAct,
} from "../test-support/artifact-type-filter-fixture";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useArtifactSearchResults } from "../use-artifact-search-results";

const EPIC_ID = "epic-search-type";
const OTHER_EPIC_ID = "epic-search-type-other";

interface SearchParams {
  readonly epicId: string;
  readonly query: string;
  readonly fields: { readonly title: boolean };
  readonly filters: {
    readonly kinds: readonly EpicArtifactKind[] | null;
    readonly statuses: null;
    readonly subtreePath: string | null;
  };
  readonly limit: number;
}

interface HostQueryArgs {
  readonly method: string;
  readonly cacheKeyIdentity: readonly unknown[] | undefined;
  readonly params: SearchParams;
  readonly options: { readonly enabled: boolean };
}

const host = vi.hoisted(() => ({
  asked: [] as HostQueryArgs[],
  answers: [] as Array<{
    readonly matches: (
      params: SearchParams,
      identity: readonly unknown[] | undefined,
    ) => boolean;
    readonly response: SearchArtifactsResponse;
  }>,
}));

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: (args: HostQueryArgs) => {
    host.asked.push(args);
    const answered = args.options.enabled
      ? host.answers.find((answer) =>
          answer.matches(args.params, args.cacheKeyIdentity),
        )
      : undefined;
    return {
      computerNeeded: false,
      isSuccess: answered !== undefined,
      isError: false,
      isFetching: args.options.enabled && answered === undefined,
      data: answered?.response,
      error: null,
      refetch: () => Promise.resolve(),
    };
  },
}));
const negotiated = vi.hoisted(() => ({
  version: null as { major: number; minor: number } | false | null,
}));
vi.mock(
  "@/hooks/host/use-host-negotiated-method-version",
  async (original) => ({
    ...(await original<
      typeof import("@/hooks/host/use-host-negotiated-method-version")
    >()),
    useHostNegotiatedMethodVersion: () => negotiated.version,
  }),
);
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-1",
}));

function hitOf(artifactId: string, kind: EpicArtifactKind): SearchArtifactHit {
  return {
    artifactId,
    kind,
    title: `Hit ${artifactId}`,
    status: null,
    relativePath: `${artifactId}.md`,
    breadcrumb: [],
    sources: ["title"],
    score: 1,
    snippets: [],
  };
}

function responseOf(
  ids: ReadonlyArray<string>,
  kind: EpicArtifactKind,
): SearchArtifactsResponse {
  return {
    outcome: "ready",
    results: ids.map((id) => hitOf(id, kind)),
    truncated: false,
  };
}

/** Answers the request that asks for exactly these kinds and this text. */
function answerFor(
  epicId: string,
  query: string,
  kinds: readonly EpicArtifactKind[] | null,
  response: SearchArtifactsResponse,
): void {
  host.answers.push({
    matches: (params) =>
      params.epicId === epicId &&
      params.query === query &&
      JSON.stringify(params.filters.kinds) === JSON.stringify(kinds),
    response,
  });
}

interface Props {
  readonly epicId: string;
  readonly query: string;
}

function mount(initial: Props) {
  return renderHook(
    (props: Props) =>
      useArtifactSearchResults({
        epicId: props.epicId,
        debouncedQuery: props.query,
      }),
    { initialProps: initial },
  );
}

const toggle = toggleArtifactKindInAct;

function currentAsk(): HostQueryArgs {
  const last = host.asked.at(-1);
  if (last === undefined) throw new Error("nothing was asked");
  return last;
}

function hitIds(results: ReadonlyArray<SearchArtifactHit>): string[] {
  return results.map((hit) => hit.artifactId);
}

describe("artifact text search under the Type filter", () => {
  beforeEach(() => {
    host.asked = [];
    host.answers = [];
    negotiated.version = null;
    clearArtifactTypeFilters([EPIC_ID, OTHER_EPIC_ID]);
  });

  afterEach(() => {
    cleanup();
    clearArtifactTypeFilters([EPIC_ID, OTHER_EPIC_ID]);
  });

  it("asks as it always did while no kind is chosen: every kind, the text, the page size", () => {
    mount({ epicId: EPIC_ID, query: "needle" });

    expect(currentAsk().method).toBe("epic.searchArtifacts");
    expect(currentAsk().params).toMatchObject({
      epicId: EPIC_ID,
      query: "needle",
      filters: { kinds: null, statuses: null, subtreePath: null },
      limit: 50,
    });
  });

  it("puts the chosen kinds, ascending, in the same request as the text and its limit, so the computer filters before it limits", () => {
    toggle(EPIC_ID, "ticket");
    toggle(EPIC_ID, "spec");

    mount({ epicId: EPIC_ID, query: "needle" });

    expect(currentAsk().params).toMatchObject({
      epicId: EPIC_ID,
      query: "needle",
      filters: { kinds: ["spec", "ticket"], statuses: null, subtreePath: null },
      limit: 50,
    });
  });

  it("shows the computer's hits for text and kinds as it ordered them", () => {
    toggle(EPIC_ID, "spec");
    answerFor(EPIC_ID, "needle", ["spec"], responseOf(["b", "a", "c"], "spec"));

    const view = mount({ epicId: EPIC_ID, query: "needle" });

    expect(hitIds(view.result.current.results)).toEqual(["b", "a", "c"]);
  });

  it("keeps the previous hits across a keystroke under the same kinds", () => {
    toggle(EPIC_ID, "spec");
    answerFor(EPIC_ID, "nee", ["spec"], responseOf(["first"], "spec"));

    const view = mount({ epicId: EPIC_ID, query: "nee" });
    view.rerender({ epicId: EPIC_ID, query: "need" });

    expect(view.result.current.searchActive).toBe(true);
    expect(view.result.current.isFetching).toBe(true);
    expect(hitIds(view.result.current.results)).toEqual(["first"]);
  });

  it("shows none of the old kinds' hits once the kinds change, and a late answer for the old kinds never shows", () => {
    toggle(EPIC_ID, "spec");
    answerFor(EPIC_ID, "needle", ["spec"], responseOf(["spec-hit"], "spec"));
    const view = mount({ epicId: EPIC_ID, query: "needle" });
    expect(hitIds(view.result.current.results)).toEqual(["spec-hit"]);

    toggle(EPIC_ID, "ticket");

    // The new request has no answer yet: nothing of the old scope stands in.
    expect(currentAsk().params.filters.kinds).toEqual(["spec", "ticket"]);
    expect(view.result.current.results).toEqual([]);
    expect(view.result.current.response).toBeNull();

    // The old request's answer lands in its own slot, late.
    answerFor(
      EPIC_ID,
      "needle",
      ["spec"],
      responseOf(["late-spec-hit"], "spec"),
    );
    view.rerender({ epicId: EPIC_ID, query: "needle" });
    expect(view.result.current.results).toEqual([]);

    answerFor(
      EPIC_ID,
      "needle",
      ["spec", "ticket"],
      responseOf(["ticket-hit"], "ticket"),
    );
    view.rerender({ epicId: EPIC_ID, query: "needle" });
    expect(hitIds(view.result.current.results)).toEqual(["ticket-hit"]);
  });

  it("returns to every kind, with the ordinary request, once the filter is cleared", () => {
    toggle(EPIC_ID, "spec");
    const view = mount({ epicId: EPIC_ID, query: "needle" });
    expect(currentAsk().params.filters.kinds).toEqual(["spec"]);

    act(() => {
      useLeftPanelStore.getState().clearArtifactTypeFilter(EPIC_ID);
    });

    expect(currentAsk().params.filters.kinds).toBeNull();
    expect(view.result.current.searchActive).toBe(true);
  });

  it("shows none of one task's hits for another, whatever kinds are chosen in each", () => {
    toggle(EPIC_ID, "spec");
    toggle(OTHER_EPIC_ID, "spec");
    answerFor(EPIC_ID, "needle", ["spec"], responseOf(["mine"], "spec"));
    const view = mount({ epicId: EPIC_ID, query: "needle" });
    expect(hitIds(view.result.current.results)).toEqual(["mine"]);

    view.rerender({ epicId: OTHER_EPIC_ID, query: "needle" });

    expect(currentAsk().params).toMatchObject({
      epicId: OTHER_EPIC_ID,
      filters: { kinds: ["spec"] },
    });
    expect(view.result.current.results).toEqual([]);
    expect(view.result.current.response).toBeNull();
  });

  it("asks nothing for a blank text, with or without kinds", () => {
    toggle(EPIC_ID, "spec");

    const view = mount({ epicId: EPIC_ID, query: "   " });

    expect(view.result.current.searchActive).toBe(false);
    expect(host.asked.every((ask) => !ask.options.enabled)).toBe(true);
  });

  describe("on a host that negotiated the 1.0 search", () => {
    beforeEach(() => {
      negotiated.version = { major: 1, minor: 0 };
    });

    it("sends only the chosen Markdown kinds, in the same request as the text", () => {
      toggle(EPIC_ID, "ticket");
      toggle(EPIC_ID, "file");
      toggle(EPIC_ID, "spec");

      const view = mount({ epicId: EPIC_ID, query: "needle" });

      expect(currentAsk().options.enabled).toBe(true);
      expect(currentAsk().params).toMatchObject({
        query: "needle",
        filters: { kinds: ["spec", "ticket"] },
        limit: 50,
      });
      expect(view.result.current.scopeNotice).toBe(
        "Searching only Spec and Ticket on this computer.",
      );
    });

    it("says nothing about the scope when every chosen kind is Markdown", () => {
      toggle(EPIC_ID, "spec");
      toggle(EPIC_ID, "ticket");

      const view = mount({ epicId: EPIC_ID, query: "needle" });

      expect(currentAsk().params.filters.kinds).toEqual(["spec", "ticket"]);
      expect(view.result.current.scopeNotice).toBeNull();
    });

    it("sends nothing, and reports the selection unsupported, when no chosen kind is Markdown", () => {
      toggle(EPIC_ID, "file");
      toggle(EPIC_ID, "html");

      const view = mount({ epicId: EPIC_ID, query: "needle" });

      expect(host.asked.every((ask) => !ask.options.enabled)).toBe(true);
      expect(view.result.current.isUnsupported).toBe(true);
      expect(view.result.current.results).toEqual([]);
      expect(view.result.current.scopeNotice).toBeNull();
    });

    it("still sends no kind filter for an empty selection", () => {
      mount({ epicId: EPIC_ID, query: "needle" });

      expect(currentAsk().params.filters.kinds).toBeNull();
    });
  });

  it("sends every chosen kind to a host that negotiated a newer search", () => {
    negotiated.version = { major: 1, minor: 1 };
    toggle(EPIC_ID, "file");
    toggle(EPIC_ID, "spec");

    const view = mount({ epicId: EPIC_ID, query: "needle" });

    expect(currentAsk().params.filters.kinds).toEqual(["file", "spec"]);
    expect(view.result.current.scopeNotice).toBeNull();
  });

  it("sends nothing, reporting the selection unsupported, to a host that does not advertise the search", () => {
    negotiated.version = false;
    toggle(EPIC_ID, "spec");

    const view = mount({ epicId: EPIC_ID, query: "needle" });

    expect(host.asked.every((ask) => !ask.options.enabled)).toBe(true);
    expect(view.result.current.isUnsupported).toBe(true);
    expect(view.result.current.scopeNotice).toBeNull();
  });

  it("drops the retained answer when the negotiated version changes", () => {
    negotiated.version = { major: 1, minor: 1 };
    toggle(EPIC_ID, "spec");
    // The answer is filed under the version its request was asked under.
    host.answers.push({
      matches: (params, identity) =>
        params.query === "needle" &&
        JSON.stringify(identity?.at(1)) ===
          JSON.stringify({ major: 1, minor: 1 }),
      response: responseOf(["new"], "spec"),
    });
    const view = mount({ epicId: EPIC_ID, query: "needle" });
    expect(hitIds(view.result.current.results)).toEqual(["new"]);

    negotiated.version = { major: 1, minor: 0 };
    view.rerender({ epicId: EPIC_ID, query: "needle" });

    expect(view.result.current.results).toEqual([]);
    expect(view.result.current.response).toBeNull();
  });
});
