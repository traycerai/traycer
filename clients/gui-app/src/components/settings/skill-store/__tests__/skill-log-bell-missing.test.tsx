import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { __resetHostNotificationsStoreForTests } from "@/stores/notifications/host-notifications-store";
import { useSkillChangeLinesStore } from "@/stores/notifications/skill-change-lines-store";
import { DEFAULT_NOTIFICATION_NOTIFY } from "@/lib/notifications/notification-notify";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useSettingsOpenIntentStore } from "@/stores/tabs/settings-open-intent-store";
import { PERSONAL, TRAYCERAI, clock, mountBell } from "./skill-bell-surface";
import { TEAM_OWNER, skillOn } from "./skill-list-world";
import {
  ENVIRONMENT_ID,
  SkillStoreShell,
  findListRow,
  historyVersion,
  keepSkillReads,
  unmountSkillsPage,
} from "./skill-store-test-support";
import { textEdit, type Happened } from "./history-test-support";
import { HEAD, change, edit, showChanges } from "./skill-log-bell-test-support";

// A skill opened on its History draws a change.
vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

let hasFocus: MockInstance<typeof document.hasFocus> | null = null;

beforeEach(() => {
  hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
});

afterEach(() => {
  unmountSkillsPage();
  hasFocus?.mockRestore();
  hasFocus = null;
  __resetHostNotificationsStoreForTests();
  useSkillChangeLinesStore.setState({ userId: null, lines: [] });
  useSettingsOpenIntentStore.setState({ intent: null, lastId: 0 });
  useSettingsStore.setState({
    notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
  });
});

describe("a line in the bell whose change can't be opened", () => {
  it.each<{
    readonly why: string;
    readonly words: string;
    readonly happened: Happened;
    /** Whether the skill is still listed, its History without the change. */
    readonly listed: boolean;
  }>([
    {
      why: "an admin declined the edit, so the skill's History has no entry for it",
      words: "Integration head edited migrations",
      happened: textEdit("before", "after"),
      listed: true,
    },
    {
      why: "the skill is in neither the list nor Deleted",
      words: "Integration head edited migrations",
      happened: textEdit("before", "after"),
      listed: false,
    },
    {
      why: "a turned off skill is gone",
      words: "Integration head turned off migrations",
      happened: { kind: "turned", on: false },
      listed: false,
    },
  ])(
    "opens the page's History with nothing filtered, no window and no notice, where $why",
    async ({ words, happened, listed }) => {
      const shell = new SkillStoreShell();
      const { readAt, at } = clock();
      showChanges(
        shell,
        readAt,
        new Map([
          [ENVIRONMENT_ID, [change("migrations", at(2), HEAD, happened)]],
        ]),
      );
      if (listed) {
        shell.skills = [
          skillOn(TEAM_OWNER, "migrations", [{ kind: "environment" }]),
        ];
        shell.histories.set("migrations", [
          historyVersion({ version: "before", reason: "First draft" }),
        ]);
        shell.addVersion("before", { "SKILL.md": "# before\n" }, {});
      }
      // So that the visit to History below leaves the line in the bell.
      shell.hold("seen");
      mountBell(shell, [PERSONAL, TRAYCERAI]);
      const user = userEvent.setup();
      const line = await screen.findByRole("button", { name: words });
      await user.click(await screen.findByRole("tab", { name: /^History/ }));
      await user.type(
        await screen.findByRole("searchbox", { name: "Search history" }),
        "nothing like it",
      );
      await user.click(screen.getByRole("tab", { name: /^Shared/ }));

      await user.click(line);

      expect(
        await screen.findByRole("tab", { name: /^History/, selected: true }),
      ).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(
        screen.getByRole<HTMLInputElement>("searchbox", {
          name: "Search history",
        }).value,
      ).toBe("");
      expect(document.querySelector("[data-sonner-toast]")).toBeNull();
    },
  );

  it("stays on the skill's History where an older server can't name which change an accepted entry took", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    showChanges(
      shell,
      readAt,
      new Map([[ENVIRONMENT_ID, [edit("migrations", at(2))]]]),
    );
    shell.skills = [
      skillOn(TEAM_OWNER, "migrations", [{ kind: "environment" }]),
    ];
    shell.histories.set("migrations", [
      historyVersion({ version: "before", reason: "First draft" }),
      // Accepted, with nothing that says which request it was.
      historyVersion({
        version: "taken",
        reason: "Accepted",
        settled: { took: "request", by: HEAD, reason: "Tightened the steps." },
      }),
    ]);
    for (const version of ["before", "taken"])
      shell.addVersion(version, { "SKILL.md": `# ${version}\n` }, {});
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("button", {
        name: "Integration head edited migrations",
      }),
    );

    const skill = await screen.findByRole("dialog", { name: "migrations" });
    expect(
      await within(skill).findByRole("button", {
        name: /Tightened the steps/,
      }),
    ).toBeTruthy();
    expect(
      within(skill).getByRole("tab", { name: "History", selected: true }),
    ).toBeTruthy();
  });

  it("shows no other change while the skill's History is being read, and where that read fails says so with Retry in a window that stays", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    showChanges(
      shell,
      readAt,
      new Map([[ENVIRONMENT_ID, [edit("migrations", at(2))]]]),
    );
    shell.skills = [
      skillOn(TEAM_OWNER, "migrations", [{ kind: "environment" }]),
    ];
    const first = historyVersion({ version: "before", reason: "First draft" });
    shell.histories.set("migrations", [first]);
    for (const version of ["before", "after"])
      shell.addVersion(version, { "SKILL.md": `# ${version}\n` }, {});
    const harness = mountBell(shell, [PERSONAL, TRAYCERAI]);
    keepSkillReads(harness);
    const user = userEvent.setup();
    const line = await screen.findByRole("button", {
      name: "Integration head edited migrations",
    });
    // The skill's History was read before the change the line tells of.
    await user.click(await findListRow("migrations"));
    const before = await screen.findByRole("dialog", { name: "migrations" });
    await user.click(within(before).getByRole("tab", { name: "History" }));
    await within(before).findByRole("button", { name: /First draft/ });
    await user.click(
      within(before).getAllByRole("button", { name: "Close" })[0],
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    shell.histories.set("migrations", [
      first,
      historyVersion({ version: "after", reason: "The change told of" }),
    ]);
    const release = shell.hold("history");

    await user.click(line);

    const skill = await screen.findByRole("dialog", { name: "migrations" });
    expect(
      within(skill).queryByRole("button", { name: /First draft/ }),
    ).toBeNull();
    expect(within(skill).queryByTestId("diff-patch")).toBeNull();

    shell.failing.set("history", { kind: "no_response" });
    release();

    const retry = await within(skill).findByRole("button", { name: "Retry" });
    expect(skill.isConnected).toBe(true);
    shell.failing.delete("history");
    await user.click(retry);
    expect(
      (
        await within(skill).findByRole("button", { name: /The change told of/ })
      ).getAttribute("aria-pressed"),
    ).toBe("true");
  });
});
