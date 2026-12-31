import "../../../../../__tests__/test-browser-apis";
import { act, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { SKILLS_ROUTES } from "@traycer-clients/shared/host-client/skills-request";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { READ_SKILL_FAILED } from "@/components/settings/skill-store/skill-dialog-words";
import { openHistory, skillInUse } from "./skill-history-test-support";
import {
  SkillStoreShell,
  diffLines,
  findNotice,
  historyVersion,
  keepSkillReads,
  mountSkillsPage,
  unmountSkillsPage,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

/**
 * A skill with one shared version for each of `texts`, the oldest first and
 * named "Change 1", its `SKILL.md` holding that text. The newest is in use.
 */
function shellWithVersions(texts: readonly string[]): SkillStoreShell {
  const shell = new SkillStoreShell();
  const newest = `v${String(texts.length)}`;
  shell.skills = [skillInUse(newest, { shared: newest })];
  shell.histories.set(
    "notes",
    texts.map((_, index) =>
      historyVersion({
        version: `v${String(index + 1)}`,
        reason: `Change ${String(index + 1)}`,
      }),
    ),
  );
  texts.forEach((text, index) => {
    shell.addVersion(`v${String(index + 1)}`, { "SKILL.md": `${text}\n` }, {});
  });
  return shell;
}

function mountKeepingReads(shell: SkillStoreShell): TeamPageHarness {
  const { harness } = mountSkillsPage(shell, "team", "admin");
  keepSkillReads(harness);
  return harness;
}

/** History with the newest entry's comparison drawn, and nothing still being read. */
async function openDrawnHistory(
  user: UserEvent,
  harness: TeamPageHarness,
): Promise<HTMLElement> {
  const dialog = await openHistory(user);
  await within(dialog).findByTestId("diff-patch");
  await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
  return dialog;
}

function entry(dialog: HTMLElement, reason: string): HTMLElement {
  return within(dialog).getByRole("button", { name: new RegExp(reason) });
}

function versionsAsked(shell: SkillStoreShell): readonly string[] {
  return shell.callsTo("version").map((call) => String(call.body.version));
}

function timesEach(asked: readonly string[]): Record<string, number> {
  return Object.fromEntries(
    [...Map.groupBy(asked, (each) => each)].map(([each, all]) => [
      each,
      all.length,
    ]),
  );
}

describe("History reads its newest entries before one is chosen", () => {
  it("draws the second entry's comparison with no request answered after it is chosen", async () => {
    const shell = shellWithVersions(["one", "two", "three"]);
    const harness = mountKeepingReads(shell);
    const user = userEvent.setup();
    const dialog = await openDrawnHistory(user, harness);
    for (const route of SKILLS_ROUTES) shell.hold(route);

    await user.click(entry(dialog, "Change 2"));

    expect(diffLines()).toEqual({ removed: ["one"], added: ["two"] });
  });

  it("says nothing of a read ahead that failed, and asks again when that entry is chosen", async () => {
    const shell = shellWithVersions(["one", "two", "three"]);
    shell.failingVersions.set("v1", { kind: "no_response" });
    const harness = mountKeepingReads(shell);
    const user = userEvent.setup();
    const dialog = await openDrawnHistory(user, harness);
    const timesAskedForTheFirst = (): number | undefined =>
      timesEach(versionsAsked(shell)).v1;
    expect(timesAskedForTheFirst()).toBe(1);

    // A notice of the test's own, so that one the read raised would be there.
    act(() => {
      toast("canary");
    });
    await findNotice("canary");
    expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(1);
    expect(within(dialog).queryByText(READ_SKILL_FAILED)).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Retry" })).toBeNull();

    shell.failingVersions.delete("v1");
    await user.click(entry(dialog, "Change 2"));

    await waitFor(() => {
      expect(diffLines()).toEqual({ removed: ["one"], added: ["two"] });
    });
    expect(timesAskedForTheFirst()).toBe(2);
  });

  it("reads ahead the newest six entries and no older one", async () => {
    const shell = shellWithVersions([
      "one",
      "two",
      "three",
      "four",
      "five",
      "six",
      "seven",
      "eight",
    ]);
    const harness = mountKeepingReads(shell);

    await openDrawnHistory(userEvent.setup(), harness);

    // The sixth newest entry compares `v3` with `v2`; `v1` is only the older two's.
    expect([...new Set(versionsAsked(shell))].sort()).toEqual([
      "v2",
      "v3",
      "v4",
      "v5",
      "v6",
      "v7",
      "v8",
    ]);
  });

  it("asks once for a version or a file that two entries share", async () => {
    // Every entry but the newest and the oldest shares both its versions with
    // a neighbour, and each text is on a side of more than one entry.
    const shell = shellWithVersions(["one", "two", "one", "four"]);
    const harness = mountKeepingReads(shell);

    await openDrawnHistory(userEvent.setup(), harness);

    // `v4`, the version in use, is read again by whatever opens on it.
    const versions = timesEach(versionsAsked(shell));
    expect([versions.v1, versions.v2, versions.v3]).toEqual([1, 1, 1]);
    expect(timesEach(shell.textsAsked())).toEqual({ one: 1, two: 1, four: 1 });
  });

  it("asks for no file at all of versions that bring their SKILL.md, before or after an older entry is chosen", async () => {
    const shell = shellWithVersions(["one", "two", "three"]);
    shell.entryFile = "sent";
    const harness = mountKeepingReads(shell);
    const user = userEvent.setup();
    const dialog = await openDrawnHistory(user, harness);

    await user.click(entry(dialog, "Change 2"));

    expect(diffLines()).toEqual({ removed: ["one"], added: ["two"] });
    expect(shell.textsAsked()).toEqual([]);
  });
});
