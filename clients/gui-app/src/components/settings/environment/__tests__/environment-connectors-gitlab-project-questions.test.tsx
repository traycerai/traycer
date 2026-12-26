import { json } from "./environment-connectors-github-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { QueryObserver } from "@tanstack/react-query";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import type { GitlabProjectsInUse } from "@traycer/protocol/environment/gitlab-projects";
import {
  answerWith,
  holdNext,
  settled,
} from "./environment-connectors-plain-row-support";
import type { TeamPageHarness } from "./team-configuration-test-support";
import {
  CHOICES_READ,
  NONE_IN_USE,
  SAVE,
  SECOND_HANDLE,
  button,
  choicesNamed,
  choicesOf,
  dialog,
  group,
  openDialog,
  picked,
  projectsAnswer,
  saves,
  tick,
  ticked,
} from "./environment-connectors-gitlab-projects-support";

/** What a save answers: one project on. */
const ONE_ON = projectsAnswer({ count: 1, names: ["acme/app-1"], picked: 1 });

/** Three projects, all on, and a Save the server answers as still in use. */
async function openInUse(inUse: GitlabProjectsInUse) {
  const opened = await openDialog(
    choicesNamed(["acme/web", "acme/api", "acme/docs"]),
  );
  opened.harness.cloudResponses.set(SAVE, () => json(200, { inUse }));
  return opened;
}

async function question(name: string): Promise<HTMLElement> {
  return screen.findByRole("dialog", { name });
}

function answer(asked: HTMLElement, name: string): HTMLElement {
  return within(asked).getByRole("button", { name });
}

/** The window's Save, whatever it counts. */
function save(): HTMLElement {
  return within(dialog()).getByRole("button", { name: /^Save/u });
}

describe("saving without a GitLab project a bot still hears", () => {
  it.each([
    {
      inUse: { projectIds: ["1"], bots: 1 },
      title: "Disconnect acme/web?",
      effect: "1 bot stops hearing this project.",
      confirm: "Disconnect",
    },
    {
      inUse: { projectIds: ["1"], bots: 3 },
      title: "Disconnect acme/web?",
      effect: "3 bots stop hearing this project.",
      confirm: "Disconnect",
    },
    {
      // The list has no name for it.
      inUse: { projectIds: ["90224659"], bots: 1 },
      title: "Disconnect 1 project?",
      effect: "1 bot stops hearing this project.",
      confirm: "Disconnect",
    },
    {
      inUse: { projectIds: ["1", "2"], bots: 1 },
      title: "Disconnect 2 projects?",
      effect: "1 bot stops hearing them.",
      confirm: "Disconnect",
    },
    {
      inUse: {
        projectIds: ["1", "2"],
        bots: 3,
        stopsNew: true,
      },
      title: "Disconnect 2 projects?",
      effect: "3 bots stop hearing them, and new projects stop joining.",
      confirm: "Disconnect",
    },
    {
      inUse: { projectIds: [], bots: 0, stopsNew: true },
      title: "Connect only these projects?",
      effect: "New projects stop joining.",
      confirm: "Save",
    },
  ])(
    "asks '$title $effect', and $confirm sends what was shown as agreed",
    async ({ inUse, title, effect, confirm }) => {
      const { harness } = await openInUse(inUse);
      tick("acme/web");

      fireEvent.click(save());
      const asked = await question(title);

      expect(within(asked).getByText(effect)).toBeTruthy();
      expect(saves(harness)).toEqual([picked(["2", "3"], [], NONE_IN_USE)]);

      harness.cloudResponses.set(SAVE, () => json(200, ONE_ON));
      fireEvent.click(answer(asked, confirm));

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(saves(harness)).toEqual([
        picked(["2", "3"], [], NONE_IN_USE),
        picked(["2", "3"], [], inUse),
      ]);
    },
  );

  it.each([
    {
      way: "Cancel",
      leave: (asked: HTMLElement) => fireEvent.click(answer(asked, "Cancel")),
    },
    {
      way: "Escape",
      leave: (asked: HTMLElement) =>
        fireEvent.keyDown(asked, { key: "Escape" }),
    },
  ])(
    "leaves the ticks as they were after $way, and sends nothing more",
    async ({ leave }) => {
      const { harness } = await openInUse({ projectIds: ["1"], bots: 1 });
      tick("acme/web");

      fireEvent.click(save());
      const asked = await question("Disconnect acme/web?");
      // The question takes Escape only once its layer's effects have run.
      await act(async () => {});
      leave(asked);

      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: "Disconnect acme/web?" }),
        ).toBeNull(),
      );
      await waitFor(() => expect(document.activeElement).toBe(save()));
      await settled(harness);
      expect(ticked()).toEqual(["acme/api", "acme/docs"]);
      expect(saves(harness)).toHaveLength(1);
    },
  );

  it("asks again when Disconnect is answered as still in use, and sends the new numbers", async () => {
    const { harness } = await openInUse({ projectIds: ["1"], bots: 1 });
    tick("acme/web");
    tick("acme/api");
    fireEvent.click(save());
    const first = await question("Disconnect acme/web?");

    const more = { projectIds: ["1", "2"], bots: 2 };
    harness.cloudResponses.set(SAVE, () => json(200, { inUse: more }));
    fireEvent.click(answer(first, "Disconnect"));
    const second = await question("Disconnect 2 projects?");
    expect(within(second).getByText("2 bots stop hearing them.")).toBeTruthy();

    harness.cloudResponses.set(SAVE, () => json(200, ONE_ON));
    fireEvent.click(answer(second, "Disconnect"));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(saves(harness)).toEqual([
      picked(["3"], [], NONE_IN_USE),
      picked(["3"], [], { projectIds: ["1"], bots: 1 }),
      picked(["3"], [], more),
    ]);
  });

  it("keeps the second press of a double press on Cancel from the Save behind it", async () => {
    const { harness } = await openInUse({ projectIds: ["1"], bots: 1 });
    tick("acme/web");
    fireEvent.click(save());
    const asked = await question("Disconnect acme/web?");

    fireEvent.click(answer(asked, "Cancel"), { detail: 1 });
    fireEvent.click(save(), { detail: 2 });
    await settled(harness);

    expect(saves(harness)).toHaveLength(1);
  });

  it("does not take the second press of a double press on Save as the answer", async () => {
    const { harness } = await openInUse({ projectIds: ["1"], bots: 1 });
    tick("acme/web");

    fireEvent.click(save(), { detail: 1 });
    const asked = await question("Disconnect acme/web?");
    fireEvent.click(answer(asked, "Disconnect"), { detail: 2 });
    await settled(harness);

    expect(saves(harness)).toHaveLength(1);
    expect(await question("Disconnect acme/web?")).toBeTruthy();
  });
});

/** A read a bot's open window holds, and how often it was asked for. */
function watchRead(harness: TeamPageHarness, queryKey: readonly unknown[]) {
  const queryFn = vi.fn(() => null);
  const stop = new QueryObserver(harness.queryClient, {
    queryKey,
    queryFn,
    staleTime: Infinity,
  }).subscribe(() => {});
  return { queryFn, stop };
}

describe("the bots' GitLab reads after a save of the list", () => {
  it("are asked again once the list is saved, and not while the save asks first", async () => {
    const { harness } = await openInUse({ projectIds: ["1"], bots: 1 });
    const scope = { client: {}, signIn: null };
    const bot = { taskId: "task", botOwnerKey: "owner", botChatId: "chat" };
    const options = (provider: string) =>
      botConnectorQueryKeys.options(scope, bot, {
        provider,
        installKey: "install",
        scopeKind: "project",
      });
    const reads = [
      botConnectorQueryKeys.gitlab(scope, bot),
      options("gitlab"),
      options("sentry"),
    ].map((key) => watchRead(harness, key));
    const asked = () => reads.map((read) => read.queryFn.mock.calls.length);
    await settled(harness);
    expect(asked()).toEqual([1, 1, 1]);

    tick("acme/web");
    fireEvent.click(save());
    const shown = await question("Disconnect acme/web?");
    await settled(harness);
    expect(asked()).toEqual([1, 1, 1]);

    harness.cloudResponses.set(SAVE, () => json(200, ONE_ON));
    fireEvent.click(answer(shown, "Disconnect"));

    await waitFor(() => expect(asked()).toEqual([2, 2, 1]));
    for (const read of reads) read.stop();
  });
});

/** The 409 a save gets when `choices` replaced the list it was made from. */
function changedAnswer(
  choices: unknown,
  changed: readonly string[],
  changedGroups: readonly string[],
) {
  return json(409, {
    code: "revision_conflict",
    choices,
    changed,
    changedGroups,
  });
}

const CHANGED_LINE = "The projects changed. Check them and save again.";

/** The rows that say somebody else changed them. */
function marked(): (string | null)[] {
  return within(dialog())
    .queryAllByRole("listitem")
    .filter((row) => within(row).queryByText("Changed") !== null)
    .map((row) => within(row).getByRole("checkbox").getAttribute("aria-label"));
}

describe("a GitLab save somebody else got ahead of", () => {
  it("shows the list as it is now with the person's own changes on top", async () => {
    const { harness } = await openDialog(choicesOf(4, [1, 2]));
    const now = { ...choicesOf(4, [1, 3]), handle: SECOND_HANDLE };
    harness.cloudResponses.set(SAVE, () => changedAnswer(now, ["2", "3"], []));
    tick("acme/app-4");

    fireEvent.click(button("Save 3 projects"));

    expect(await screen.findByText(CHANGED_LINE)).toBeTruthy();
    expect(ticked()).toEqual(["acme/app-1", "acme/app-3", "acme/app-4"]);
    expect(marked()).toEqual(["acme/app-2", "acme/app-3"]);
    harness.cloudResponses.set(SAVE, () => json(200, ONE_ON));
    fireEvent.click(button("Save 3 projects"));
    await waitFor(() =>
      expect(saves(harness).at(-1)).toEqual({
        ...picked(["1", "3", "4"], [], NONE_IN_USE),
        handle: SECOND_HANDLE,
      }),
    );
  });

  it.each([
    { changed: ["1"], changedGroups: [], mark: ["acme/web"] },
    { changed: [], changedGroups: ["1"], mark: ["acme/payments"] },
  ])(
    "marks only $mark where a group and a project share an id",
    async ({ changed, changedGroups, mark }) => {
      const list = {
        ...choicesNamed(["acme/web"]),
        groups: [group(1, "acme/payments", 2, false)],
      };
      const { harness } = await openDialog(list);
      harness.cloudResponses.set(SAVE, () =>
        changedAnswer(
          { ...list, handle: SECOND_HANDLE },
          changed,
          changedGroups,
        ),
      );

      fireEvent.click(button("Save 1 project"));

      await screen.findByText(CHANGED_LINE);
      expect(marked()).toEqual(mark);
    },
  );

  it("reads the list again from an older server that says only that it changed", async () => {
    const { harness } = await openDialog(choicesOf(3, [1, 2]));
    harness.cloudResponses.set(SAVE, () =>
      json(409, { code: "revision_conflict" }),
    );
    const reread = holdNext(harness, CHOICES_READ);
    tick("acme/app-3");

    fireEvent.click(button("Save 3 projects"));
    await reread.asked();
    expect(screen.queryByText(CHANGED_LINE)).toBeNull();
    reread.release(json(200, { ...choicesOf(3, [2]), handle: SECOND_HANDLE }));

    expect(await screen.findByText(CHANGED_LINE)).toBeTruthy();
    expect(ticked()).toEqual(["acme/app-2", "acme/app-3"]);
  });

  it("carries the ticks to the list a Retry reads, where an older server's reread failed", async () => {
    const { harness } = await openDialog(choicesOf(3, [1, 2]));
    harness.cloudResponses.set(SAVE, () =>
      json(409, { code: "revision_conflict" }),
    );
    harness.cloudResponses.set(CHOICES_READ, () =>
      json(200, { ...choicesOf(3, [2]), handle: SECOND_HANDLE }),
    );
    const restore = answerWith(
      harness,
      CHOICES_READ,
      json(503, { code: "connector_gitlab_projects_unavailable" }),
    );
    tick("acme/app-3");
    fireEvent.click(button("Save 3 projects"));
    const retry = await within(dialog()).findByRole("button", {
      name: "Retry",
    });

    restore();
    fireEvent.click(retry);

    expect(await screen.findByText(CHANGED_LINE)).toBeTruthy();
    expect(ticked()).toEqual(["acme/app-2", "acme/app-3"]);
  });
});
