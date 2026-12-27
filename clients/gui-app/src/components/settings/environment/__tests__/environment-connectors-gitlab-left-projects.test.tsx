import { json } from "./environment-connectors-github-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitlabProjectsLeftResponse } from "@traycer/protocol/environment/gitlab-projects";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import { settled } from "./environment-connectors-plain-row-support";
import {
  CONNECTED,
  LEFT_PATH,
  mountGitlab,
  openPage,
  projectsAnswer,
  startOutage,
} from "./environment-connectors-gitlab-projects-support";
import type { TeamPageHarness } from "./team-configuration-test-support";

const TITLE = "240 projects not connected";

function page(names: readonly string[], more: boolean) {
  const answer: GitlabProjectsLeftResponse = {
    projects: names.map((name, index) => ({ id: String(index + 1), name })),
    more,
  };
  return json(200, answer);
}

/** Answers the list by its query, such as `page=2`. */
function answerPages(
  harness: TeamPageHarness,
  answers: Readonly<Record<string, EnvironmentTransportAnswer>>,
): void {
  harness.cloudResponses.set(`GET ${LEFT_PATH}`, (request) => {
    const query = new URL(request.url).searchParams.toString();
    return query in answers ? answers[query] : page([], false);
  });
}

function asked(harness: TeamPageHarness): string[] {
  return harness.cloudRequests
    .map((request) => new URL(request.url))
    .filter((url) => url.pathname === LEFT_PATH)
    .map((url) => url.searchParams.toString());
}

/** The window a press on the row's Show opens. */
async function openLeft(
  answers: Readonly<Record<string, EnvironmentTransportAnswer>>,
) {
  const harness = mountGitlab(
    CONNECTED,
    projectsAnswer({ left: { total: 1240, connected: 1000 } }),
  );
  answerPages(harness, answers);
  openPage(harness, "editor");
  const show = await screen.findByRole("button", { name: `Show: ${TITLE}` });
  fireEvent.click(show);
  const window = await screen.findByRole("dialog", { name: TITLE });
  return { harness, show, window };
}

function names(window: HTMLElement): (string | null)[] {
  return within(window)
    .queryAllByRole("listitem")
    .map((item) => item.textContent);
}

/** Makes every list as tall as `height` with none of it in view. */
function measureLists(height: number) {
  return vi
    .spyOn(Element.prototype, "scrollHeight", "get")
    .mockReturnValue(height);
}

describe("the GitLab projects that are not connected", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("lists them under the line's words, and Close returns to Show", async () => {
    const { show, window } = await openLeft({
      "page=1": page(["acme/a", "acme/b"], false),
    });
    await waitFor(() => expect(names(window)).toEqual(["acme/a", "acme/b"]));

    fireEvent.click(within(window).getByRole("button", { name: "Close" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(show));
  });

  it("asks for the next page while a page is too short to scroll", async () => {
    const { harness, window } = await openLeft({
      "page=1": page(["acme/a"], true),
      "page=2": page(["acme/b"], false),
    });

    await waitFor(() => expect(names(window)).toEqual(["acme/a", "acme/b"]));
    await settled(harness);
    expect(asked(harness)).toEqual(["page=1", "page=2"]);
  });

  it("asks for the next page only once the list is scrolled near its end", async () => {
    measureLists(1_000);
    const { harness, window } = await openLeft({
      "page=1": page(["acme/a"], true),
      "page=2": page(["acme/b"], false),
    });
    await waitFor(() => expect(names(window)).toEqual(["acme/a"]));
    const list = within(window).getByRole("list");

    list.scrollTop = 700;
    fireEvent.scroll(list);
    await settled(harness);
    expect(asked(harness)).toEqual(["page=1"]);
    list.scrollTop = 800;
    fireEvent.scroll(list);

    await waitFor(() => expect(names(window)).toEqual(["acme/a", "acme/b"]));
    expect(asked(harness)).toEqual(["page=1", "page=2"]);
  });

  it("keeps the window and the first page's names when an outage hits the next page", async () => {
    measureLists(1_000);
    const { harness, window } = await openLeft({
      "page=1": page(["acme/a"], true),
      "page=2": page(["acme/b"], false),
    });
    await waitFor(() => expect(names(window)).toEqual(["acme/a"]));
    const outage = await startOutage(harness, `GET ${LEFT_PATH}`);
    const list = within(window).getByRole("list");

    list.scrollTop = 800;
    fireEvent.scroll(list);
    await outage.over();

    expect(screen.getByRole("dialog", { name: TITLE })).toBe(window);
    expect(names(window)).toEqual(["acme/a"]);
    expect(
      within(window).getByText("Couldn’t load your projects."),
    ).toBeTruthy();
  });

  it("searches them on the server once typing rests", async () => {
    const { harness, window } = await openLeft({
      "page=1": page(["acme/a", "acme/b"], false),
      "page=1&search=zeta": page(["acme/zeta"], false),
    });
    await waitFor(() => expect(names(window)).toEqual(["acme/a", "acme/b"]));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    fireEvent.change(within(window).getByRole("searchbox"), {
      target: { value: " zeta " },
    });
    await act(() => vi.advanceTimersByTimeAsync(299));
    expect(asked(harness)).toEqual(["page=1"]);
    await act(() => vi.advanceTimersByTimeAsync(1));
    await act(() => vi.advanceTimersByTimeAsync(10));

    expect(names(window)).toEqual(["acme/zeta"]);
    expect(asked(harness)).toEqual(["page=1", "page=1&search=zeta"]);
  });

  it("says that nothing matches", async () => {
    const { window } = await openLeft({ "page=1": page([], false) });

    expect(await within(window).findByText("No match")).toBeTruthy();
  });

  it.each([
    { failed: "page=1", before: [] as string[] },
    { failed: "page=2", before: ["acme/a"] },
  ])(
    "offers Retry when $failed cannot be read, and asks it again only then",
    async ({ failed, before }) => {
      const answers: Record<string, EnvironmentTransportAnswer> = {
        "page=1": page(["acme/a"], true),
        "page=2": page(["acme/b"], false),
        [failed]: json(500, { code: "server_error" }),
      };
      const { harness, window } = await openLeft(answers);
      expect(
        await within(window).findByText("Couldn’t load your projects."),
      ).toBeTruthy();
      expect(names(window)).toEqual(before);
      await settled(harness);
      const reads = asked(harness).filter((query) => query === failed).length;

      answers[failed] = page(
        [failed === "page=1" ? "acme/a" : "acme/b"],
        failed === "page=1",
      );
      fireEvent.click(within(window).getByRole("button", { name: "Retry" }));

      await waitFor(() => expect(names(window)).toEqual(["acme/a", "acme/b"]));
      expect(reads).toBe(1);
    },
  );
});
