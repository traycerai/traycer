import {
  RELEASE,
  SHIPPED,
  changedSkill,
  confirmRemoval,
  shellWith,
  deletedBuiltIn,
  setAdoptedCopy,
  hostQueryKey,
  mountBuiltInPage,
  mountBuiltInPageWithOptions,
  openShippedSkill,
  ordinarySkill,
} from "./skill-store-built-in-test-support";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import type { SkillList } from "@/lib/skill-store/skill-store-answers";
import type { ChosenSignIn } from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  armSkillPageOpenIntent,
  armSkillReviewOpenIntent,
  resetSettingsOpenIntentForTests,
} from "@/stores/tabs/settings-open-intent-store";
import {
  ENVIRONMENT_ID,
  answered,
  findNotice,
  listedSkill,
  lockOf,
  lockState,
  minutesAgo,
  signInAsPerson,
  SIGNED_IN_USER,
  waitingChange,
  whenQueryState,
  type ListedSkill,
  type Place,
} from "./skill-store-test-support";

describe("built-ins on the Skills tab", () => {
  it("reports a refused preflight when removing a stored following copy", async () => {
    const following = listedSkill({
      skillId: "copy-new",
      builtIn: { name: "traycer-new", settled: "marker-v1" },
      shared: "marker-v1",
      frozen: true,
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

  it("explains the lock in its information mark", async () => {
    const shell = shellWith();
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-new");

    await user.hover(
      within(dialog).getByRole("button", {
        name: "Self-evolving: agents' changes apply at once. Frozen: they wait for approval.",
      }),
    );

    expect(
      await screen.findByText(
        "Self-evolving: agents' changes apply at once. Frozen: they wait for approval.",
      ),
    ).toBeTruthy();
  });

  it("keeps a renamed shipped skill under its following copy's name and unfreezes it by id", async () => {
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
        frozen: true,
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
            outcome: "unfrozen",
            skillId: "copy-review",
            released: [],
            stillWaiting: 0,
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
    expect(
      harness.messenger.calls.find(
        (call) => call.method === "environment.builtInSkills.read",
      ),
    ).toMatchObject({
      params: { name: "traycer-review", id: "traycer-review" },
    });
    await user.click(lockOf(dialog).selfEvolving);
    await waitFor(() =>
      expect(shell.writes()).toContainEqual(
        expect.objectContaining({
          kind: "freeze",
          skillId: "copy-review",
          frozen: false,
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

  it("adopts the shipped files under the built-in's id before the first unfreeze", async () => {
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
          frozen: true,
        });
        return answered({
          outcome: "adopted",
          skillId: "copy-new",
          version: "copy-new-v1",
        });
      }
      shell.skills = shell.skills.map((skill) => ({ ...skill, frozen: false }));
      return answered({
        outcome: "unfrozen",
        skillId: "copy-new",
        released: [],
        stillWaiting: 0,
      });
    };
    mountBuiltInPageWithOptions(shell, true, "admin", { builtInId });
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-new");

    await user.click(lockOf(dialog).selfEvolving);

    await waitFor(() => {
      expect(shell.writes().map((operation) => operation.kind)).toEqual([
        "adopt",
        "freeze",
      ]);
    });
    expect(shell.writes()[0]).toMatchObject({
      builtInId,
      release: RELEASE,
      files: [{ path: "SKILL.md" }, { path: "guide.txt" }],
    });
    expect(shell.writes()[1]).toMatchObject({
      skillId: "copy-new",
      frozen: false,
      reason: "Unfrozen",
    });
    await waitFor(() => {
      expect(lockState(dialog)).toBe("self-evolving");
    });
  });

  it("adopts the changed shipped release before unfreezing an existing following copy", async () => {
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
        frozen: true,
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
            frozen: true,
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
      shell.skills = shell.skills.map((skill) => ({ ...skill, frozen: false }));
      return answered({
        outcome: "unfrozen",
        skillId: "copy-new",
        released: [],
        stillWaiting: 0,
      });
    };
    mountBuiltInPageWithOptions(shell, true, "admin", {
      release: "app-v2",
      readFiles: () => releaseBFiles,
    });
    const user = userEvent.setup();
    const detail = await openShippedSkill(user, "traycer-new");
    await within(detail).findByText("Built-in");

    await user.click(lockOf(detail).selfEvolving);

    await waitFor(() => {
      expect(shell.writes().map((operation) => operation.kind)).toEqual([
        "adopt",
        "freeze",
      ]);
    });
    expect(shell.writes()[0]).toMatchObject({
      kind: "adopt",
      release: "app-v2",
      files: releaseBFiles,
    });
    expect(shell.writes()[1]).toMatchObject({
      kind: "freeze",
      skillId: "copy-new",
      frozen: false,
      reason: "Unfrozen",
    });
    await waitFor(() => {
      expect(lockState(detail)).toBe("self-evolving");
    });
  });

  it("uses the following copy's existing skill ID when it is frozen", async () => {
    const shell = shellWith(
      listedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "marker-v1" },
        shared: "marker-v1",
        inUse: null,
      }),
    );
    shell.onWrite = () => {
      shell.skills = shell.skills.map((skill) => ({ ...skill, frozen: true }));
      return answered({ outcome: "frozen", skillId: "copy-new", held: [] });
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
    const callsBeforeFreeze = shell.calls.length;
    const freeze = lockOf(detail).frozen;
    expect(freeze.hasAttribute("disabled")).toBe(false);
    await user.click(freeze);

    await waitFor(() =>
      expect(shell.writes()).toEqual([
        {
          kind: "freeze",
          skillId: "copy-new",
          frozen: true,
          reason: "Frozen",
        },
      ]),
    );
    expect(
      harness.messenger.calls.filter(
        (call) => call.method === "environment.builtInSkills.read",
      ),
    ).toHaveLength(1);
    const actionCalls = shell.calls.slice(callsBeforeFreeze);
    const freezeCallIndex = actionCalls.findIndex(
      (call) => call.route === "write",
    );
    expect(freezeCallIndex).toBeGreaterThanOrEqual(0);
    expect(
      actionCalls
        .slice(0, freezeCallIndex)
        .some((call) => call.route === "list"),
    ).toBe(false);
    await waitFor(() =>
      expect(freeze.getAttribute("aria-pressed")).toBe("true"),
    );
    shippedRead.resolve();
    await within(detail).findByText("Shipped copy.");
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
          frozen: true,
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
        frozen: true,
        inUse: null,
        waiting: [],
      });
      const shell = shellWith(following);
      const v2 = listedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "marker-v2" },
        shared: "marker-v2",
        frozen: true,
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

  it("does not remove a frozen following copy when a wait appears after Remove opens", async () => {
    const following = listedSkill({
      skillId: "copy-new",
      builtIn: { name: "traycer-new", settled: "marker-v1" },
      shared: "marker-v1",
      frozen: true,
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
      frozen: true,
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
          frozen: true,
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
          frozen: true,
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

  it("resets a customized copy to its settled marker without asking, and removes it only after a separate choice", async () => {
    const shell = shellWith(changedSkill(undefined));
    shell.addVersion(
      "restored-v1",
      { "SKILL.md": "Settled copy.\n" },
      { name: "traycer-changed" },
    );
    shell.onWrite = (operation) => {
      if (operation.kind === "restore") {
        shell.skills = [
          listedSkill({
            skillId: "copy-changed",
            builtIn: { name: "traycer-changed", settled: "settled-v1" },
            shared: "restored-v1",
            inUse: null,
            waiting: [],
          }),
        ];
        return answered({
          outcome: "live",
          skillId: "copy-changed",
          version: "restored-v1",
        });
      }
      if (operation.kind === "adopt") {
        setAdoptedCopy(shell, {
          name: "traycer-changed",
          skillId: "copy-changed",
          version: "adopted-v1",
          waiting: [],
          frozen: true,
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
    await user.click(
      await screen.findByRole("menuitem", { name: "Reset to Traycer's" }),
    );

    await findNotice("Reset to Traycer's");
    expect(shell.writes()).toEqual([
      {
        kind: "restore",
        skillId: "copy-changed",
        base: "copy-v2",
        version: "settled-v1",
        reason: "Reset to Traycer's",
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

  it.each<{
    readonly change: string;
    readonly fields: Partial<ListedSkill>;
    readonly expected: { readonly shared: string; readonly settled: string };
  }>([
    {
      change: "marker",
      fields: { builtIn: { name: "traycer-changed", settled: "marker-v2" } },
      expected: { shared: "copy-v2", settled: "marker-v2" },
    },
    {
      change: "base",
      fields: { shared: "copy-v3" },
      expected: { shared: "copy-v3", settled: "settled-v1" },
    },
  ])(
    "sends a Reset from the $change the list holds when it is pressed, not the one the dialog opened with",
    async ({ fields, expected }) => {
      const shell = shellWith(changedSkill(undefined));
      shell.addVersion(
        "copy-v3",
        { "SKILL.md": "Changed copy, newer.\n" },
        { name: "traycer-changed" },
      );
      const harness = mountBuiltInPage(shell, true, "admin");
      const user = userEvent.setup();
      const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
      const dialog = await openShippedSkill(user, "traycer-changed");

      shell.skills = [changedSkill(fields)];
      const refreshed = whenQueryState(harness, listKey, () => {
        const state = harness.queryClient.getQueryState<SkillList | null>(
          listKey,
        );
        const skill = state?.data?.skills.find(
          (entry) => entry.skillId === "copy-changed",
        );
        return (
          state?.fetchStatus === "idle" &&
          skill?.shared === expected.shared &&
          skill.builtIn?.settled === expected.settled
        );
      });
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await refreshed;
      await user.click(within(dialog).getByRole("button", { name: "More" }));
      await user.click(
        await screen.findByRole("menuitem", { name: "Reset to Traycer's" }),
      );

      await findNotice("Reset to Traycer's");
      expect(shell.writes()).toEqual([
        {
          kind: "restore",
          skillId: "copy-changed",
          base: expected.shared,
          version: expected.settled,
          reason: "Reset to Traycer's",
        },
      ]);
    },
  );

  it("asks a member once before removing a changed built-in, without a reviewer-only control, and queues that removal", async () => {
    const shell = shellWith(changedSkill({ reviewer: false, frozen: true }));
    const removal = waitingChange({
      version: "gone-v1",
      name: "traycer-changed",
      gone: true,
    });
    shell.onWrite = () => {
      shell.skills = [
        changedSkill({
          reviewer: false,
          frozen: true,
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

    expect(lockOf(dialog).frozen.hasAttribute("disabled")).toBe(true);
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
      within(strip).getByRole("button", { name: "traycer-changed" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: /traycer-changed.*Changed copy description\./,
      }),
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
          frozen: true,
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
          frozen: true,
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
      expect(
        within(strip).getByRole("button", { name: "traycer-new" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", {
          name: /traycer-new.*The current shipped instructions\./,
        }),
      ).toBeTruthy();
    } finally {
      releaseDeleted();
    }
  });

  it("removes an unfrozen built-in live and moves it to Deleted", async () => {
    const shell = shellWith(
      changedSkill({
        reviewer: false,
        frozen: false,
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
    const shell = shellWith(changedSkill({ frozen: true }));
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

    shell.skills = [changedSkill({ reviewer: false, frozen: true })];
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

  it("keeps remove and reset unavailable while a change waits", async () => {
    const shell = shellWith(
      changedSkill({
        waiting: [waitingChange({ version: "w1", name: "traycer-changed" })],
      }),
    );
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const dialog = await openShippedSkill(user, "traycer-changed");

    expect(within(dialog).queryByRole("button", { name: "More" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Review" })).toBeTruthy();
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
    "offers Reset and no Remove on a change that applies to %s, which leaves the rest of the environment on Traycer's own",
    async (_where, places) => {
      mountBuiltInPage(shellWith(changedAt(places, TEAM)), true, "admin");
      const user = userEvent.setup();

      await openMore(user);

      expect(
        await screen.findByRole("menuitem", { name: "Reset to Traycer's" }),
      ).toBeTruthy();
      expect(screen.queryByRole("menuitem", { name: "Remove" })).toBeNull();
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

describe("the bell's ask for the Needs approval list", () => {
  let scrollIntoView: MockInstance<Element["scrollIntoView"]>;

  beforeEach(() => {
    scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
  });

  afterEach(() => {
    scrollIntoView.mockRestore();
    resetSettingsOpenIntentForTests();
  });

  it("is taken once, so the page's own moves to Deleted and back to Skills do not take it again", async () => {
    const proposal = waitingChange({
      version: "ordinary-w1",
      name: "ordinary-skill",
    });
    const ordinary = ordinarySkill([proposal]);
    const shell = shellWith(changedSkill(undefined), ordinary);
    // A live removal: the built-in leaves the list and is listed under Deleted.
    shell.onWrite = () => {
      shell.skills = [ordinary];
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
    const asked = await screen.findByRole("region", { name: "Needs approval" });
    act(() =>
      armSkillPageOpenIntent({
        environmentId: ENVIRONMENT_ID,
        opens: "needs approval",
      }),
    );
    await waitFor(() => expect(document.activeElement).toBe(asked));
    expect(scrollIntoView.mock.contexts).toContain(asked);

    // The page's own move to Deleted: removing the built-in sends it there.
    const dialog = await openShippedSkill(user, "traycer-changed");
    await user.click(within(dialog).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    await confirmRemoval(user, "traycer-changed");
    await waitFor(() => {
      expect(
        screen
          .getByRole("tab", { name: /^Deleted/, hidden: true })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });
    // And its own move back to Skills: a skill card's open.
    act(() =>
      armSkillReviewOpenIntent({
        environmentId: ENVIRONMENT_ID,
        skillId: "ordinary-skill",
        opens: { kind: "skill" },
      }),
    );
    await screen.findByRole("dialog", { name: "ordinary-skill" });

    const back = await screen.findByRole("region", {
      name: "Needs approval",
      hidden: true,
    });
    expect(scrollIntoView.mock.contexts).not.toContain(back);
  });

  /**
   * The skills as the store has them once another admin's proposal is in: the
   * bell shows it before the page's own list has read it.
   */
  function skillsWithProposal(): ListedSkill[] {
    return [
      changedSkill(undefined),
      ordinarySkill([
        waitingChange({ version: "ordinary-w1", name: "ordinary-skill" }),
      ]),
    ];
  }

  const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);

  function askForNeedsApproval(): void {
    act(() =>
      armSkillPageOpenIntent({
        environmentId: ENVIRONMENT_ID,
        opens: "needs approval",
      }),
    );
  }

  it("reads the list again for an ask it has nothing waiting for, and takes the ask when that read shows a waiting change", async () => {
    const shell = shellWith(changedSkill(undefined));
    mountBuiltInPage(shell, true, "admin");
    await screen.findByRole("button", { name: /^traycer-changed/ });
    // The list holds no waiting change, so the page has no Needs approval list.
    expect(screen.queryByRole("region", { name: "Needs approval" })).toBeNull();
    shell.skills = skillsWithProposal();

    askForNeedsApproval();
    expect(scrollIntoView).not.toHaveBeenCalled();

    const list = await screen.findByRole("region", { name: "Needs approval" });
    await waitFor(() => expect(document.activeElement).toBe(list));
    expect(scrollIntoView.mock.contexts).toContain(list);
  });

  it("drops the ask when the read it brings shows nothing waiting, so a change arriving later neither scrolls nor takes focus", async () => {
    const shell = shellWith(changedSkill(undefined));
    const harness = mountBuiltInPage(shell, true, "admin");
    await screen.findByRole("button", { name: /^traycer-changed/ });
    const readsBefore =
      harness.queryClient.getQueryState(listKey)?.dataUpdateCount ?? 0;

    askForNeedsApproval();
    // The read the ask brings finds nothing waiting either.
    await waitFor(() =>
      expect(
        harness.queryClient.getQueryState(listKey)?.dataUpdateCount ?? 0,
      ).toBeGreaterThan(readsBefore),
    );
    shell.skills = skillsWithProposal();
    await act(async () => {
      await harness.queryClient.invalidateQueries({ queryKey: listKey });
    });

    const list = await screen.findByRole("region", { name: "Needs approval" });
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(list);
  });

  it("drops the ask when the person searches before the read brings a waiting change", async () => {
    const shell = shellWith(changedSkill(undefined));
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await screen.findByRole("button", { name: /^traycer-changed/ });
    shell.skills = skillsWithProposal();
    // The read the ask brings waits while the person types.
    const releaseList = shell.hold("list");
    askForNeedsApproval();
    const search = await screen.findByRole("searchbox", {
      name: "Search skills",
    });
    await user.type(search, "ordinary");
    releaseList();

    await screen.findByRole("region", { name: "Needs approval" });
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(search);
  });
});
