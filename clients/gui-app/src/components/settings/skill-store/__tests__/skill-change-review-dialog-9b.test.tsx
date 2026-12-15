import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { setMobileApp } from "@/lib/mobile-app";
import {
  SkillStoreShell,
  byBot,
  diffLines,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  type WaitingChange,
} from "./skill-store-test-support";

const personalHost = vi.hoisted(() => ({ hosts: [] as HostScopeOption[] }));
const originalMatchMedia = window.matchMedia.bind(window);

vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/settings/host-scope/use-host-scope")
      >();
    return {
      ...actual,
      usePersonalHostScope: () => ({ hosts: personalHost.hosts }),
    };
  },
);

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

vi.mock("../built-in-following-dialog", () => ({
  BuiltInFollowingDialog: () => null,
}));

afterEach(() => {
  unmountSkillsPage();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  personalHost.hosts = [];
  setMobileApp(false);
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: originalMatchMedia,
  });
});

beforeEach(() => {
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  personalHost.hosts = [];
  setMobileApp(false);
});

const FILED_BY_TRAYCER = { person: null, bot: null, traycer: true } as const;

function builtinSkill(
  waiting: readonly WaitingChange[],
  fields: Partial<ListedSkill>,
): ListedSkill {
  return listedSkill({
    skillId: "traycer-review",
    builtIn: { name: "traycer-review", settled: "app-v0" },
    shared: "ours-v1",
    waiting,
    ...fields,
  });
}

function shellWith(...skills: ListedSkill[]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [...skills];
  shell.addVersion(
    "ours-v1",
    { "SKILL.md": "our current wording\n" },
    { name: "traycer-review" },
  );
  shell.addVersion(
    "app-v0",
    { "SKILL.md": "the settled wording\n" },
    { name: "traycer-review" },
  );
  for (const skill of skills) {
    for (const change of skill.waiting) {
      shell.addVersion(
        change.version,
        { "SKILL.md": `${change.version} wording\n` },
        { name: change.name },
      );
    }
  }
  return shell;
}

function traycerUpdate(version: string): WaitingChange {
  return waitingChange({
    version,
    name: "traycer-review",
    by: FILED_BY_TRAYCER,
    reason: "",
    at: minutesAgo(10),
  });
}

async function openReview(user: UserEvent): Promise<HTMLElement> {
  const strip = await screen.findByRole("region", { name: "Needs approval" });
  const actions = within(strip).queryAllByRole("button", { name: "Review" });
  await user.click(
    actions[0] ?? within(strip).getByRole("button", { name: "View" }),
  );
  return screen.findByRole("dialog");
}

describe("Traycer's update review", () => {
  it.each([
    { button: "Keep yours", resultVersion: "ours-v1", reason: "Declined" },
    {
      button: "Take Traycer's",
      resultVersion: "traycer-v1",
      reason: "Accepted",
    },
  ] as const)(
    "$button reconciles the update to the selected version",
    async ({ button, resultVersion, reason }) => {
      const change = traycerUpdate("traycer-v1");
      const shell = shellWith(builtinSkill([change], {}));
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const review = await openReview(user);

      await waitFor(() => {
        expect(diffLines()).toEqual({
          removed: ["our current wording"],
          added: ["traycer-v1 wording"],
        });
      });
      const choice = within(review).getByRole("button", { name: button });
      await waitFor(() => {
        if (choice.hasAttribute("disabled"))
          throw new Error("Review choice is disabled");
      });
      await user.click(choice);

      await waitFor(() => {
        expect(shell.writes()).toEqual([
          {
            kind: "reconcile",
            skillId: "traycer-review",
            base: "ours-v1",
            replaced: ["traycer-v1"],
            result: { version: resultVersion },
            reason,
          },
        ]);
      });
    },
  );

  it("compares the current copy with Traycer's update, then the settled marker with the update", async () => {
    const shell = shellWith(builtinSkill([traycerUpdate("traycer-v1")], {}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);

    expect(await within(review).findByText("Yours")).toBeTruthy();
    expect(within(review).getByText("Traycer's")).toBeTruthy();
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["our current wording"],
        added: ["traycer-v1 wording"],
      });
    });

    await user.click(
      within(review).getByRole("button", { name: "Traycer's changes" }),
    );

    expect(await within(review).findByText("Before")).toBeTruthy();
    expect(within(review).getByText("Now")).toBeTruthy();
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["the settled wording"],
        added: ["traycer-v1 wording"],
      });
    });
  });

  it("shows the Keep yours action hint", async () => {
    const shell = shellWith(builtinSkill([traycerUpdate("traycer-v1")], {}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);

    await user.hover(
      within(review).getByRole("button", { name: "Keep yours" }),
    );

    expect(await screen.findByText("Keeps yours.")).toBeTruthy();
  });

  it("shows the Take Traycer's action hint", async () => {
    const shell = shellWith(builtinSkill([traycerUpdate("traycer-v1")], {}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);

    await user.hover(
      within(review).getByRole("button", { name: "Take Traycer's" }),
    );

    expect(
      await screen.findByText("Replaces yours with Traycer's."),
    ).toBeTruthy();
  });

  it.each([
    { button: "Decline", resultVersion: "ours-v1", reason: "Declined" },
    { button: "Accept", resultVersion: "agent-v1", reason: "Accepted" },
  ] as const)(
    "an agent's $button also drops the waiting Traycer update",
    async ({ button, resultVersion, reason }) => {
      const agentChange = waitingChange({
        version: "agent-v1",
        name: "traycer-review",
        by: byBot("Scribe"),
        at: minutesAgo(60),
      });
      const traycerChange = traycerUpdate("traycer-v1");
      const otherAgentChange = waitingChange({
        version: "other-agent-v1",
        name: "traycer-review",
        by: byBot("Scribe"),
        at: minutesAgo(45),
      });
      const shell = shellWith(
        builtinSkill([agentChange, traycerChange, otherAgentChange], {}),
      );
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const review = await openReview(user);

      expect(
        within(review).getByText(
          "Traycer's update is also waiting on this skill. Either choice drops it.",
        ),
      ).toBeTruthy();
      expect(
        within(review).getByText(
          "Another change is waiting on this skill. Either choice drops it.",
        ),
      ).toBeTruthy();
      await waitFor(() => {
        expect(diffLines()).toEqual({
          removed: ["our current wording"],
          added: ["agent-v1 wording"],
        });
      });
      const choice = within(review).getByRole("button", { name: button });
      await waitFor(() => {
        if (choice.hasAttribute("disabled"))
          throw new Error("Review choice is disabled");
      });

      await user.click(choice);

      await waitFor(() => {
        expect(shell.writes()).toEqual([
          {
            kind: "reconcile",
            skillId: "traycer-review",
            base: "ours-v1",
            replaced: ["agent-v1", "traycer-v1", "other-agent-v1"],
            result: { version: resultVersion },
            reason,
          },
        ]);
      });
    },
  );

  it("shows no decision to someone who is not a reviewer", async () => {
    const shell = shellWith(
      builtinSkill([traycerUpdate("traycer-v1")], { reviewer: false }),
    );
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();
    const review = await openReview(user);

    expect(
      within(review).queryByRole("button", { name: "Keep yours" }),
    ).toBeNull();
    expect(
      within(review).queryByRole("button", { name: "Take Traycer's" }),
    ).toBeNull();
    expect(within(review).getByText("Waiting for an admin")).toBeTruthy();
  });

  it("opens a fresh host-pinned landing draft with the approved request and leaves it unsent", async () => {
    personalHost.hosts = [
      hostScopeOptionFixture({
        hostId: "dead-computer",
        isActive: true,
        connectable: true,
      }),
      hostScopeOptionFixture({
        hostId: "my-computer",
        isActive: false,
        connectable: true,
      }),
    ];
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "dead-computer",
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
        {
          hostId: "my-computer",
          kind: "local",
          teamOwned: false,
          route: "direct",
        },
      ],
      localHostId: "my-computer",
      readyComputers: ["my-computer"],
      pool: "disabled",
    });
    authority.goCold("dead-computer");
    const shell = shellWith(builtinSkill([traycerUpdate("traycer-v1")], {}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);

    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["our current wording"],
        added: ["traycer-v1 wording"],
      });
    });
    const merge = within(review).getByRole("button", {
      name: "Merge with an agent",
    });
    await waitFor(() => {
      if (merge.hasAttribute("disabled"))
        throw new Error("Merge action is disabled");
    });
    await user.click(merge);

    const draft = useLandingDraftStore.getState().drafts[0];
    expect(draft).toMatchObject({
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "Traycer updated traycer-review, which we changed. Merge Traycer's update into ours and show me the result before you save it.",
              },
            ],
          },
        ],
      },
      namedHostId: "my-computer",
    });
    expect(shell.writes()).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the Merge with an agent action hint", async () => {
    personalHost.hosts = [hostScopeOptionFixture({ hostId: "my-computer" })];
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "my-computer",
          kind: "local",
          teamOwned: false,
          route: "direct",
        },
      ],
      localHostId: "my-computer",
      readyComputers: ["my-computer"],
      pool: "disabled",
    });
    const shell = shellWith(builtinSkill([traycerUpdate("traycer-v1")], {}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);

    await user.hover(
      within(review).getByRole("button", { name: "Merge with an agent" }),
    );

    expect(
      await screen.findByText("Opens a new chat with the request written."),
    ).toBeTruthy();
  });

  it("omits Merge with an agent when no personal computer is available", async () => {
    const shell = shellWith(builtinSkill([traycerUpdate("traycer-v1")], {}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);

    expect(
      within(review).queryByRole("button", { name: "Merge with an agent" }),
    ).toBeNull();
  });

  it("omits Merge with an agent in the installed mobile app when a personal computer is available", async () => {
    setMobileApp(true);
    personalHost.hosts = [hostScopeOptionFixture({ hostId: "my-computer" })];
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "my-computer",
          kind: "local",
          teamOwned: false,
          route: "direct",
        },
      ],
      localHostId: "my-computer",
      readyComputers: ["my-computer"],
      pool: "disabled",
    });
    const shell = shellWith(builtinSkill([traycerUpdate("traycer-v1")], {}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);

    expect(
      within(review).queryByRole("button", { name: "Merge with an agent" }),
    ).toBeNull();
  });

  it("keeps Merge with an agent in a narrow desktop or phone-sized browser with a reachable personal computer", async () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches:
          query === "(width < 768px)" || originalMatchMedia(query).matches,
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
    expect(window.matchMedia("(width < 768px)").matches).toBe(true);
    personalHost.hosts = [hostScopeOptionFixture({ hostId: "my-computer" })];
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "my-computer",
          kind: "local",
          teamOwned: false,
          route: "direct",
        },
      ],
      localHostId: "my-computer",
      readyComputers: ["my-computer"],
      pool: "disabled",
    });
    const shell = shellWith(builtinSkill([traycerUpdate("traycer-v1")], {}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);

    expect(
      await within(review).findByRole("button", {
        name: "Merge with an agent",
      }),
    ).toBeTruthy();
  });

  it("omits Merge with an agent when every personal computer is dead", async () => {
    personalHost.hosts = [
      hostScopeOptionFixture({
        hostId: "dead-computer-a",
        isActive: true,
        connectable: true,
      }),
      hostScopeOptionFixture({
        hostId: "dead-computer-b",
        isActive: false,
        connectable: true,
      }),
    ];
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "dead-computer-a",
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
        {
          hostId: "dead-computer-b",
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      pool: "disabled",
    });
    authority.goCold("dead-computer-a");
    authority.goCold("dead-computer-b");
    const shell = shellWith(builtinSkill([traycerUpdate("traycer-v1")], {}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);

    expect(
      within(review).queryByRole("button", { name: "Merge with an agent" }),
    ).toBeNull();
  });
});
