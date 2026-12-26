import {
  QUESTION,
  windowDialog,
  tab,
  selected,
  nameField,
  pickOtherColour,
  readsAnswered,
  open,
  question,
  openDirty,
} from "./bot-settings-dialog-frame-support";
import { setupConnectorUser } from "@/__tests__/connector-user";
import {
  OWNER_ID,
  deferred,
  host,
  openDialogAtTab,
  saveButton,
  triggerInput,
} from "./bot-settings-dialog-channels-support";
import {
  G1_ROW,
  GITHUB_DESCRIPTOR,
} from "./bot-settings-dialog-trigger-support";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, onTestFinished } from "vitest";
import { openService } from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import {
  DISABLED_SLACK,
  ENABLED_SLACK,
  createServer,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  installPhoneViewport,
  restorePhoneViewport,
} from "@/components/settings/__tests__/phone-viewport";

describe("closing the window with something unsaved", () => {
  const ways: ReadonlyArray<{
    readonly name: string;
    readonly phone: boolean;
    readonly close: (user: UserEvent) => Promise<void>;
  }> = [
    {
      name: "the X",
      phone: false,
      close: (user) =>
        user.click(
          within(windowDialog()).getByRole("button", { name: "Close" }),
        ),
    },
    {
      name: "Escape",
      phone: false,
      close: (user) => user.keyboard("{Escape}"),
    },
    {
      name: "a press outside",
      phone: false,
      close: async (user) => {
        const overlay = document.querySelector('[data-slot="dialog-overlay"]');
        if (overlay === null) throw new Error("no overlay");
        await user.click(overlay);
      },
    },
    {
      name: "the phone's sheet",
      phone: true,
      close: (user) =>
        user.click(
          within(windowDialog()).getByRole("button", { name: "Close" }),
        ),
    },
  ];

  it.each(ways)("asks once on $name", async ({ phone, close }) => {
    if (phone) {
      installPhoneViewport(390);
      onTestFinished(restorePhoneViewport);
    }
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = await openDirty(server);

    await close(user);

    const asked = await screen.findByRole("dialog", { name: QUESTION });
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(2);
    for (const name of ["Cancel", "Discard", "Save"]) {
      expect(within(asked).getByRole("button", { name })).not.toBeNull();
    }
    await user.click(within(asked).getByRole("button", { name: "Cancel" }));
    expect(question()).toBeNull();
    expect(nameField().value).toBe("Release Bot");
    expect(open()).toBe(true);
  });

  it("closes on Discard and sends nothing", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = await openDirty(server);
    await user.keyboard("{Escape}");

    await user.click(await screen.findByRole("button", { name: "Discard" }));

    expect(open()).toBe(false);
    expect(host.renames).toEqual([]);
  });

  it("sends on Save and closes", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = await openDirty(server);
    await user.keyboard("{Escape}");
    const asked = await screen.findByRole("dialog", { name: QUESTION });

    await user.click(within(asked).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(open()).toBe(false));
    expect(host.renames).toEqual(["Release Bot"]);
  });

  it("drops the question and shows Profile when a Profile field does not land", async () => {
    host.appearanceUpdated = false;
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = setupConnectorUser();
    openDialogAtTab(server, OWNER_ID, false, "profile");
    await readsAnswered(server);
    await pickOtherColour(user);
    await user.click(tab("Channels"));
    await user.keyboard("{Escape}");
    const asked = await screen.findByRole("dialog", { name: QUESTION });

    await user.click(within(asked).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(question()).toBeNull());
    expect(selected("Profile")).toBe(true);
    expect(
      screen.getByText("Couldn't save Mascot. Save again to retry."),
    ).not.toBeNull();
    expect(open()).toBe(true);
  });

  async function holdTriggerChange(server: Server): Promise<UserEvent> {
    const user = setupConnectorUser();
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    await user.click(await screen.findByRole("button", { name: /^Edit / }));
    fireEvent.change(triggerInput("bot-trigger-param-g1-push-branch"), {
      target: { value: "release" },
    });
    await user.click(tab("Profile"));
    await user.keyboard("{Escape}");
    return user;
  }

  function triggerServer(): Server {
    return createServer({
      channels: [ENABLED_SLACK],
      bindings: [G1_ROW],
      descriptors: [GITHUB_DESCRIPTOR],
      options: [{ key: "repo:1", label: "Repo One" }],
    });
  }

  it("asks for a held change to a trigger, and Save there sends it", async () => {
    const server = triggerServer();
    const user = await holdTriggerChange(server);
    const asked = await screen.findByRole("dialog", { name: QUESTION });
    expect(opsOf(server, "bindings.update")).toEqual([]);

    await user.click(within(asked).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(open()).toBe(false));
    expect(opsOf(server, "bindings.update")).toMatchObject([
      {
        binding: {
          id: "g1",
          triggers: [{ kind: "push", parameters: { branch: "release" } }],
        },
      },
    ]);
  });

  it("stays on Triggers when the held trigger change does not land", async () => {
    const server = triggerServer();
    server.state.bindingUpdateFailure = { kind: "unavailable" };
    const user = await holdTriggerChange(server);
    const asked = await screen.findByRole("dialog", { name: QUESTION });

    await user.click(within(asked).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(question()).toBeNull());
    expect(selected("Triggers")).toBe(true);
    expect(screen.getByText("Couldn't save")).not.toBeNull();
    expect(open()).toBe(true);
  });

  it("closes without asking when nothing is unsaved", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = setupConnectorUser();
    openDialogAtTab(server, OWNER_ID, false, "profile");
    await readsAnswered(server);

    await user.keyboard("{Escape}");

    expect(open()).toBe(false);
    expect(question()).toBeNull();
  });
});

function pressX(user: UserEvent): Promise<void> {
  return user.click(
    within(windowDialog()).getByRole("button", { name: "Close" }),
  );
}

/** A write under way that the test lets through. */
interface HeldWrite {
  readonly user: UserEvent;
  readonly release: () => void;
}

describe("X while a write is being sent", () => {
  const writes: ReadonlyArray<{
    readonly name: string;
    readonly failsOn: "Profile" | "Channels" | "Triggers";
    readonly line: string;
    readonly send: (fails: boolean) => Promise<HeldWrite>;
  }> = [
    {
      name: "a Profile Save",
      failsOn: "Profile",
      line: "Couldn't save Mascot. Save again to retry.",
      send: async (fails) => {
        const gate = deferred();
        host.appearanceGate = gate.promise;
        host.appearanceUpdated = !fails;
        const server = createServer({ channels: [ENABLED_SLACK] });
        const user = setupConnectorUser();
        openDialogAtTab(server, OWNER_ID, false, "profile");
        await readsAnswered(server);
        await pickOtherColour(user);
        await user.click(saveButton());
        await user.click(tab("Channels"));
        return { user, release: gate.resolve };
      },
    },
    {
      name: "a Channels change",
      failsOn: "Channels",
      line: "Couldn't save Channels.",
      send: async (fails) => {
        const gate = deferred();
        const server = createServer({
          channels: [ENABLED_SLACK],
          channelUpdateGate: gate.promise,
          channelUpdateFailure: fails ? { kind: "unavailable" } : null,
        });
        const user = setupConnectorUser();
        openDialogAtTab(server, OWNER_ID, false, "channels");
        await user.click(await screen.findByRole("switch", { name: "Slack" }));
        await waitFor(() =>
          expect(opsOf(server, "channels.update")).toHaveLength(1),
        );
        await user.click(tab("Profile"));
        return { user, release: gate.resolve };
      },
    },
    {
      name: "Save on Triggers",
      failsOn: "Triggers",
      line: "Couldn't save",
      send: async (fails) => {
        const gate = deferred();
        const server = createServer({
          channels: [DISABLED_SLACK],
          bindings: [],
          descriptors: [GITHUB_DESCRIPTOR],
          options: [{ key: "repo:1", label: "Repo One" }],
          bindingCreateGate: gate.promise,
          bindingCreateFailure: fails ? { kind: "unavailable" } : null,
        });
        const user = setupConnectorUser();
        openDialogAtTab(server, OWNER_ID, false, "triggers");
        const form = await openService("GitHub (acme-org)");
        const scope = await within(form).findByTestId(
          "bot-trigger-scope-github",
        );
        await waitFor(() => expect(scope.textContent).toBe("Repo One"));
        await user.click(within(form).getByRole("checkbox", { name: "Push" }));
        fireEvent.change(
          within(form).getByRole("textbox", { name: "Branch" }),
          {
            target: { value: "release" },
          },
        );
        await user.click(within(form).getByRole("button", { name: /^Save/ }));
        await waitFor(() =>
          expect(opsOf(server, "bindings.create")).toHaveLength(1),
        );
        await user.click(tab("Profile"));
        return { user, release: gate.resolve };
      },
    },
  ];

  it.each(writes)(
    "waits for $name, then closes, or shows its tab and the line",
    async ({ send, failsOn, line }) => {
      for (const fails of [false, true]) {
        const { user, release } = await send(fails);

        await pressX(user);
        expect(open()).toBe(true);
        expect(question()).toBeNull();
        release();

        if (fails) {
          await waitFor(() => expect(selected(failsOn)).toBe(true));
          expect(screen.getByText(line)).not.toBeNull();
          expect(open()).toBe(true);
          expect(question()).toBeNull();
        } else {
          await waitFor(() => expect(open()).toBe(false));
        }
      }
    },
  );

  it("sends a pause at the press, so X after it only waits for the Profile Save", async () => {
    const gate = deferred();
    host.appearanceGate = gate.promise;
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [G1_ROW],
      descriptors: [GITHUB_DESCRIPTOR],
      options: [{ key: "repo:1", label: "Repo One" }],
      supportsPause: true,
    });
    const user = setupConnectorUser();
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    await user.click(
      await screen.findByRole("switch", { name: /^GitHub \(acme-org\), / }),
    );
    await waitFor(() =>
      expect(opsOf(server, "bindings.state")).toHaveLength(1),
    );
    await user.click(tab("Profile"));
    await pickOtherColour(user);
    await user.click(saveButton());

    await pressX(user);
    expect(question()).toBeNull();
    gate.resolve();

    await waitFor(() => expect(open()).toBe(false));
    expect(question()).toBeNull();
    expect(opsOf(server, "bindings.state")).toHaveLength(1);
  });
});

describe("a new trigger with an event ticked and no place", () => {
  it("is asked about on X; Save shows it and sends nothing, Discard closes", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [],
      descriptors: [GITHUB_DESCRIPTOR],
      options: [
        { key: "repo:1", label: "Repo One" },
        { key: "repo:2", label: "Repo Two" },
      ],
    });
    const user = setupConnectorUser();
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const form = await openService("GitHub (acme-org)");
    await user.click(
      await within(form).findByRole("checkbox", { name: "Push" }),
    );
    await user.click(tab("Profile"));

    await pressX(user);
    const asked = await screen.findByRole("dialog", { name: QUESTION });
    await user.click(within(asked).getByRole("button", { name: "Save" }));

    expect(question()).toBeNull();
    expect(selected("Triggers")).toBe(true);
    expect(open()).toBe(true);
    expect(opsOf(server, "bindings.create")).toEqual([]);

    await pressX(user);
    await user.click(await screen.findByRole("button", { name: "Discard" }));

    expect(open()).toBe(false);
    expect(opsOf(server, "bindings.create")).toEqual([]);
  });
});
