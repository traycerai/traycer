import {
  FILED_BY_TRAYCER,
  RELEASE,
  SHIPPED,
  changedSkill,
  confirmFollowAgain,
  confirmRemoval,
  shellWith,
  deletedBuiltIn,
  setAdoptedCopy,
  hostQueryKey,
  mountBuiltInPage,
  mountBuiltInPageWithOptions,
  openShippedSkill,
} from "./skill-store-built-in-test-support";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import type { ChosenSignIn } from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  ENVIRONMENT_ID,
  answered,
  chooseSkillMode,
  closeModeSelect,
  findListRow,
  findNotice,
  historyVersion,
  listedSkill,
  minutesAgo,
  modeLabelOf,
  modeSelectOf,
  needsApprovalRowButton,
  openModeSelect,
  signInAsPerson,
  SIGNED_IN_USER,
  expectRemoveOffForWaiting,
  openMoreMenu,
  waitingChange,
  type ListedSkill,
  type Place,
} from "./skill-store-test-support";

describe("built-ins on the Skills tab", () => {
  it("reports a refused preflight when removing a stored following copy", async () => {
    const following = listedSkill({
      skillId: "copy-new",
      builtIn: { name: "traycer-new", settled: "marker-v1" },
      shared: "marker-v1",
      mode: "auto_update",
      inUse: null,
      waiting: [],
    });
    const shell = shellWith(following);
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    expect(await screen.findByText("Nothing removed.")).toBeTruthy();
    await user.click(await screen.findByRole("tab", { name: /^Skills/ }));
    const detail = await openShippedSkill(user, "traycer-new");
    await user.click(within(detail).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const confirmation = await screen.findByRole("dialog", {
      name: "Remove traycer-new?",
    });

    shell.failing.set("list", {
      kind: "answered",
      status: 403,
      text: JSON.stringify({ code: "environment_action_forbidden" }),
    });
    await user.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );

    expect(
      await screen.findByText("Couldn't remove traycer-new."),
    ).toBeTruthy();
    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(
      screen.queryByText("This changed while you were looking."),
    ).toBeNull();
    expect(
      screen.queryByRole("dialog", { name: "Remove traycer-new?" }),
    ).toBeNull();
    expect(shell.writes()).toEqual([]);
  });

  it("shows the four built-in setting choices with descriptions in the dropdown", async () => {
    const shell = shellWith();
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-new");
    await waitFor(() =>
      expect(modeSelectOf(dialog).hasAttribute("disabled")).toBe(false),
    );
    expect(modeLabelOf(dialog)).toBe("Follows Traycer");

    const listbox = openModeSelect(dialog);
    expect(
      within(listbox).getByTestId("skill-mode-option-auto_update").textContent,
    ).toContain(
      "Always Traycer's version. An agent's change waits for an admin.",
    );
    expect(
      within(listbox).getByTestId("skill-mode-option-self_evolving")
        .textContent,
    ).toContain(
      "Agents change it at once. Updates from Traycer apply until it is changed here.",
    );
    expect(
      within(listbox).getByTestId("skill-mode-option-supervised").textContent,
    ).toContain(
      "Nothing changes until an admin accepts it, an update from Traycer included.",
    );
    expect(
      within(listbox).getByTestId("skill-mode-option-frozen").textContent,
    ).toContain("Agents can't change it, and no update from Traycer arrives.");
    closeModeSelect();
  });

  it("keeps a renamed shipped skill under its following copy's name and sets its mode by id", async () => {
    const shell = shellWith(
      listedSkill({
        skillId: "copy-review",
        builtIn: {
          id: "traycer-review",
          name: "traycer-review",
          settled: "old",
        },
        shared: "old",
        inUse: null,
        mode: "auto_update",
      }),
    );
    shell.onWrite = (operation) =>
      operation.kind === "adopt"
        ? answered({
            outcome: "adopted",
            skillId: "copy-review",
            version: "old",
          })
        : answered({
            outcome: "mode_set",
            skillId: "copy-review",
            mode: "self_evolving",
            held: [],
            released: [],
          });
    const harness = mountBuiltInPageWithOptions(shell, true, "admin", {
      builtInId: "traycer-review",
      catalog: {
        failed: false,
        release: RELEASE,
        skills: [
          {
            id: "traycer-review",
            name: "traycer-code-review",
            description: "Review code",
          },
        ],
      },
    });
    const user = userEvent.setup();
    const panel = await screen.findByRole("tabpanel", { name: /^Skills/ });
    expect(
      await within(panel).findAllByRole("button", { name: /^traycer-review/ }),
    ).toHaveLength(1);
    expect(
      within(panel).queryByRole("button", { name: /^traycer-code-review/ }),
    ).toBeNull();
    const dialog = await openShippedSkill(user, "traycer-review");
    await waitFor(() =>
      expect(
        harness.messenger.calls.filter(
          (call) => call.method === "environment.builtInSkills.read",
        ),
      ).toHaveLength(1),
    );
    await waitFor(() =>
      expect(modeSelectOf(dialog).hasAttribute("disabled")).toBe(false),
    );
    expect(
      harness.messenger.calls.find(
        (call) => call.method === "environment.builtInSkills.read",
      ),
    ).toMatchObject({
      params: { name: "traycer-review", id: "traycer-review" },
    });
    chooseSkillMode(dialog, "self_evolving");
    await waitFor(() =>
      expect(shell.writes()).toContainEqual(
        expect.objectContaining({
          kind: "set_mode",
          skillId: "copy-review",
          mode: "self_evolving",
        }),
      ),
    );
  });

  it("hides a renamed shipped skill removed under its fixed id", async () => {
    const shell = shellWith();
    shell.deleted = [
      {
        ...deletedBuiltIn({ skillId: "copy-review", name: "traycer-review" }),
        builtInId: "traycer-review",
      },
    ];
    mountBuiltInPageWithOptions(shell, true, "admin", {
      catalog: {
        failed: false,
        release: RELEASE,
        skills: [
          {
            id: "traycer-review",
            name: "traycer-code-review",
            description: "Review code",
          },
        ],
      },
    });
    await waitFor(() => expect(shell.callsTo("deleted")).toHaveLength(1));
    const panel = await screen.findByRole("tabpanel", { name: /^Skills/ });
    expect(
      within(panel).queryByRole("button", { name: /^traycer-code-review/ }),
    ).toBeNull();
  });

  it("adopts the shipped files under the built-in's id before the first setting change", async () => {
    // A built-in's id is the name it first shipped under, so a renamed one
    // answers an id other than the name the tab asked for.
    const builtInId = "traycer-first-name";
    const shell = shellWith();
    shell.onWrite = (operation) => {
      if (operation.kind === "adopt") {
        setAdoptedCopy(shell, {
          name: "traycer-new",
          skillId: "copy-new",
          version: "copy-new-v1",
          waiting: [],
          mode: "auto_update",
        });
        return answered({
          outcome: "adopted",
          skillId: "copy-new",
          version: "copy-new-v1",
        });
      }
      shell.skills = shell.skills.map((skill) => ({
        ...skill,
        mode: "self_evolving",
      }));
      return answered({
        outcome: "mode_set",
        skillId: "copy-new",
        mode: "self_evolving",
        held: [],
        released: [],
      });
    };
    mountBuiltInPageWithOptions(shell, true, "admin", { builtInId });
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-new");
    await waitFor(() =>
      expect(modeSelectOf(dialog).hasAttribute("disabled")).toBe(false),
    );

    chooseSkillMode(dialog, "self_evolving");

    await waitFor(() => {
      expect(shell.writes().map((operation) => operation.kind)).toEqual([
        "adopt",
        "set_mode",
      ]);
    });
    expect(shell.writes()[0]).toMatchObject({
      builtInId,
      release: RELEASE,
      files: [{ path: "SKILL.md" }, { path: "guide.txt" }],
    });
    expect(shell.writes()[1]).toMatchObject({
      skillId: "copy-new",
      mode: "self_evolving",
      reason: "Set to Self-evolving",
    });
    await findNotice("Set to Self-evolving.");
    await waitFor(() => {
      expect(modeLabelOf(dialog)).toBe("Self-evolving");
    });
  });

  it("adopts the changed shipped release before changing an existing following copy to Self-evolving", async () => {
    const releaseBFiles = [
      {
        path: "SKILL.md",
        content: btoa(
          "---\nname: traycer-new\ndescription: Instructions for traycer-new.\n---\nRelease B instructions.\n",
        ),
      },
      {
        path: "guide.txt",
        content: btoa("Release B guide.\n"),
      },
    ];
    const shell = shellWith(
      listedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "release-a-v1" },
        shared: "release-a-v1",
        mode: "auto_update",
        inUse: null,
        waiting: [],
      }),
    );
    shell.addVersion(
      "release-a-v1",
      { "SKILL.md": "Release A instructions.\n" },
      { name: "traycer-new" },
    );
    shell.onWrite = (operation) => {
      if (operation.kind === "adopt") {
        shell.skills = [
          listedSkill({
            skillId: "copy-new",
            builtIn: { name: "traycer-new", settled: "release-b-v2" },
            shared: "release-b-v2",
            mode: "auto_update",
            inUse: null,
            waiting: [],
          }),
        ];
        shell.addVersion(
          "release-b-v2",
          { "SKILL.md": "Release B instructions.\n" },
          { name: "traycer-new" },
        );
        return answered({
          outcome: "adopted",
          skillId: "copy-new",
          version: "release-b-v2",
        });
      }
      shell.skills = shell.skills.map((skill) => ({
        ...skill,
        mode: "self_evolving",
      }));
      return answered({
        outcome: "mode_set",
        skillId: "copy-new",
        mode: "self_evolving",
        held: [],
        released: [],
      });
    };
    mountBuiltInPageWithOptions(shell, true, "admin", {
      release: "app-v2",
      readFiles: () => releaseBFiles,
    });
    const user = userEvent.setup();
    const detail = await openShippedSkill(user, "traycer-new");
    await within(detail).findByText("Release B instructions.");
    await waitFor(() =>
      expect(modeSelectOf(detail).hasAttribute("disabled")).toBe(false),
    );

    chooseSkillMode(detail, "self_evolving");

    await waitFor(() => {
      expect(shell.writes().map((operation) => operation.kind)).toEqual([
        "adopt",
        "set_mode",
      ]);
    });
    expect(shell.writes()[0]).toMatchObject({
      kind: "adopt",
      release: "app-v2",
      files: releaseBFiles,
    });
    expect(shell.writes()[1]).toMatchObject({
      kind: "set_mode",
      skillId: "copy-new",
      mode: "self_evolving",
      reason: "Set to Self-evolving",
    });
    await waitFor(() => {
      expect(modeLabelOf(detail)).toBe("Self-evolving");
    });
  });

  it("uses the following copy's existing skill ID when pinning it Supervised, and shows its pinned files instead of the host read", async () => {
    const shell = shellWith(
      listedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "marker-v1" },
        shared: "marker-v1",
        mode: "self_evolving",
        inUse: null,
      }),
    );
    shell.addVersion(
      "marker-v1",
      { "SKILL.md": "Pinned marker copy.\n" },
      { name: "traycer-new" },
    );
    shell.onWrite = () => {
      shell.skills = shell.skills.map((skill) => ({
        ...skill,
        mode: "supervised",
      }));
      return answered({
        outcome: "mode_set",
        skillId: "copy-new",
        mode: "supervised",
        held: [],
        released: [],
      });
    };
    const shippedRead = Promise.withResolvers<void>();
    const harness = mountBuiltInPageWithOptions(shell, true, "admin", {
      readBarrier: shippedRead.promise,
    });
    const user = userEvent.setup();
    const detail = await openShippedSkill(user, "traycer-new");
    await waitFor(() =>
      expect(
        harness.messenger.calls.filter(
          (call) => call.method === "environment.builtInSkills.read",
        ),
      ).toHaveLength(1),
    );
    const callsBeforeSetMode = shell.calls.length;
    expect(modeSelectOf(detail).hasAttribute("disabled")).toBe(false);
    chooseSkillMode(detail, "supervised");

    await waitFor(() =>
      expect(shell.writes()).toEqual([
        {
          kind: "set_mode",
          skillId: "copy-new",
          mode: "supervised",
          reason: "Set to Supervised",
        },
      ]),
    );
    expect(
      harness.messenger.calls.filter(
        (call) => call.method === "environment.builtInSkills.read",
      ),
    ).toHaveLength(1);
    const actionCalls = shell.calls.slice(callsBeforeSetMode);
    const setModeCallIndex = actionCalls.findIndex(
      (call) => call.route === "write",
    );
    expect(setModeCallIndex).toBeGreaterThanOrEqual(0);
    expect(
      actionCalls
        .slice(0, setModeCallIndex)
        .some((call) => call.route === "list"),
    ).toBe(false);
    await waitFor(() => expect(modeLabelOf(detail)).toBe("Supervised"));
    shippedRead.resolve();
    expect(await within(detail).findByText("Pinned marker copy.")).toBeTruthy();
    expect(within(detail).queryByText("Shipped copy.")).toBeNull();
  });

  it("does not finish a first Remove after the same person signs out and back in", async () => {
    const shell = shellWith();
    shell.onWrite = (operation) => {
      if (operation.kind === "adopt") {
        setAdoptedCopy(shell, {
          name: "traycer-new",
          skillId: "copy-new",
          version: "copy-new-v1",
          waiting: [],
          mode: "auto_update",
        });
        return answered({
          outcome: "adopted",
          skillId: "copy-new",
          version: "copy-new-v1",
        });
      }
      shell.skills = [];
      shell.deleted = [
        deletedBuiltIn({ skillId: "copy-new", name: "traycer-new" }),
      ];
      return answered({
        outcome: "live",
        skillId: "copy-new",
        version: "gone-v1",
      });
    };
    const harness = mountBuiltInPage(shell, true, "admin");
    const originalSignIn: ChosenSignIn = {
      identityGeneration: 1,
      accountGeneration: 1,
      sessionFamily: "first-session",
      userId: SIGNED_IN_USER,
    };
    const replacementSignIn: ChosenSignIn = {
      identityGeneration: 2,
      accountGeneration: 1,
      sessionFamily: "second-session",
      userId: SIGNED_IN_USER,
    };
    let activeSignIn = originalSignIn;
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
    const detail = await openShippedSkill(user, "traycer-new");
    await user.click(within(detail).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const confirmation = await screen.findByRole("dialog", {
      name: "Remove traycer-new?",
    });
    const releaseAdopt = shell.hold("write");
    await user.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() => expect(shell.callsTo("write")).toHaveLength(1));

    act(() =>
      useAuthStore.setState({
        status: "signed-out",
        profile: null,
        contextMetadata: null,
        shareableTeams: [],
        subscriptionStatus: null,
      }),
    );
    activeSignIn = replacementSignIn;
    signInAsPerson(harness, shell);
    expect(harness.auth.signInCurrent(originalSignIn)).toBe(false);
    expect(harness.auth.signInCurrent(replacementSignIn)).toBe(true);
    releaseAdopt();

    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(shell.writes().map((operation) => operation.kind)).toEqual([
      "adopt",
    ]);
  });

  it.each([
    ["after the displayed list refreshes", true],
    ["while the newer version is still absent from the displayed list", false],
  ] as const)(
    "does not write when a fresh Skills read finds a newer following version %s",
    async (_scenario, refreshDisplayedList) => {
      const following = listedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "marker-v1" },
        shared: "marker-v1",
        mode: "auto_update",
        inUse: null,
        waiting: [],
      });
      const shell = shellWith(following);
      const v2 = listedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "marker-v2" },
        shared: "marker-v2",
        mode: "auto_update",
        inUse: null,
        waiting: [],
      });
      shell.onWrite = (operation) => {
        if (operation.kind === "adopt") {
          shell.skills = [v2];
          return answered({
            outcome: "adopted",
            skillId: "copy-new",
            version: "marker-v2",
          });
        }
        if (operation.kind === "delete") {
          if (operation.base === "marker-v1")
            return {
              status: 409,
              body: {
                outcome: "stale",
                skillId: "copy-new",
                version: "marker-v2",
              },
            };
          shell.skills = [];
          shell.deleted = [
            deletedBuiltIn({ skillId: "copy-new", name: "traycer-new" }),
          ];
          return answered({
            outcome: "live",
            skillId: "copy-new",
            version: "gone-v3",
          });
        }
        throw new Error("Unexpected built-in write.");
      };
      const harness = mountBuiltInPage(shell, true, "admin");
      const user = userEvent.setup();
      const detail = await openShippedSkill(user, "traycer-new");
      expect(await within(detail).findByText("Built-in")).toBeTruthy();
      await user.click(within(detail).getByRole("button", { name: "More" }));
      await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
      const confirmation = await screen.findByRole("dialog", {
        name: "Remove traycer-new?",
      });

      const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
      shell.skills = [v2];
      if (refreshDisplayedList) {
        await act(async () => {
          await harness.queryClient.invalidateQueries({
            queryKey: listKey,
            exact: true,
          });
        });
        await waitFor(() =>
          expect(harness.queryClient.getQueryState(listKey)).toMatchObject({
            status: "success",
            data: {
              skills: [expect.objectContaining({ shared: "marker-v2" })],
            },
          }),
        );
      } else {
        expect(harness.queryClient.getQueryState(listKey)).toMatchObject({
          data: {
            skills: [expect.objectContaining({ shared: "marker-v1" })],
          },
        });
      }
      expect(screen.getByRole("dialog", { name: "Remove traycer-new?" })).toBe(
        confirmation,
      );

      const listReadsBeforeRemove = shell.callsTo("list").length;
      const releaseList = shell.hold("list");
      try {
        await user.click(
          within(confirmation).getByRole("button", { name: "Remove" }),
        );
        await waitFor(() =>
          expect(shell.callsTo("list")).toHaveLength(listReadsBeforeRemove + 1),
        );
        expect(
          screen.queryByText("This changed while you were looking."),
        ).toBeNull();
        expect(
          screen.getByRole("dialog", { name: "Remove traycer-new?" }),
        ).toBe(confirmation);
      } finally {
        releaseList();
      }

      expect(
        await screen.findByText("This changed while you were looking."),
      ).toBeTruthy();
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      expect(shell.writes()).toEqual([]);
      expect(
        screen.queryByRole("dialog", { name: "Remove traycer-new?" }),
      ).toBeNull();
      expect(screen.getByRole("dialog", { name: "traycer-new" })).toBe(detail);
      expect(within(detail).getByText("Built-in")).toBeTruthy();
      expect(screen.queryByLabelText("Deleted skills")).toBeNull();
    },
  );

  it("does not remove a following copy when a wait appears after Remove opens", async () => {
    const following = listedSkill({
      skillId: "copy-new",
      builtIn: { name: "traycer-new", settled: "marker-v1" },
      shared: "marker-v1",
      mode: "auto_update",
      inUse: null,
      waiting: [],
    });
    const shell = shellWith(following);
    shell.onWrite = (operation) => {
      if (operation.kind === "delete") {
        shell.skills = [];
        shell.deleted = [
          deletedBuiltIn({ skillId: "copy-new", name: "traycer-new" }),
        ];
        return answered({
          outcome: "live",
          skillId: "copy-new",
          version: "gone-v3",
        });
      }
      throw new Error("Unexpected built-in write.");
    };
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const detail = await openShippedSkill(user, "traycer-new");
    expect(await within(detail).findByText("Built-in")).toBeTruthy();
    await user.click(within(detail).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const confirmation = await screen.findByRole("dialog", {
      name: "Remove traycer-new?",
    });
    const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
    const listReadsBeforeChange = shell.callsTo("list").length;

    shell.skills = [
      {
        ...following,
        waiting: [waitingChange({ version: "wait-v2", name: "traycer-new" })],
      },
    ];
    expect(harness.queryClient.getQueryState(listKey)).toMatchObject({
      data: {
        skills: [expect.objectContaining({ shared: "marker-v1", waiting: [] })],
      },
    });

    await user.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );
    expect(
      await screen.findByText("This changed while you were looking."),
    ).toBeTruthy();
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(shell.callsTo("list").length).toBeGreaterThan(listReadsBeforeChange);
    expect(shell.writes()).toEqual([]);
    expect(
      screen.queryByRole("dialog", { name: "Remove traycer-new?" }),
    ).toBeNull();
    expect(screen.getByRole("dialog", { name: "traycer-new" })).toBe(detail);
  });

  it("does not adopt a catalog-only name that appeared as a following copy before Remove", async () => {
    const shell = shellWith();
    const following = listedSkill({
      skillId: "copy-new",
      builtIn: { name: "traycer-new", settled: "marker-v1" },
      shared: "marker-v1",
      mode: "auto_update",
      inUse: null,
      waiting: [],
    });
    const adopted = listedSkill({
      ...following,
      builtIn: { name: "traycer-new", settled: "marker-v2" },
      shared: "marker-v2",
    });
    shell.onWrite = (operation) => {
      if (operation.kind === "adopt") {
        shell.skills = [adopted];
        return answered({
          outcome: "adopted",
          skillId: "copy-new",
          version: "marker-v2",
        });
      }
      if (operation.kind === "delete") {
        shell.skills = [];
        shell.deleted = [
          deletedBuiltIn({ skillId: "copy-new", name: "traycer-new" }),
        ];
        return answered({
          outcome: "live",
          skillId: "copy-new",
          version: "gone-v3",
        });
      }
      throw new Error("Unexpected built-in write.");
    };
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const detail = await openShippedSkill(user, "traycer-new");
    await user.click(within(detail).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const confirmation = await screen.findByRole("dialog", {
      name: "Remove traycer-new?",
    });
    const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
    await waitFor(() =>
      expect(harness.queryClient.getQueryState(listKey)).toMatchObject({
        status: "success",
        data: { skills: [] },
      }),
    );
    const listReadsBeforeChange = shell.callsTo("list").length;

    shell.skills = [following];
    expect(harness.queryClient.getQueryState(listKey)).toMatchObject({
      data: { skills: [] },
    });

    await user.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );
    expect(
      await screen.findByText("This changed while you were looking."),
    ).toBeTruthy();
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(shell.callsTo("list").length).toBeGreaterThan(listReadsBeforeChange);
    expect(shell.writes()).toEqual([]);
    expect(
      screen.queryByRole("dialog", { name: "Remove traycer-new?" }),
    ).toBeNull();
    expect(screen.getByRole("dialog", { name: "traycer-new" })).toBe(detail);
  });

  it("adopts before the first removal and removes the built-in copy to Deleted", async () => {
    const shell = shellWith();
    shell.onWrite = (operation) => {
      if (operation.kind === "adopt") {
        setAdoptedCopy(shell, {
          name: "traycer-new",
          skillId: "copy-new",
          version: "copy-new-v1",
          waiting: [],
          mode: "auto_update",
        });
        return answered({
          outcome: "adopted",
          skillId: "copy-new",
          version: "copy-new-v1",
        });
      }
      shell.skills = [];
      shell.deleted = [
        deletedBuiltIn({ skillId: "copy-new", name: "traycer-new" }),
      ];
      return answered({
        outcome: "live",
        skillId: "copy-new",
        version: "gone-v1",
      });
    };
    const catalog = { failed: false, release: RELEASE, skills: SHIPPED };
    const harness = mountBuiltInPageWithOptions(shell, true, "admin", {
      catalog,
    });
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-new");
    await user.click(within(dialog).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const confirmation = await screen.findByRole("dialog", {
      name: "Remove traycer-new?",
    });

    await user.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );

    await waitFor(() => {
      expect(shell.writes().map((operation) => operation.kind)).toEqual([
        "adopt",
        "delete",
      ]);
    });
    expect(shell.writes()[1]).toEqual({
      kind: "delete",
      skillId: "copy-new",
      base: "copy-new-v1",
      reason: "Removed",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen
        .getByRole("tab", { name: /^Deleted/, hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByLabelText("Deleted skills").textContent).toContain(
      "traycer-new",
    );
    catalog.release = "app-v2";
    catalog.skills = SHIPPED.map((skill) =>
      skill.name === "traycer-changed"
        ? { ...skill, description: "Still shipped in the next release." }
        : skill,
    );
    const queryKey = hostQueryKey(harness, "environment.builtInSkills.list");
    await act(async () => {
      await harness.queryClient.refetchQueries(
        { queryKey, exact: true },
        { cancelRefetch: false, throwOnError: true },
      );
    });
    await user.click(await screen.findByRole("tab", { name: /^Skills/ }));
    const builtIn = within(
      await screen.findByRole("tabpanel", { name: /^Skills/ }),
    );
    expect(
      await builtIn.findByRole("button", {
        name: /^traycer-changed.*Still shipped in the next release/,
      }),
    ).toBeTruthy();
    expect(builtIn.queryByRole("button", { name: /^traycer-new/ })).toBeNull();
  });

  it("does not remove a built-in if a waiting change appears while its first adoption settles", async () => {
    const shell = shellWith();
    const change = waitingChange({
      version: "new-waiting",
      name: "traycer-new",
    });
    shell.onWrite = (operation) => {
      if (operation.kind === "adopt") {
        setAdoptedCopy(shell, {
          name: "traycer-new",
          skillId: "copy-new",
          version: "copy-new-v1",
          waiting: [change],
          mode: "auto_update",
        });
        return answered({
          outcome: "adopted",
          skillId: "copy-new",
          version: "copy-new-v1",
        });
      }
      shell.skills = [];
      shell.deleted = [
        deletedBuiltIn({ skillId: "copy-changed", name: "traycer-changed" }),
      ];
      return answered({
        outcome: "live",
        skillId: "copy-changed",
        version: "gone-v1",
      });
    };
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-new");
    await user.click(within(dialog).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const confirmation = await screen.findByRole("dialog", {
      name: "Remove traycer-new?",
    });
    await user.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );

    expect(
      await screen.findByText("This changed while you were looking."),
    ).toBeTruthy();
    expect(shell.writes().map((operation) => operation.kind)).toEqual([
      "adopt",
    ]);
  });

  it("switches a customized copy back to Follows Traycer via the setting dropdown, and removes it only after a separate choice", async () => {
    const shell = shellWith(changedSkill(undefined));
    shell.addVersion(
      "restored-v1",
      { "SKILL.md": "Settled copy.\n" },
      { name: "traycer-changed" },
    );
    shell.onWrite = (operation) => {
      if (operation.kind === "set_mode") {
        shell.skills = [
          listedSkill({
            skillId: "copy-changed",
            builtIn: { name: "traycer-changed", settled: "settled-v1" },
            shared: "restored-v1",
            mode: "auto_update",
            inUse: null,
            waiting: [],
          }),
        ];
        return answered({
          outcome: "mode_set",
          skillId: "copy-changed",
          mode: "auto_update",
          held: [],
          released: [],
        });
      }
      if (operation.kind === "adopt") {
        setAdoptedCopy(shell, {
          name: "traycer-changed",
          skillId: "copy-changed",
          version: "adopted-v1",
          waiting: [],
          mode: "auto_update",
        });
        return answered({
          outcome: "adopted",
          skillId: "copy-changed",
          version: "adopted-v1",
        });
      }
      shell.skills = [];
      shell.deleted = [
        deletedBuiltIn({ skillId: "copy-changed", name: "traycer-changed" }),
      ];
      return answered({
        outcome: "live",
        skillId: "copy-changed",
        version: "gone-v1",
      });
    };
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-changed");
    await user.click(within(dialog).getByRole("button", { name: "More" }));
    expect(
      screen.queryByRole("menuitem", { name: "Reset to Traycer's" }),
    ).toBeNull();
    await user.keyboard("{Escape}");

    chooseSkillMode(dialog, "auto_update");
    await confirmFollowAgain(user, "Traycer");

    await findNotice("Set to Follows Traycer.");
    expect(shell.writes()).toEqual([
      {
        kind: "set_mode",
        skillId: "copy-changed",
        mode: "auto_update",
        reason: "Switched to Follows Traycer",
      },
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen
        .getByRole("tab", { name: /^Skills/, hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
    const followingDialog = await openShippedSkill(user, "traycer-changed");
    expect(within(followingDialog).getByText("Built-in")).toBeTruthy();
    await user.click(
      within(followingDialog).getByRole("button", { name: "More" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const removal = await screen.findByRole("dialog", {
      name: "Remove traycer-changed?",
    });
    await user.click(within(removal).getByRole("button", { name: "Remove" }));

    await waitFor(() => {
      expect(shell.writes().slice(1)).toEqual([
        {
          kind: "delete",
          skillId: "copy-changed",
          base: "restored-v1",
          reason: "Removed",
        },
      ]);
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen
        .getByRole("tab", { name: /^Deleted/, hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      (await screen.findByLabelText("Deleted skills")).textContent,
    ).toContain("traycer-changed");
  });

  it("asks a member once before removing a changed built-in, without a reviewer-only control, and queues that removal", async () => {
    const shell = shellWith(
      changedSkill({ reviewer: false, mode: "supervised" }),
    );
    const removal = waitingChange({
      version: "gone-v1",
      name: "traycer-changed",
      gone: true,
    });
    shell.onWrite = () => {
      shell.skills = [
        changedSkill({
          reviewer: false,
          mode: "supervised",
          shared: "copy-v2",
          waiting: [removal],
        }),
      ];
      return answered({
        outcome: "waiting",
        skillId: "copy-changed",
        version: "gone-v1",
      });
    };
    mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-changed");

    expect(modeSelectOf(dialog).hasAttribute("disabled")).toBe(true);
    await user.click(within(dialog).getByRole("button", { name: "More" }));
    expect(
      screen.queryByRole("menuitem", { name: "Reset to Traycer's" }),
    ).toBeNull();
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    expect(
      within(
        await screen.findByRole("dialog", { name: "Remove traycer-changed?" }),
      ).getByText("Sends the removal to an admin for approval."),
    ).toBeTruthy();
    expect(shell.writes()).toEqual([]);
    await confirmRemoval(user, "traycer-changed");

    await waitFor(() => {
      expect(shell.writes()).toEqual([
        {
          kind: "delete",
          skillId: "copy-changed",
          base: "copy-v2",
          reason: "Removed",
        },
      ]);
    });
    expect(await screen.findByText("Sent for approval")).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "traycer-changed" }),
      ).toBeNull(),
    );
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    expect(
      screen
        .getByRole("tab", { name: /^Skills/, hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      needsApprovalRowButton(strip, "traycer-changed", false),
    ).toBeTruthy();
    expect(
      within(await findListRow("traycer-changed")).getByText(
        "Changed copy description.",
      ),
    ).toBeTruthy();
  });

  it("keeps the shipped row after a member's first-action Remove awaits approval", async () => {
    const shell = shellWith();
    const removal = waitingChange({
      version: "copy-new-remove-v1",
      name: "traycer-new",
      gone: true,
    });
    shell.onWrite = (operation) => {
      if (operation.kind === "adopt") {
        setAdoptedCopy(shell, {
          name: "traycer-new",
          skillId: "copy-new",
          version: "copy-new-v1",
          waiting: [],
          mode: "auto_update",
        });
        return answered({
          outcome: "adopted",
          skillId: "copy-new",
          version: "copy-new-v1",
        });
      }
      shell.skills = [
        listedSkill({
          skillId: "copy-new",
          builtIn: { name: "traycer-new", settled: "copy-new-v1" },
          shared: "copy-new-v1",
          mode: "auto_update",
          reviewer: false,
          inUse: null,
          waiting: [removal],
        }),
      ];
      return answered({
        outcome: "waiting",
        skillId: "copy-new",
        version: removal.version,
      });
    };
    const harness = mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await screen.findByRole("button", { name: /^traycer-new/ });
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("success");
    });
    const releaseDeleted = shell.hold("deleted");
    try {
      const detail = await openShippedSkill(user, "traycer-new");
      await user.click(within(detail).getByRole("button", { name: "More" }));
      await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
      await confirmRemoval(user, "traycer-new");

      await waitFor(() => expect(shell.writes()).toHaveLength(2));
      await waitFor(() => expect(shell.callsTo("deleted")).toHaveLength(2));
      expect(shell.writes()[1]).toEqual({
        kind: "delete",
        skillId: "copy-new",
        base: "copy-new-v1",
        reason: "Removed",
      });
      expect(await screen.findByText("Sent for approval")).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const strip = await screen.findByRole("region", {
        name: "Needs approval",
      });
      expect(
        screen
          .getByRole("tab", { name: /^Skills/, hidden: true })
          .getAttribute("aria-selected"),
      ).toBe("true");
      expect(needsApprovalRowButton(strip, "traycer-new", false)).toBeTruthy();
      expect(
        within(await findListRow("traycer-new")).getByText(
          "The current shipped instructions.",
        ),
      ).toBeTruthy();
    } finally {
      releaseDeleted();
    }
  });

  it("removes a Self-evolving built-in live and moves it to Deleted", async () => {
    const shell = shellWith(
      changedSkill({
        reviewer: false,
        shared: "copy-v2",
      }),
    );
    shell.onWrite = () => {
      shell.skills = [];
      shell.deleted = [
        deletedBuiltIn({ skillId: "copy-changed", name: "traycer-changed" }),
      ];
      return answered({
        outcome: "live",
        skillId: "copy-changed",
        version: "gone-v1",
      });
    };
    mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-changed");

    await user.click(within(dialog).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    await confirmRemoval(user, "traycer-changed");

    await findNotice("Removed");
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /^traycer-changed/ }),
      ).toBeNull(),
    );
    await waitFor(() => {
      expect(
        screen
          .getByRole("tab", { name: /^Deleted/, hidden: true })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });
    expect(
      (await screen.findByLabelText("Deleted skills")).textContent,
    ).toContain("traycer-changed");
  });

  it("lets a reviewer remove a still-changed built-in and follows the live result to Deleted", async () => {
    const shell = shellWith(changedSkill(undefined));
    shell.onWrite = () => {
      shell.skills = [];
      shell.deleted = [
        deletedBuiltIn({ skillId: "copy-changed", name: "traycer-changed" }),
      ];
      return answered({
        outcome: "live",
        skillId: "copy-changed",
        version: "gone-v1",
      });
    };
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-changed");
    await user.click(within(dialog).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const confirmation = await screen.findByRole("dialog", {
      name: "Remove traycer-changed?",
    });

    await user.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );

    await waitFor(() => expect(shell.callsTo("write")).toHaveLength(1));
    expect(shell.callsTo("write")[0]?.body).toEqual({
      caller: { as: "person", environmentId: ENVIRONMENT_ID },
      operation: {
        kind: "delete",
        skillId: "copy-changed",
        base: "copy-v2",
        reason: "Removed",
      },
    });
    expect(await screen.findByText("Removed")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen
        .getByRole("tab", { name: /^Deleted/, hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      (await screen.findByLabelText("Deleted skills")).textContent,
    ).toContain("traycer-changed");
  });

  it("re-words an open removal question as a member's when reviewer access is lost, and sends nothing", async () => {
    const shell = shellWith(changedSkill({ mode: "supervised" }));
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-changed");
    await user.click(within(dialog).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const question = await screen.findByRole("dialog", {
      name: "Remove traycer-changed?",
    });
    expect(
      within(question).getByText(
        "Agents stop using it. It stays under Deleted.",
      ),
    ).toBeTruthy();

    shell.skills = [changedSkill({ reviewer: false, mode: "supervised" })];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    expect(
      await within(question).findByText(
        "Sends the removal to an admin for approval.",
      ),
    ).toBeTruthy();
    expect(shell.writes()).toEqual([]);
  });

  it("closes a following-copy removal confirmation when a waiting change appears", async () => {
    const shell = shellWith();
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-new");
    await user.click(within(dialog).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    await screen.findByRole("dialog", { name: "Remove traycer-new?" });

    shell.skills = [
      listedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "copy-new-v1" },
        shared: "copy-new-v1",
        inUse: null,
        waiting: [
          waitingChange({ version: "new-waiting", name: "traycer-new" }),
        ],
      }),
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Remove traycer-new?" }),
      ).toBeNull();
    });
    expect(shell.writes()).toEqual([]);
  });

  it("keeps Remove in the ⋯ menu, off and saying why, while a change waits on a customized built-in", async () => {
    const shell = shellWith(
      changedSkill({
        waiting: [waitingChange({ version: "w1", name: "traycer-changed" })],
      }),
    );
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-changed");

    expect(within(dialog).getByRole("button", { name: "Review" })).toBeTruthy();
    const menu = await openMoreMenu(user, dialog);

    expect(within(menu).getAllByRole("menuitem")).toEqual([
      expectRemoveOffForWaiting(menu),
    ]);
    expect(shell.writes()).toEqual([]);
  });

  it("opens the stored detail of a built-in that keeps its text offline, Supervised or Frozen, even with a waiting update, and keeps Applies to active", async () => {
    const pinnedWithUpdate = listedSkill({
      skillId: "copy-pinned",
      builtIn: {
        name: "traycer-new",
        settled: "pinned-v1",
        places: [{ kind: "environment" }],
      },
      shared: "pinned-v1",
      mode: "supervised",
      inUse: null,
      waiting: [
        waitingChange({
          version: "traycer-v2",
          name: "traycer-new",
          by: FILED_BY_TRAYCER,
          reason: "",
        }),
      ],
    });
    const pinnedQuiet = listedSkill({
      skillId: "copy-quiet",
      builtIn: {
        name: "traycer-quiet",
        settled: "quiet-v1",
        places: [{ kind: "environment" }],
      },
      shared: "quiet-v1",
      mode: "frozen",
      inUse: null,
      waiting: [],
    });
    const shell = shellWith(pinnedWithUpdate, pinnedQuiet);
    shell.addVersion(
      "pinned-v1",
      { "SKILL.md": "Pinned stored version.\n" },
      { name: "traycer-new" },
    );
    shell.addVersion(
      "quiet-v1",
      { "SKILL.md": "Quiet pinned version.\n" },
      { name: "traycer-quiet" },
    );
    mountBuiltInPageWithOptions(shell, true, "admin", { hosts: [] });
    const user = userEvent.setup();

    await user.click(await findListRow("traycer-new"));
    const pinnedDetail = await screen.findByRole("dialog", {
      name: "traycer-new",
    });
    expect(
      await within(pinnedDetail).findByText("Pinned stored version."),
    ).toBeTruthy();
    expect(within(pinnedDetail).getByText("Built-in")).toBeTruthy();
    expect(modeLabelOf(pinnedDetail)).toBe("Supervised");
    expect(
      within(pinnedDetail).getByRole("button", { name: "Review" }),
    ).toBeTruthy();
    expect(
      within(pinnedDetail).queryByRole("button", { name: "Decline" }),
    ).toBeNull();
    await user.click(
      within(pinnedDetail).getByRole("button", { name: "Close" }),
    );

    await user.click(await findListRow("traycer-quiet"));
    const quietDetail = await screen.findByRole("dialog", {
      name: "traycer-quiet",
    });
    expect(
      await within(quietDetail).findByText("Quiet pinned version."),
    ).toBeTruthy();
    const appliesTo = within(quietDetail).getByRole("button", {
      name: /^Applies to/,
    });
    expect(appliesTo.hasAttribute("disabled")).toBe(false);
    await user.click(appliesTo);
    expect(
      await screen.findByRole("dialog", { name: "Applies to" }),
    ).toBeTruthy();
  });
});

describe("Follow Traycer again on a built-in its owner changed", () => {
  it("asks once, with its words, and sends nothing when the person cancels", async () => {
    const shell = shellWith(changedSkill(undefined));
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-changed");

    chooseSkillMode(dialog, "auto_update");

    const question = await screen.findByRole("dialog", {
      name: "Follow Traycer again?",
    });
    expect(
      within(question).getByText(
        "Agents will use the latest version from Traycer, replacing your team's edits. Your earlier version stays in History if you want to restore it.",
      ),
    ).toBeTruthy();
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Follow Traycer again?" }),
      ).toBeNull(),
    );
    expect(shell.writes()).toEqual([]);
  });
});

describe("Remove on a built-in its owner changed", () => {
  const CHANGED = "traycer-changed";

  /** The changed copy as its owner applies it at `places`. */
  const changedAt = (
    places: readonly Place[],
    owner: ListedSkill["owner"],
  ): ListedSkill =>
    changedSkill({
      owner,
      inUse: {
        version: "copy-v2",
        name: CHANGED,
        description: "Changed copy description.",
        places,
        changedAt: minutesAgo(20),
      },
    });

  const TEAM: ListedSkill["owner"] = { kind: "team", name: "Acme" };
  const PERSON: ListedSkill["owner"] = { kind: "user", name: null };

  async function openMore(user: UserEvent): Promise<void> {
    const dialog = await openShippedSkill(user, CHANGED);
    await user.click(within(dialog).getByRole("button", { name: "More" }));
  }

  it.each([
    [
      "a bot only",
      [{ kind: "bot", taskId: "task-1", chatId: "chat-1", name: "Scribe" }],
    ],
    ["a task only", [{ kind: "factory", taskId: "task-1", name: "Roadmap" }]],
  ] as const)(
    "offers no ⋯ menu on a change that applies to %s, leaving the setting dropdown to revert to Follows Traycer",
    async (_where, places) => {
      mountBuiltInPage(shellWith(changedAt(places, TEAM)), true, "admin");
      const user = userEvent.setup();
      const dialog = await openShippedSkill(user, CHANGED);

      expect(within(dialog).queryByRole("button", { name: "More" })).toBeNull();
      expect(modeSelectOf(dialog).hasAttribute("disabled")).toBe(false);
    },
  );

  it.each([
    ["the team's environment", [{ kind: "environment" }]],
    ["every environment of its team", [{ kind: "all_environments" }]],
    ["all users", [{ kind: "all_users" }]],
  ] as const)(
    "offers Remove on a change that applies to %s",
    async (_where, places) => {
      mountBuiltInPage(shellWith(changedAt(places, TEAM)), true, "admin");
      const user = userEvent.setup();

      await openMore(user);

      expect(
        await screen.findByRole("menuitem", { name: "Remove" }),
      ).toBeTruthy();
    },
  );

  it("offers a person Remove on a change that applies to their Personal", async () => {
    mountBuiltInPageWithOptions(
      shellWith(changedAt([{ kind: "environment" }], PERSON)),
      true,
      "owner",
      { environment: "personal" },
    );
    const user = userEvent.setup();

    await openMore(user);

    expect(
      await screen.findByRole("menuitem", { name: "Remove" }),
    ).toBeTruthy();
  });
});

describe("Restore this version in History of Traycer's own row", () => {
  const NAME = "traycer-changed";
  const COPY = "copy-following";
  const SCRIBE: Place = { kind: "bot", chatId: "chat-scribe", name: "Scribe" };

  /** The owner's copy follows the app, and its History holds a change made for Scribe alone. */
  function followingWithChangeForScribe() {
    const shell = shellWith();
    shell.skills = [
      listedSkill({
        skillId: COPY,
        builtIn: {
          name: NAME,
          settled: "traycer-v1",
          places: [{ kind: "environment" }],
        },
        shared: "traycer-v1",
        mode: "auto_update",
        inUse: null,
      }),
    ];
    shell.histories.set(COPY, [
      historyVersion({
        version: "scribe-v1",
        reason: "Changed for Scribe",
        at: minutesAgo(180),
      }),
      historyVersion({
        version: "traycer-v1",
        reason: "Reset to Traycer's version",
        at: minutesAgo(60),
      }),
    ]);
    shell.addVersion(
      "scribe-v1",
      { "SKILL.md": "Scribe's text.\n" },
      { name: NAME, places: [SCRIBE] },
    );
    shell.addVersion(
      "traycer-v1",
      { "SKILL.md": "Traycer's text.\n" },
      { name: NAME },
    );
    shell.addVersion(
      "restored-v2",
      { "SKILL.md": "Scribe's text.\n" },
      { name: NAME, places: [SCRIBE] },
    );
    return shell;
  }

  it("turns the open detail to the copy it changed, on History at the restored entry, with the copy applying to Scribe alone", async () => {
    const shell = followingWithChangeForScribe();
    shell.onWrite = () => {
      shell.skills = [
        changedSkill({
          skillId: COPY,
          shared: "restored-v2",
          builtIn: {
            name: NAME,
            settled: "traycer-v1",
            places: [SCRIBE],
          },
          inUse: {
            version: "restored-v2",
            name: NAME,
            description: "Changed copy description.",
            places: [SCRIBE],
            changedAt: minutesAgo(0),
          },
        }),
      ];
      shell.histories.set(COPY, [
        ...(shell.histories.get(COPY) ?? []),
        historyVersion({
          version: "restored-v2",
          reason: "Restored",
          at: minutesAgo(0),
        }),
      ]);
      return answered({
        outcome: "live",
        skillId: COPY,
        version: "restored-v2",
      });
    };
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const traycers = await openShippedSkill(user, NAME);
    expect(within(traycers).queryByText("Customized")).toBeNull();
    await user.click(within(traycers).getByRole("tab", { name: "History" }));
    await user.click(
      await within(traycers).findByRole("button", {
        name: /Changed for Scribe/,
      }),
    );

    const restore = await within(traycers).findByRole("button", {
      name: "Restore this version",
    });
    await waitFor(() => expect(restore.hasAttribute("disabled")).toBe(false));
    await user.click(restore);
    const confirm = await screen.findByRole("dialog", {
      name: "Restore this version?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Restore" }));

    await waitFor(() => {
      expect(shell.writes().at(-1)).toMatchObject({
        kind: "restore",
        skillId: COPY,
        base: "traycer-v1",
        version: "scribe-v1",
        reason: "Restored",
      });
    });
    // The dialog is asked again each time: the copy's replaces Traycer's own.
    const openDialog = () => screen.getByRole("dialog", { name: NAME });
    await waitFor(() => {
      expect(within(openDialog()).getByText("Customized")).toBeTruthy();
    });
    expect(
      within(openDialog()).getByRole("button", {
        name: /^Applies to\s*Only Scribe$/,
      }),
    ).toBeTruthy();
    expect(
      within(openDialog())
        .getByRole("tab", { name: "History" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    await waitFor(() => {
      expect(
        within(openDialog())
          .getByRole("button", { name: /Changed for Scribe/ })
          .getAttribute("aria-pressed"),
      ).toBe("true");
    });
  });
});
