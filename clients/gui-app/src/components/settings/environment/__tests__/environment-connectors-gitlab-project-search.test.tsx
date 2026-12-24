import { json, requestsTo } from "./environment-connectors-github-test-support";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitlabProjectChoicesResponse } from "@traycer/protocol/environment/gitlab-projects";
import {
  answerWith,
  holdNext,
} from "./environment-connectors-plain-row-support";
import type { TeamPageHarness } from "./team-configuration-test-support";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import {
  CHOICES_PATH,
  CHOICES_READ,
  SAVE,
  EVERY,
  NONE_IN_USE,
  choicesOf,
  openDialog,
  dialog,
  button,
  tick,
  ticked,
  saves,
  picked,
} from "./environment-connectors-gitlab-projects-support";

const SEARCH_PATH = `${CHOICES_PATH}/search`;
const SEARCH = `POST ${SEARCH_PATH}`;

/** A list that leaves projects out. */
function partialChoices(
  count: number,
  selected: readonly number[],
): GitlabProjectChoicesResponse {
  return { ...choicesOf(count, selected), more: true };
}

function found(id: number, name: string) {
  return { id: String(id), name };
}

function searchedText(body: unknown): unknown {
  return typeof body === "object" && body !== null && "search" in body
    ? body.search
    : null;
}

/** Answers each search by its text, a text not named here with no project. */
function answerSearches(
  harness: TeamPageHarness,
  byText: Readonly<Record<string, EnvironmentTransportAnswer>>,
): void {
  harness.cloudResponses.set(SEARCH, (request) => {
    const text = searchedText(request.body);
    return typeof text === "string" && text in byText
      ? byText[text]
      : json(200, { projects: [] });
  });
}

function searches(harness: TeamPageHarness): unknown[] {
  return requestsTo(harness, "POST", SEARCH_PATH).map(({ body }) => body);
}

function searched(search: string) {
  return { handle: "first-handle", search };
}

function type(text: string): void {
  fireEvent.change(within(dialog()).getByRole("searchbox"), {
    target: { value: text },
  });
}

function rows(): (string | null)[] {
  return within(dialog())
    .queryAllByRole("listitem")
    .map((item) => item.textContent);
}

/** The dialog, open and on a fake clock; opening it waits on real timers. */
async function openSearch(choices: GitlabProjectChoicesResponse) {
  const opened = await openDialog(choices);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  return opened;
}

async function advance(milliseconds: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

/** Rests the typing for as long as it takes a search to leave. */
function pauseTyping(): Promise<void> {
  return advance(300);
}

/** Lets what has left be answered and reach the screen. */
async function settle(harness: TeamPageHarness): Promise<void> {
  await advance(10);
  expect(harness.queryClient.isMutating()).toBe(0);
  expect(harness.queryClient.isFetching()).toBe(0);
}

const APP_1_MATCHES = ["acme/app-1", "acme/app-10", "acme/app-11"];
const ELEVEN = Array.from(
  { length: 11 },
  (_, index) => `acme/app-${index + 1}`,
);

describe("finding GitLab projects beyond the list", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("finds a project past the 100 listed, saves it, and lists it when opened again", async () => {
    const { harness } = await openSearch(partialChoices(100, [1]));
    answerSearches(harness, {
      "app-10": json(200, { projects: [found(101, "acme/app-101")] }),
    });
    harness.cloudResponses.set(SAVE, () => json(200, { all: false, count: 2 }));

    type("app-10");
    await pauseTyping();
    await settle(harness);
    expect(rows()).toEqual(["acme/app-10", "acme/app-100", "acme/app-101"]);
    tick("acme/app-101");
    fireEvent.click(button("Save"));
    await settle(harness);

    expect(saves(harness)).toEqual([picked(["1", "101"], NONE_IN_USE)]);
    harness.cloudResponses.set(CHOICES_READ, () =>
      json(200, partialChoices(101, [1, 101])),
    );
    fireEvent.click(screen.getByRole("button", { name: "2 projects" }));
    await settle(harness);
    expect(screen.getByRole("checkbox", { name: EVERY })).toBeTruthy();
    expect(ticked()).toEqual(["acme/app-1", "acme/app-101"]);
  });

  it("keeps the found ones that were ticked once the box is emptied, and drops the rest", async () => {
    const { harness } = await openSearch(partialChoices(11, []));
    answerSearches(harness, {
      zeta: json(200, {
        projects: [
          found(101, "zeta/one"),
          found(102, "zeta/two"),
          found(103, "zeta/three"),
        ],
      }),
    });

    type("zeta");
    await pauseTyping();
    await settle(harness);
    expect(rows()).toEqual(["zeta/one", "zeta/two", "zeta/three"]);
    tick("zeta/one");
    tick("zeta/three");
    tick("zeta/three");
    type("");

    expect(rows()).toEqual([...ELEVEN, "zeta/one", "zeta/three"]);
    expect(ticked()).toEqual(["zeta/one"]);
  });

  it("asks once after quick typing, with the last text trimmed and in lower case", async () => {
    const { harness } = await openSearch(partialChoices(11, []));
    answerSearches(harness, {});

    for (const text of [" A ", " AC ", " ACM ", " ACME "]) {
      type(text);
      await advance(299);
    }
    expect(searches(harness)).toEqual([]);
    await advance(1);
    expect(searches(harness)).toEqual([searched("acme")]);
    await settle(harness);
    await pauseTyping();

    expect(searches(harness)).toEqual([searched("acme")]);
  });

  it("asks nothing for one character", async () => {
    const { harness } = await openSearch(partialChoices(11, []));
    answerSearches(harness, {});

    type(" z ");
    await pauseTyping();
    await settle(harness);

    expect(searches(harness)).toEqual([]);
  });

  it("asks nothing for a list that leaves no project out", async () => {
    const { harness } = await openSearch(choicesOf(11, []));
    answerSearches(harness, {});

    type("zeta");
    await pauseTyping();
    await settle(harness);

    expect(searches(harness)).toEqual([]);
  });

  it("gives up a question the text has moved on from, and shows only the later answer", async () => {
    const { harness } = await openSearch(partialChoices(11, []));
    answerSearches(harness, {
      zeta: json(200, { projects: [found(102, "zeta/later")] }),
    });
    const stale = Promise.withResolvers<EnvironmentTransportAnswer>();
    const signals: (AbortSignal | null | undefined)[] = [];
    const firstWasAborted: (boolean | undefined)[] = [];
    harness.cloudResponses.set(SEARCH, (request) => {
      if (searchedText(request.body) === "zet") {
        signals.push(request.signal);
        return stale.promise;
      }
      firstWasAborted.push(signals[0]?.aborted);
      return json(200, { projects: [found(102, "zeta/later")] });
    });

    type("zet");
    await pauseTyping();
    expect(searches(harness)).toHaveLength(1);
    type("zeta");
    await pauseTyping();
    await settle(harness);
    expect(rows()).toEqual(["zeta/later"]);
    stale.resolve(json(200, { projects: [found(101, "zeta/stale")] }));
    await settle(harness);

    expect(rows()).toEqual(["zeta/later"]);
    expect(firstWasAborted).toEqual([true]);
  });

  it("shows a found project as ticked under All, and still saves All", async () => {
    const { harness } = await openSearch({
      ...partialChoices(11, []),
      all: true,
    });
    answerSearches(harness, {
      zeta: json(200, { projects: [found(101, "zeta/one")] }),
    });
    harness.cloudResponses.set(SAVE, () => json(200, { all: true, count: 12 }));

    type("zeta");
    await pauseTyping();
    await settle(harness);
    expect(rows()).toEqual(["zeta/one"]);
    expect(ticked()).toEqual([EVERY, "zeta/one"]);
    fireEvent.click(button("Save"));
    await settle(harness);

    expect(saves(harness)).toEqual([
      {
        handle: "first-handle",
        projects: { mode: "all" },
        agreed: NONE_IN_USE,
      },
    ]);
  });

  it("turns All off when one found project is unticked, and keeps the others ticked", async () => {
    const { harness } = await openSearch({
      ...partialChoices(11, []),
      all: true,
    });
    answerSearches(harness, {
      zeta: json(200, {
        projects: [found(101, "zeta/one"), found(102, "zeta/two")],
      }),
    });
    harness.cloudResponses.set(SAVE, () =>
      json(200, { all: false, count: 12 }),
    );

    type("zeta");
    await pauseTyping();
    await settle(harness);
    expect(rows()).toEqual(["zeta/one", "zeta/two"]);
    tick("zeta/two");
    type("");

    expect(ticked()).toEqual([...ELEVEN, "zeta/one"]);
    fireEvent.click(button("Save"));
    const ids = [...ELEVEN.map((_, index) => String(index + 1)), "101"];
    await settle(harness);
    expect(saves(harness)).toEqual([picked(ids, NONE_IN_USE)]);
  });

  it("shows nothing while GitLab is silent, asks the next text again, and saves what is loaded", async () => {
    const { harness } = await openSearch(partialChoices(11, []));
    answerSearches(harness, {
      "app-1": json(503, { code: "connector_gitlab_projects_unavailable" }),
    });
    harness.cloudResponses.set(SAVE, () => json(200, { all: false, count: 1 }));

    type("app-1");
    const before = dialog().textContent;
    await pauseTyping();
    await settle(harness);
    expect(searches(harness)).toEqual([searched("app-1")]);
    expect(dialog().textContent).toBe(before);
    expect(rows()).toEqual(APP_1_MATCHES);

    holdNext(harness, SEARCH);
    type("app-11");
    const held = dialog().textContent;
    await pauseTyping();
    await advance(10);
    expect(searches(harness)).toEqual([searched("app-1"), searched("app-11")]);
    expect(dialog().textContent).toBe(held);
    expect(rows()).toEqual(["acme/app-11"]);
    expect(within(dialog()).queryByRole("status")).toBeNull();
    expect(within(dialog()).queryByRole("alert")).toBeNull();
    expect(within(dialog()).queryByTestId("muted-agent-spinner")).toBeNull();

    tick("acme/app-11");
    fireEvent.click(button("Save"));
    await advance(10);
    expect(saves(harness)).toEqual([picked(["11"], NONE_IN_USE)]);
  });

  it("shows nothing of an earlier answer while the next text is unanswered", async () => {
    const { harness } = await openSearch(partialChoices(11, []));
    answerSearches(harness, {
      "app-1": json(200, { projects: [found(101, "acme/app-101")] }),
    });
    type("app-1");
    await pauseTyping();
    await settle(harness);
    expect(rows()).toEqual([...APP_1_MATCHES, "acme/app-101"]);

    holdNext(harness, SEARCH);
    type("app-11");
    await pauseTyping();
    await advance(10);
    expect(searches(harness)).toHaveLength(2);

    expect(rows()).toEqual(["acme/app-11"]);
  });

  it("shows the server's answer as it came, and filters it by the path once the box holds another text", async () => {
    const { harness } = await openSearch(partialChoices(11, []));
    const answer = json(200, {
      projects: [found(101, "zeta/one"), found(102, "acme/other")],
    });
    answerSearches(harness, { zeta: answer, "zeta/": answer });
    type("zeta");
    await pauseTyping();
    await settle(harness);
    expect(rows()).toEqual(["zeta/one", "acme/other"]);
    tick("acme/other");
    expect(rows()).toEqual(["acme/other", "zeta/one"]);
    expect(ticked()).toEqual(["acme/other"]);

    const served = holdNext(harness, SEARCH);
    type("zeta/");
    expect(rows()).toEqual(["zeta/one"]);
    await pauseTyping();
    await advance(10);
    expect(searches(harness)).toEqual([searched("zeta"), searched("zeta/")]);
    expect(rows()).toEqual(["zeta/one"]);
    served.release(null);
    await settle(harness);

    expect(rows()).toEqual(["acme/other", "zeta/one"]);
  });

  it("has the box on a short list that leaves projects out, and finds one through it", async () => {
    const { harness } = await openSearch(partialChoices(3, []));
    answerSearches(harness, {
      zeta: json(200, { projects: [found(101, "zeta/one")] }),
    });

    type("zeta");
    await pauseTyping();
    await settle(harness);

    expect(rows()).toEqual(["zeta/one"]);
  });

  it.each([
    { title: "a server without the search", answer: json(404, {}) },
    { title: "a list that is over", answer: json(409, {}) },
    { title: "an answer it cannot read", answer: json(200, {}) },
  ])(
    "asks once on $title, and the box still filters",
    async ({ answer: refusal }) => {
      const { harness } = await openSearch(partialChoices(11, []));
      answerSearches(harness, { "app-1": refusal });

      type("app-1");
      await pauseTyping();
      await settle(harness);
      expect(searches(harness)).toEqual([searched("app-1")]);
      type("app-11");
      await pauseTyping();
      await settle(harness);

      expect(searches(harness)).toEqual([searched("app-1")]);
      expect(rows()).toEqual(["acme/app-11"]);
    },
  );

  it("searches the new list with its handle after a refused save", async () => {
    const { harness } = await openSearch(partialChoices(11, [1]));
    answerSearches(harness, {});
    harness.cloudResponses.set(SAVE, () =>
      json(409, { code: "revision_conflict" }),
    );
    answerWith(
      harness,
      CHOICES_READ,
      json(200, { ...partialChoices(11, [2]), handle: "second-handle" }),
    );
    type("zeta");
    await pauseTyping();
    await settle(harness);
    expect(searches(harness)).toHaveLength(1);

    fireEvent.click(button("Save"));
    await settle(harness);
    expect(ticked()).toEqual(["acme/app-2"]);
    type("omega");
    await pauseTyping();

    expect(searches(harness)).toEqual([
      searched("zeta"),
      { handle: "second-handle", search: "omega" },
    ]);
  });
});
