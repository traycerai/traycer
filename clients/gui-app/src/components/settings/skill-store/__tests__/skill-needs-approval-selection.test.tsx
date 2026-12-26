import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requireViewingHostClient } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  NO_MARK,
  OWN_LOOK,
  markCounts,
  mascotMarkup,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import type { ChosenSignIn } from "@/lib/auth/auth-service";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { holdDrawing } from "./diff-drawing-gate";
import {
  bySource,
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  answered,
  byAgent,
  byBotChat,
  byWorkerOf,
  findNotice,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  needsApprovalRowButton,
  noticeIsShown,
  queryNeedsApprovalRowButton,
  spriteIn,
  unmountSkillsPage,
  waitingChange,
  openNeedsApproval,
} from "./skill-store-test-support";
import {
  SELECTED_COUNT,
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
    expect(within(strip).getByText("2 selected")).toBeTruthy();

    shell.skills = [{ ...alpha, waiting: [] }, beta];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });
    await waitFor(() =>
      expect(queryNeedsApprovalRowButton(strip, "alpha", false)).toBeNull(),
    );
    expect(within(strip).getByText("1 selected")).toBeTruthy();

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
    expect(within(strip).getByText("1 selected")).toBeTruthy();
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
    await user.click(within(strip).getByRole("button", { name: "Accept" }));
    await screen.findByRole("dialog", { name: "Accept selected changes?" });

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

  it("keeps the Accept 1, skip 1 button steady during the post-write reread, then closes and clears selection", async () => {
    const shell = shellWithSettlement([
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
      competingImportedSkill({ reviewer: true }),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await tickSkill(user, strip, "triage");
    await tickSkill(user, strip, "review-rules");
    await user.click(within(strip).getByRole("button", { name: "Accept" }));
    const confirm = await screen.findByRole("dialog", {
      name: "Accept selected changes?",
    });

    const releaseList = shell.hold("list");
    try {
      await user.click(
        within(confirm).getByRole("button", { name: "Accept 1, skip 1" }),
      );
      await waitFor(() => expect(shell.writes()).toHaveLength(1));
      await waitFor(() => expect(shell.callsTo("list")).toHaveLength(2));

      const stillOpen = screen.getByRole("dialog", {
        name: "Accept selected changes?",
      });
      const primary = within(stillOpen).getByRole("button", {
        name: "Accept 1, skip 1",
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
    expect(within(strip).queryByText(SELECTED_COUNT)).toBeNull();
  });

  it("reports a partial bulk accept when one change is stale, and clears selection", async () => {
    const shell = shellWithSettlement([
      newSkillProposal("deploy", "deploy-w1", "Ship releases.", minutesAgo(90)),
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
    ]);
    shell.onWrite = (operation) => {
      const skillId = String(operation.skillId);
      if (skillId === "deploy") {
        shell.skills = shell.skills.map((skill) =>
          skill.skillId === "deploy" ? { ...skill, waiting: [] } : skill,
        );
        return answered({
          outcome: "live",
          skillId: "deploy",
          version: "settled-deploy",
        });
      }
      return { status: 409, body: { outcome: "stale" } };
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await user.click(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );
    await user.click(within(strip).getByRole("button", { name: "Accept" }));

    expect(
      await findNotice(
        "Accepted 1 of 2. The rest changed or couldn't be saved.",
      ),
    ).toBeTruthy();
    await waitFor(() =>
      expect(queryNeedsApprovalRowButton(strip, "deploy", false)).toBeNull(),
    );
    expect(needsApprovalRowButton(strip, "triage", false)).toBeTruthy();
    expect(within(strip).queryByText(SELECTED_COUNT)).toBeNull();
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
    await user.click(within(strip).getByRole("button", { name: "Decline" }));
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
    shell.onWrite = () => ({ status: 409, body: { outcome: "stale" } });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await user.click(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );
    await user.click(within(strip).getByRole("button", { name: "Accept" }));

    expect(
      await findNotice("This changed while you were looking."),
    ).toBeTruthy();
    await waitFor(() =>
      expect(within(strip).queryByText(SELECTED_COUNT)).toBeNull(),
    );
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
    await user.click(within(strip).getByRole("button", { name: "Accept" }));
    const confirm = await screen.findByRole("dialog", {
      name: "Accept 2 selected changes?",
    });

    await user.click(
      within(confirm).getByRole("button", { name: "Replace & accept all 2" }),
    );

    expect(
      await findNotice("Couldn't accept the selected changes."),
    ).toBeTruthy();
    const stillOpen = screen.getByRole("dialog", {
      name: "Accept 2 selected changes?",
    });
    expect(
      within(stillOpen)
        .getByRole("button", { name: "Replace & accept all 2" })
        .hasAttribute("disabled"),
    ).toBe(false);
    await user.click(within(stillOpen).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(strip).getByText("2 selected")).toBeTruthy();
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
        await user.click(within(strip).getByRole("button", { name: "Accept" }));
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
          .getByRole("button", { name: "Accept Release bot's" })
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
          .getByRole("button", { name: "Accept acme/skills's" })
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
          .getByRole("button", { name: "Accept Release bot's" })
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
            .getByRole("button", { name: "Accept Release bot's" })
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
    const accept = within(dialog).getByRole("button", { name: "Accept" });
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
          .hasAttribute("disabled"),
      ).toBe(true);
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
      expect(
        within(strip)
          .getByRole("button", { name: "Review with an agent" })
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
        .hasAttribute("disabled"),
    ).toBe(false);
    expect(
      within(strip)
        .getByRole("button", { name: "Review with an agent" })
        .hasAttribute("disabled"),
    ).toBe(false);

    await user.click(selectBeta);
    await user.click(within(strip).getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(shell.writes()).toHaveLength(2));
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Needs approval" }),
      ).toBeNull(),
    );
  });

  it("emits an error notice rather than Accepted 0 of N when every bulk write answers with a non-live outcome", async () => {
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
    await user.click(within(strip).getByRole("button", { name: "Accept" }));

    expect(
      await findNotice("Couldn't accept the selected changes."),
    ).toBeTruthy();
    expect(
      noticeIsShown("Accepted 0 of 2. The rest changed or couldn't be saved."),
    ).toBe(false);
    expect(within(strip).getByText("2 selected")).toBeTruthy();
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
    await user.click(within(strip).getByRole("button", { name: "Accept" }));
    await screen.findByRole("dialog", { name: "Accept 2 selected changes?" });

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
    expect(within(strip).getByText("1 selected")).toBeTruthy();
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
    await user.click(within(strip).getByRole("button", { name: "Accept" }));
    await screen.findByRole("dialog", { name: "Accept 2 selected changes?" });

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
    expect(within(strip).getByText("1 selected")).toBeTruthy();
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
    expect(within(strip).getByText("2 selected")).toBeTruthy();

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
      expect(within(strip).getByText("1 selected")).toBeTruthy(),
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

    await user.click(within(strip).getByRole("button", { name: "Accept" }));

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

  it("keeps competing Accept and Decline disabled until the comparison redraws against a newer shared version", async () => {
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
          .getByRole("button", { name: "Accept Release bot's" })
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

      await waitFor(() =>
        expect(within(dialog).getByTestId("diff-patch").textContent).toContain(
          "Updated team text for copy-review.",
        ),
      );
      expect(
        within(dialog)
          .getByRole("button", { name: "Accept Release bot's" })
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
            .getByRole("button", { name: "Accept Release bot's" })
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

  it("draws a known bot's mascot sprite on competing review tabs and falls back to the bot icon for A bot", async () => {
    const knownBot = byBotChat("chat-release", "Release bot", OWN_LOOK);
    const closedBot = byBotChat("chat-closed", null, null);
    const competing = listedSkill({
      skillId: "notes",
      mode: "supervised",
      shared: "notes-v1",
      inUse: {
        version: "notes-v1",
        name: "notes",
        description: "Team notes.",
        places: [WHOLE_ENVIRONMENT],
        changedAt: minutesAgo(120),
      },
      waiting: [
        waitingChange({
          version: "notes-known-w1",
          name: "notes",
          by: knownBot,
          at: minutesAgo(20),
        }),
        waitingChange({
          version: "notes-closed-w2",
          name: "notes",
          by: closedBot,
          at: minutesAgo(35),
        }),
      ],
    });
    const shell = shellWithSettlement([competing]);
    shell.addVersion(
      "notes-v1",
      { "SKILL.md": "Current\n" },
      { name: "notes" },
    );
    shell.addVersion(
      "notes-known-w1",
      { "SKILL.md": "Known bot edit\n" },
      { name: "notes" },
    );
    shell.addVersion(
      "notes-closed-w2",
      { "SKILL.md": "Closed bot edit\n" },
      { name: "notes" },
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const strip = await openNeedsApproval();
    await user.click(needsApprovalRowButton(strip, "notes", false));
    const dialog = await screen.findByRole("dialog", { name: "notes" });

    const knownTab = within(dialog).getByRole("tab", { name: /Release bot/ });
    expect(spriteIn(knownTab, "chat-release")).toBe(
      mascotMarkup("chat-release", OWN_LOOK, 12),
    );
    expect(knownTab.querySelector(".lucide-bot")).toBeNull();

    const closedTab = within(dialog).getByRole("tab", { name: /A bot/ });
    expect(closedTab.querySelector(".lucide-bot")).not.toBeNull();
    expect(markCounts(closedTab)).toEqual(NO_MARK);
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
          by: byWorkerOf(
            byBotChat("chat-release", "Release bot", OWN_LOOK),
            {},
          ),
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

    for (const [who, sign] of [
      ["Release bot", '[data-testid="bot-mascot-chat-release"]'],
      ["Release 2.1", ".lucide-layers"],
    ]) {
      const tab = within(dialog).getByRole("tab", {
        name: new RegExp(`^${who.replaceAll(".", "\\.")}`),
      });
      expect(tab.querySelector(sign)).not.toBeNull();
      await user.click(tab);
      const shown = within(dialog).getByRole("tabpanel");
      // Over the proposed side of the comparison, beside "Yours".
      expect(await within(shown).findByText(who)).toBeTruthy();
      expect(
        within(dialog).getByRole("button", { name: `Accept ${who}'s` }),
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
          .getByRole("button", { name: "Accept acme/skills's" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    await second.user.click(
      within(second.dialog).getByRole("button", {
        name: "Accept acme/skills's",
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
