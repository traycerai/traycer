import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requireViewingHostClient } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import type { ChosenSignIn } from "@/lib/auth/auth-service";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { holdDrawing } from "./diff-drawing-gate";
import {
  bySource,
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  type ShellAnswer,
  answered,
  byAgent,
  botPictureIn,
  byBotChat,
  byWorkerOf,
  findNotice,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  needsApprovalRowButton,
  noticeIsShown,
  queryNeedsApprovalRowButton,
  unmountSkillsPage,
  waitingChange,
  openNeedsApproval,
  querySelectionBar,
  selectionBar,
  shownOne,
} from "./skill-store-test-support";
import {
  newSkillProposal,
  ordinaryChangeSkill,
  customizedRepositoryUpdate,
  competingImportedSkill,
  shellWithSettlement,
  tickSkill,
} from "./skill-needs-approval-test-support";

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireViewingHostClient(),
}));

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(() => {
  unmountSkillsPage();
});

describe("Needs approval selection lifecycle and bulk settlement outcomes", () => {
  it("prunes a settled skill from selection so a later waiting change on it is not pre-checked", async () => {
    const alpha = ordinaryChangeSkill(
      "alpha",
      "alpha-w1",
      "Alpha workflow.",
      minutesAgo(90),
    );
    const beta = ordinaryChangeSkill(
      "beta",
      "beta-w1",
      "Beta workflow.",
      minutesAgo(60),
    );
    const shell = shellWithSettlement([alpha, beta]);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await tickSkill(user, strip, "alpha");
    await tickSkill(user, strip, "beta");
    expect(within(selectionBar()).getByText("2 selected")).toBeTruthy();

    shell.skills = [{ ...alpha, waiting: [] }, beta];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });
    await waitFor(() =>
      expect(queryNeedsApprovalRowButton(strip, "alpha", false)).toBeNull(),
    );
    expect(within(selectionBar()).getByText("1 selected")).toBeTruthy();

    shell.skills = [
      ordinaryChangeSkill(
        "alpha",
        "alpha-w2",
        "Alpha workflow.",
        minutesAgo(5),
      ),
      beta,
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });
    await waitFor(() =>
      expect(needsApprovalRowButton(strip, "alpha", false)).toBeTruthy(),
    );
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select alpha" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select beta" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(within(selectionBar()).getByText("1 selected")).toBeTruthy();
  });

  it("auto-closes the bulk confirmation dialog if a background refetch resolves the competing row", async () => {
    const triage = ordinaryChangeSkill(
      "triage",
      "triage-w1",
      "Sort bugs.",
      minutesAgo(60),
    );
    const competing = competingImportedSkill({ reviewer: true });
    const shell = shellWithSettlement([triage, competing]);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await tickSkill(user, strip, "triage");
    await tickSkill(user, strip, "review-rules");
    await user.click(
      within(selectionBar()).getByRole("button", { name: "Approve" }),
    );
    await screen.findByRole("dialog", { name: "Approve selected changes?" });

    shell.skills = [triage, { ...competing, waiting: [] }];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select triage" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("keeps the Accept 1, skip 1 button steady during the post-write reread, then closes and leaves the skipped one ticked", async () => {
    const shell = shellWithSettlement([
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
      competingImportedSkill({ reviewer: true }),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await tickSkill(user, strip, "triage");
    await tickSkill(user, strip, "review-rules");
    await user.click(
      within(selectionBar()).getByRole("button", { name: "Approve" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "Approve selected changes?",
    });

    const releaseList = shell.hold("list");
    try {
      await user.click(
        within(confirm).getByRole("button", { name: "Approve 1, skip 1" }),
      );
      await waitFor(() => expect(shell.writes()).toHaveLength(1));
      await waitFor(() => expect(shell.callsTo("list")).toHaveLength(2));

      const stillOpen = screen.getByRole("dialog", {
        name: "Approve selected changes?",
      });
      const primary = within(stillOpen).getByRole("button", {
        name: "Approve 1, skip 1",
      });
      expect(primary.hasAttribute("disabled")).toBe(true);
    } finally {
      releaseList();
    }

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(queryNeedsApprovalRowButton(strip, "triage", false)).toBeNull(),
    );
    expect(needsApprovalRowButton(strip, "review-rules", false)).toBeTruthy();
    expect(within(selectionBar()).getByText("1 selected")).toBeTruthy();
  });

  it("leaves ticked what failed, so that the next press tries that alone", async () => {
    const shell = shellWithSettlement([
      ordinaryChangeSkill("deploy", "deploy-w1", "Ship.", minutesAgo(30)),
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
    ]);
    const settle = shell.onWrite;
    shell.onWrite = (operation) =>
      operation.skillId === "triage"
        ? { status: 500, body: { code: "internal_error" } }
        : settle(operation);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();
    await tickSkill(user, strip, "deploy");
    await tickSkill(user, strip, "triage");
    const approve = () =>
      user.click(
        within(selectionBar()).getByRole("button", { name: "Approve" }),
      );

    await approve();

    await findNotice("Approved 1 of 2. The rest changed or couldn't be saved.");
    await waitFor(() =>
      expect(within(selectionBar()).getByText("1 selected")).toBeTruthy(),
    );
    shell.onWrite = settle;
    await approve();
    await waitFor(() =>
      expect(shell.writes().map(({ skillId }) => skillId)).toEqual([
        "deploy",
        "triage",
        "triage",
      ]),
    );
  });

  /** The answer to a decision that comes too late: somebody replaced the change that waited. */
  function replacedMeanwhile(
    shell: SkillStoreShell,
    skillId: string,
  ): ShellAnswer {
    shell.skills = shell.skills.map((skill) =>
      skill.skillId === skillId
        ? {
            ...skill,
            waiting: skill.waiting.map((change) => ({
              ...change,
              version: `${change.version}-newer`,
            })),
          }
        : skill,
    );
    return { status: 409, body: { outcome: "stale" } };
  }

  it("reports a partial bulk accept when one change is stale, and clears selection", async () => {
    const shell = shellWithSettlement([
      newSkillProposal("deploy", "deploy-w1", "Ship releases.", minutesAgo(90)),
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
    ]);
    const settle = shell.onWrite;
    shell.onWrite = (operation) =>
      operation.skillId === "triage"
        ? replacedMeanwhile(shell, "triage")
        : settle(operation);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await user.click(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );
    await user.click(
      within(selectionBar()).getByRole("button", { name: "Approve" }),
    );

    expect(
      await findNotice(
        "Approved 1 of 2. The rest changed or couldn't be saved.",
      ),
    ).toBeTruthy();
    await waitFor(() =>
      expect(queryNeedsApprovalRowButton(strip, "deploy", false)).toBeNull(),
    );
    expect(needsApprovalRowButton(strip, "triage", false)).toBeTruthy();
    await waitFor(() => expect(querySelectionBar()).toBeNull());
  });

  it("counts changes, not skills, when it declined only some of them", async () => {
    const shell = shellWithSettlement([
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(90)),
      competingImportedSkill({ reviewer: true }),
    ]);
    const settle = shell.onWrite;
    shell.onWrite = (operation) =>
      operation.skillId === "triage"
        ? { status: 409, body: { outcome: "stale" } }
        : settle(operation);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await tickSkill(user, strip, "triage");
    await tickSkill(user, strip, "review-rules");
    await user.click(
      within(selectionBar()).getByRole("button", { name: "Decline" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "Decline selected changes?",
    });
    await user.click(
      within(confirm).getByRole("button", { name: "Decline all 3" }),
    );

    expect(
      await findNotice(
        "Declined 2 of 3. The rest changed or couldn't be saved.",
      ),
    ).toBeTruthy();
  });

  it("reports changed while looking when every selected change is stale, and clears selection", async () => {
    const shell = shellWithSettlement([
      newSkillProposal("deploy", "deploy-w1", "Ship releases.", minutesAgo(90)),
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
    ]);
    shell.onWrite = ({ skillId }) => replacedMeanwhile(shell, String(skillId));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await user.click(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );
    await user.click(
      within(selectionBar()).getByRole("button", { name: "Approve" }),
    );

    expect(
      await findNotice("This changed while you were looking."),
    ).toBeTruthy();
    await waitFor(() => expect(querySelectionBar()).toBeNull());
  });

  it("shows an error notice and keeps selection and confirmation dialog intact when every write fails", async () => {
    const shell = shellWithSettlement([
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
      customizedRepositoryUpdate({
        at: minutesAgo(30),
        owner: { kind: "team", name: "Acme" },
      }),
    ]);
    shell.onWrite = () => ({ status: 500, body: { code: "internal_error" } });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await user.click(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );
    await user.click(
      within(selectionBar()).getByRole("button", { name: "Approve" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "Approve 2 selected changes?",
    });

    await user.click(
      within(confirm).getByRole("button", { name: "Replace & approve all 2" }),
    );

    expect(
      await findNotice("Couldn't approve the selected changes."),
    ).toBeTruthy();
    const stillOpen = screen.getByRole("dialog", {
      name: "Approve 2 selected changes?",
    });
    expect(
      within(stillOpen)
        .getByRole("button", { name: "Replace & approve all 2" })
        .hasAttribute("disabled"),
    ).toBe(false);
    await user.click(within(stillOpen).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(selectionBar()).getByText("2 selected")).toBeTruthy();
  });

  it.each(["succeed", "fail"] as const)(
    "stops remaining bulk writes and emits no leaked toast when sign-in ends while those on their way %s",
    async (outcome) => {
      const shell = shellWithSettlement([
        newSkillProposal(
          "deploy",
          "deploy-w1",
          "Ship releases.",
          minutesAgo(90),
        ),
        ordinaryChangeSkill(
          "triage",
          "triage-w1",
          "Sort bugs.",
          minutesAgo(60),
        ),
        // Six are sent side by side, so two more are still to be sent.
        ...["audit", "backup", "changelog", "docs", "errors", "flags"].map(
          (skillId) =>
            ordinaryChangeSkill(
              skillId,
              `${skillId}-w1`,
              "Steps.",
              minutesAgo(30),
            ),
        ),
      ]);
      if (outcome === "fail") {
        shell.onWrite = () => ({
          status: 500,
          body: { code: "internal_error" },
        });
      }
      const { harness } = mountSkillsPage(shell, "team", "admin");
      const originalSignIn: ChosenSignIn = {
        identityGeneration: 1,
        accountGeneration: 1,
        sessionFamily: "first-session",
        userId: SIGNED_IN_USER,
      };
      const signedOutSignIn: ChosenSignIn = {
        identityGeneration: 2,
        accountGeneration: 2,
        sessionFamily: null,
        userId: null,
      };
      let activeSignIn: ChosenSignIn = originalSignIn;
      vi.spyOn(harness.auth, "chosenSignIn").mockImplementation(
        () => activeSignIn,
      );
      vi.spyOn(harness.auth, "signInCurrent").mockImplementation(
        (chosen) =>
          chosen.identityGeneration === activeSignIn.identityGeneration &&
          chosen.accountGeneration === activeSignIn.accountGeneration &&
          chosen.sessionFamily === activeSignIn.sessionFamily &&
          chosen.userId === activeSignIn.userId,
      );
      const user = userEvent.setup();
      const strip = await openNeedsApproval();

      await user.click(
        within(strip).getByRole("checkbox", {
          name: "Select all waiting changes",
        }),
      );
      const releaseWrite = shell.hold("write");
      try {
        await user.click(
          within(selectionBar()).getByRole("button", { name: "Approve" }),
        );
        await waitFor(() => expect(shell.callsTo("write")).toHaveLength(6));

        activeSignIn = signedOutSignIn;
        act(() =>
          useAuthStore.setState({
            status: "signed-out",
            profile: null,
            contextMetadata: null,
            shareableTeams: [],
            subscriptionStatus: null,
          }),
        );
      } finally {
        releaseWrite();
      }

      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      expect(shell.callsTo("write")).toHaveLength(6);
      expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(0);
    },
  );

  it("shows the active change's reason in a competing diff tab and keeps Accept and Decline disabled across tab switches until redrawn", async () => {
    const shell = shellWithSettlement([
      competingImportedSkill({ reviewer: true }),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await user.click(needsApprovalRowButton(strip, "review-rules", false));
    const dialog = await screen.findByRole("dialog", {
      name: "review-rules",
    });
    expect(within(dialog).getByText("Added release checks.")).toBeTruthy();
    await within(dialog).findByTestId("diff-patch");
    await waitFor(() => {
      expect(
        within(dialog)
          .getByRole("button", { name: "Approve Release bot's" })
          .hasAttribute("disabled"),
      ).toBe(false);
      expect(
        within(dialog)
          .getByRole("button", { name: "Decline both" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });

    const releaseDraw = holdDrawing();
    try {
      await user.click(
        within(dialog).getByRole("tab", { name: /acme\/skills/ }),
      );
      expect(
        within(dialog)
          .getByRole("button", { name: "Approve acme/skills's" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        within(dialog)
          .getByRole("button", { name: "Decline both" })
          .hasAttribute("disabled"),
      ).toBe(true);

      await user.click(
        within(dialog).getByRole("tab", { name: /Release bot/ }),
      );
      expect(within(dialog).getByText("Added release checks.")).toBeTruthy();
      expect(
        within(dialog)
          .getByRole("button", { name: "Approve Release bot's" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        within(dialog)
          .getByRole("button", { name: "Decline both" })
          .hasAttribute("disabled"),
      ).toBe(true);

      act(() => releaseDraw());
      await waitFor(() => {
        expect(
          within(dialog)
            .getByRole("button", { name: "Approve Release bot's" })
            .hasAttribute("disabled"),
        ).toBe(false);
        expect(
          within(dialog)
            .getByRole("button", { name: "Decline both" })
            .hasAttribute("disabled"),
        ).toBe(false);
      });
    } finally {
      releaseDraw();
    }
  });

  it("disables Needs approval controls while a single-skill write is in flight and re-enables them once it finishes", async () => {
    const shell = shellWithSettlement([
      ordinaryChangeSkill("alpha", "alpha-w1", "Alpha rules.", minutesAgo(90)),
      ordinaryChangeSkill("beta", "beta-w1", "Beta rules.", minutesAgo(60)),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await user.click(needsApprovalRowButton(strip, "alpha", false));
    const dialog = await screen.findByRole("dialog", { name: "alpha" });
    await within(dialog).findByTestId("diff-patch");
    const accept = within(dialog).getByRole("button", { name: "Approve" });
    await waitFor(() => expect(accept.hasAttribute("disabled")).toBe(false));

    const releaseWrite = shell.hold("write");
    try {
      await user.click(accept);
      await waitFor(() => expect(shell.callsTo("write")).toHaveLength(1));

      await user.click(within(dialog).getByRole("button", { name: "Close" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      expect(
        within(strip)
          .getByRole("checkbox", { name: "Select all waiting changes" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
      expect(
        within(strip)
          .getByRole("checkbox", { name: "Select alpha" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        within(strip)
          .getByRole("checkbox", { name: "Select beta" })
          .hasAttribute("disabled"),
      ).toBe(true);
    } finally {
      releaseWrite();
    }

    await waitFor(() =>
      expect(queryNeedsApprovalRowButton(strip, "alpha", false)).toBeNull(),
    );
    const selectBeta = within(strip).getByRole("checkbox", {
      name: "Select beta",
    });
    await waitFor(() =>
      expect(selectBeta.hasAttribute("disabled")).toBe(false),
    );
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select all waiting changes" })
        .getAttribute("aria-disabled"),
    ).toBeNull();

    await user.click(selectBeta);
    await user.click(
      within(selectionBar()).getByRole("button", { name: "Approve" }),
    );
    await waitFor(() => expect(shell.writes()).toHaveLength(2));
    await waitFor(() =>
      expect(
        screen.queryByRole("table", { name: "Needs approval" }),
      ).toBeNull(),
    );
  });

  it("emits an error notice rather than Approved 0 of N when every bulk write answers with a non-live outcome", async () => {
    const shell = shellWithSettlement([
      newSkillProposal("deploy", "deploy-w1", "Ship releases.", minutesAgo(90)),
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
    ]);
    shell.onWrite = (operation) =>
      answered({ outcome: "waiting", skillId: String(operation.skillId) });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await user.click(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );
    await user.click(
      within(selectionBar()).getByRole("button", { name: "Approve" }),
    );

    expect(
      await findNotice("Couldn't approve the selected changes."),
    ).toBeTruthy();
    expect(
      noticeIsShown("Approved 0 of 2. The rest changed or couldn't be saved."),
    ).toBe(false);
    expect(within(selectionBar()).getByText("2 selected")).toBeTruthy();
  });

  it("auto-closes the bulk confirmation dialog when a selected customized update is replaced by a newer version", async () => {
    const triage = ordinaryChangeSkill(
      "triage",
      "triage-w1",
      "Sort bugs.",
      minutesAgo(60),
    );
    const customized = customizedRepositoryUpdate({
      at: minutesAgo(30),
      owner: { kind: "team", name: "Acme" },
    });
    const shell = shellWithSettlement([triage, customized]);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await tickSkill(user, strip, "triage");
    await tickSkill(user, strip, "imported-notes");
    await user.click(
      within(selectionBar()).getByRole("button", { name: "Approve" }),
    );
    await screen.findByRole("dialog", { name: "Approve 2 selected changes?" });

    shell.skills = [
      triage,
      {
        ...customized,
        waiting: [
          waitingChange({
            version: "changed-source-v3",
            name: "imported-notes",
            by: bySource("acme/skills"),
            reason: "",
            at: minutesAgo(5),
          }),
        ],
      },
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(shell.writes()).toEqual([]);
    expect(within(selectionBar()).getByText("1 selected")).toBeTruthy();
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select triage" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select imported-notes" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("auto-closes the bulk confirmation dialog and deselects the changed row when a selected customized skill's shared base advances", async () => {
    const triage = ordinaryChangeSkill(
      "triage",
      "triage-w1",
      "Sort bugs.",
      minutesAgo(60),
    );
    const customized = customizedRepositoryUpdate({
      at: minutesAgo(30),
      owner: { kind: "team", name: "Acme" },
    });
    const shell = shellWithSettlement([triage, customized]);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await tickSkill(user, strip, "triage");
    await tickSkill(user, strip, "imported-notes");
    await user.click(
      within(selectionBar()).getByRole("button", { name: "Approve" }),
    );
    await screen.findByRole("dialog", { name: "Approve 2 selected changes?" });

    shell.skills = [
      triage,
      {
        ...customized,
        shared: "copy-changed-v2",
        inUse:
          customized.inUse === null
            ? null
            : { ...customized.inUse, version: "copy-changed-v2" },
      },
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(shell.writes()).toEqual([]);
    expect(within(selectionBar()).getByText("1 selected")).toBeTruthy();
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select triage" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select imported-notes" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("deselects a row whose waiting change is replaced before direct bulk Accept and settles only the unchanged row", async () => {
    const alpha = ordinaryChangeSkill(
      "alpha",
      "alpha-w1",
      "Alpha workflow.",
      minutesAgo(60),
    );
    const beta = ordinaryChangeSkill(
      "beta",
      "beta-w1",
      "Beta workflow.",
      minutesAgo(30),
    );
    const shell = shellWithSettlement([alpha, beta]);
    shell.addVersion("alpha-w2", {}, { name: "alpha", gone: true });
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await user.click(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );
    expect(within(selectionBar()).getByText("2 selected")).toBeTruthy();

    shell.skills = [
      {
        ...alpha,
        waiting: [
          waitingChange({
            version: "alpha-w2",
            name: "alpha",
            gone: true,
            reason: "No longer needed.",
            at: minutesAgo(5),
          }),
        ],
      },
      beta,
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    await waitFor(() =>
      expect(within(selectionBar()).getByText("1 selected")).toBeTruthy(),
    );
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select alpha" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select beta" })
        .getAttribute("aria-checked"),
    ).toBe("true");

    await user.click(
      within(selectionBar()).getByRole("button", { name: "Approve" }),
    );

    await waitFor(() => expect(shell.writes()).toHaveLength(1));
    expect(shell.writes()).toEqual([
      {
        kind: "reconcile",
        skillId: "beta",
        base: "beta-v1",
        replaced: ["beta-w1"],
        result: { version: "beta-w1" },
        reason: "Accepted",
        mode: null,
      },
    ]);
    await waitFor(() =>
      expect(queryNeedsApprovalRowButton(strip, "beta", false)).toBeNull(),
    );
    expect(needsApprovalRowButton(strip, "alpha", false)).toBeTruthy();
  });

  it("keeps competing Approve and Decline off, on the comparison before, until the one against a newer shared version is drawn", async () => {
    const competing = competingImportedSkill({ reviewer: true });
    const shell = shellWithSettlement([competing]);
    shell.addVersion(
      "copy-review-ours-v2",
      { "SKILL.md": "Updated team text for copy-review.\n" },
      { name: "review-rules" },
    );
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await user.click(needsApprovalRowButton(strip, "review-rules", false));
    const dialog = await screen.findByRole("dialog", {
      name: "review-rules",
    });
    await within(dialog).findByTestId("diff-patch");
    await waitFor(() => {
      expect(
        within(dialog)
          .getByRole("button", { name: "Approve Release bot's" })
          .hasAttribute("disabled"),
      ).toBe(false);
      expect(
        within(dialog)
          .getByRole("button", { name: "Decline both" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });

    const releaseDraw = holdDrawing();
    try {
      shell.skills = [
        {
          ...competing,
          shared: "copy-review-ours-v2",
          inUse:
            competing.inUse === null
              ? null
              : { ...competing.inUse, version: "copy-review-ours-v2" },
        },
      ];
      await act(async () => {
        await harness.queryClient.invalidateQueries({
          queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        });
      });

      // The new comparison is on its way, out of sight.
      await waitFor(() =>
        expect(within(dialog).getAllByTestId("diff-patch")).toHaveLength(2),
      );
      // The one before stays on screen, and nothing on it can be decided.
      expect(
        shownOne(within(dialog).getAllByTestId("diff-patch")).textContent,
      ).not.toContain("Updated team text for copy-review.");
      for (const name of ["Approve Release bot's", "Decline both"]) {
        const button = within(dialog).getByRole("button", { name });
        expect(button.getAttribute("aria-disabled")).toBe("true");
        await user.click(button);
      }
      expect(shell.writes()).toEqual([]);

      act(() => releaseDraw());
      await waitFor(() =>
        expect(within(dialog).getByTestId("diff-patch").textContent).toContain(
          "Updated team text for copy-review.",
        ),
      );
      await waitFor(() => {
        expect(
          within(dialog)
            .getByRole("button", { name: "Approve Release bot's" })
            .hasAttribute("disabled"),
        ).toBe(false);
        expect(
          within(dialog)
            .getByRole("button", { name: "Decline both" })
            .hasAttribute("disabled"),
        ).toBe(false);
      });
    } finally {
      releaseDraw();
    }
  });

  it("names a worker's bot, and its task where no bot is known, on competing review tabs, over the comparison and on Accept", async () => {
    const competing = listedSkill({
      skillId: "notes",
      mode: "supervised",
      shared: "notes-v1",
      waiting: [
        waitingChange({
          version: "notes-bot-w1",
          name: "notes",
          by: byWorkerOf(byBotChat("chat-release", "Release bot", null), {}),
          at: minutesAgo(20),
        }),
        waitingChange({
          version: "notes-task-w2",
          name: "notes",
          by: byAgent({
            botChatId: null,
            botName: null,
            taskName: "Release 2.1",
          }),
          at: minutesAgo(35),
        }),
      ],
    });
    const shell = shellWithSettlement([competing]);
    for (const [version, text] of [
      ["notes-v1", "Current\n"],
      ["notes-bot-w1", "The bot's edit\n"],
      ["notes-task-w2", "The task's edit\n"],
    ])
      shell.addVersion(version, { "SKILL.md": text }, { name: "notes" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const strip = await openNeedsApproval();
    await user.click(needsApprovalRowButton(strip, "notes", false));
    const dialog = await screen.findByRole("dialog", { name: "notes" });

    const tabOf = (who: string) =>
      within(dialog).getByRole("tab", {
        name: new RegExp(`^${who.replaceAll(".", "\\.")}`),
      });
    expect(botPictureIn(tabOf("Release bot"), "chat-release")).not.toBeNull();
    expect(tabOf("Release 2.1").querySelector(".lucide-layers")).not.toBeNull();
    for (const who of ["Release bot", "Release 2.1"]) {
      await user.click(tabOf(who));
      const shown = within(dialog).getByRole("tabpanel");
      // Over the proposed side of the comparison, beside "Yours".
      expect(await within(shown).findByText(who)).toBeTruthy();
      expect(
        within(dialog).getByRole("button", { name: `Approve ${who}'s` }),
      ).toBeTruthy();
    }
  });

  it("pins reviewed competing versions so Decline both omits an unseen replacement proposal, while tabbing to it includes it on Accept", async () => {
    async function mountAndReplaceInactiveTab(): Promise<{
      readonly shell: SkillStoreShell;
      readonly user: UserEvent;
      readonly dialog: HTMLElement;
    }> {
      const competing = competingImportedSkill({ reviewer: true });
      const shell = shellWithSettlement([competing]);
      shell.addVersion(
        "review-source-w3",
        { "SKILL.md": "Proposed review-source-w3 for copy-review.\n" },
        { name: "review-rules" },
      );
      const { harness } = mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const strip = await openNeedsApproval();

      await user.click(needsApprovalRowButton(strip, "review-rules", false));
      const dialog = await screen.findByRole("dialog", {
        name: "review-rules",
      });
      await waitFor(() => {
        expect(
          within(dialog)
            .getByRole("button", { name: "Decline both" })
            .hasAttribute("disabled"),
        ).toBe(false);
      });

      shell.skills = [
        {
          ...competing,
          waiting: [
            competing.waiting[0],
            waitingChange({
              version: "review-source-w3",
              name: "review-rules",
              by: bySource("acme/skills"),
              reason: "",
              at: minutesAgo(30),
            }),
          ],
        },
      ];
      await act(async () => {
        await harness.queryClient.invalidateQueries({
          queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        });
      });
      await waitFor(() => {
        expect(
          within(dialog).getByRole("tab", { name: /acme\/skills.*30m/ }),
        ).toBeTruthy();
      });

      return { shell, user, dialog };
    }

    const first = await mountAndReplaceInactiveTab();
    await first.user.click(
      within(first.dialog).getByRole("button", { name: "Decline both" }),
    );
    await waitFor(() => {
      expect(first.shell.writes()).toEqual([
        expect.objectContaining({
          kind: "reconcile",
          skillId: "copy-review",
          replaced: ["review-agent-w1", "review-source-w2"],
          reason: "Declined",
        }),
      ]);
    });
    unmountSkillsPage();

    const second = await mountAndReplaceInactiveTab();
    await second.user.click(
      within(second.dialog).getByRole("tab", { name: /acme\/skills/ }),
    );
    await waitFor(() => {
      expect(
        within(second.dialog)
          .getByRole("button", { name: "Approve acme/skills's" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    await second.user.click(
      within(second.dialog).getByRole("button", {
        name: "Approve acme/skills's",
      }),
    );
    await waitFor(() => {
      expect(second.shell.writes()).toEqual([
        expect.objectContaining({
          kind: "reconcile",
          skillId: "copy-review",
          replaced: ["review-agent-w1", "review-source-w3"],
          result: { version: "review-source-w3" },
          reason: "Accepted",
        }),
      ]);
    });
  });
});
