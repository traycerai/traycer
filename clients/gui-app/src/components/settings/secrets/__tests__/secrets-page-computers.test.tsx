import {
  SECRET_1_ID,
  SECRET_2_ID,
  SECRET_EXTRA_ID,
  LIST_KEY,
  accessReads,
  environmentRow,
  makeSecret,
  mountSecretsPage,
  pollList,
  rowOf,
  settled,
  teamSource,
  toListRow,
  type HarnessState,
  type MountedPage,
} from "./secrets-page-environment-test-support";
import {
  fireEvent,
  screen,
  waitFor,
  within,
  type BoundFunctions,
  type queries,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  authnAnswer,
  personalPoolSource,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { openRowMenuAction } from "@/components/settings/secrets/__tests__/secret-row-test-support";

const PERSONAL_TODAY =
  "Stored encrypted in Traycer's cloud. Sandboxes use it without seeing it.";
const PERSONAL_ON = `${PERSONAL_TODAY} Programs on your computers can read it.`;
/** For one not saved yet: the server keeps some names from computers. */
const PERSONAL_NEW = `${PERSONAL_TODAY} Programs on your computers can read it, unless its name changes how programs run or where they send requests.`;
const TEAM_STORED =
  "Stored encrypted in Traycer's cloud. Acme's sandboxes and connected services use it without seeing it";
const TEAM_TODAY = `${TEAM_STORED}; no computer receives the value.`;
const TEAM_ON = `${TEAM_STORED}. Anyone who can run work on one of its computers can read it.`;
const TEAM_NEW = `${TEAM_STORED}. Anyone who can run work on one of its computers can read it, unless its name changes how programs run or where they send requests.`;
const TEAM_UNKNOWN = `${TEAM_STORED}.`;
const REMOVE_ON =
  "Computers stop getting it. A program already running may still have it, so also replace it at the service it belongs to.";
const STUDIO = { hostId: "host-1", name: "studio", current: true };
const BUILD_BOX = { hostId: "host-2", name: "build-box", current: true };

/** STRIPE_KEY goes to computers, SHELL_PATH and OLD_LOGIN stay on sandboxes. */
const SECRETS = [
  makeSecret({ secretId: SECRET_1_ID, name: "STRIPE_KEY" }),
  makeSecret({ secretId: SECRET_2_ID, name: "SHELL_PATH" }),
  makeSecret({ secretId: SECRET_EXTRA_ID, name: "OLD_LOGIN" }),
];

function answerComputers(state: HarnessState): void {
  state.computers = new Map([
    [
      "STRIPE_KEY",
      {
        computerRelease: "released",
        receivedByComputers: [
          STUDIO,
          BUILD_BOX,
          { hostId: "host-3", name: null, current: true },
          { hostId: "host-4", name: "old-laptop", current: false },
        ],
      },
    ],
    [
      "SHELL_PATH",
      { computerRelease: "reserved_name", receivedByComputers: [] },
    ],
    [
      "OLD_LOGIN",
      { computerRelease: "login_in_parts", receivedByComputers: [] },
    ],
  ]);
}

type Form = "environment" | "released";

/** `on` undefined is a server from before the switch. */
function mount(input: {
  readonly form: Form;
  readonly on: boolean | undefined;
  readonly team: boolean;
}): MountedPage {
  return mountSecretsPage({
    source: input.team ? teamSource("editor") : personalPoolSource(),
    teamName: input.team ? "Acme" : undefined,
    secrets: SECRETS,
    capabilities: {
      environmentSecretsWrite: input.form === "environment",
      bulkRemove: { max: 100 },
      ...(input.on === undefined
        ? {}
        : { environmentSecretsReachComputers: input.on }),
    },
    // The server decides by its switch: these never show while it is off.
    setup: answerComputers,
  });
}

function releasedRow(name: string): BoundFunctions<typeof queries> {
  const row = screen
    .getAllByTestId("secret-row")
    .find((entry) => entry.getAttribute("data-secret-name") === name);
  if (row === undefined) throw new Error(`No row for ${name}`);
  return within(row);
}

async function releasedPage(page: MountedPage): Promise<void> {
  await screen.findAllByTestId("secret-row");
  await settled(page.harness);
}

async function environmentPage(page: MountedPage): Promise<void> {
  await environmentRow("STRIPE_KEY");
  await settled(page.harness);
}

async function openAddForm(user: UserEvent, kind: string): Promise<string> {
  await user.click(screen.getByTestId("secrets-add"));
  await user.click(await screen.findByTestId(`secret-kind-option-${kind}`));
  return screen.getByTestId("secret-custody-sentence").textContent;
}

function texts(testId: string): readonly string[] {
  return screen.queryAllByTestId(testId).map((entry) => entry.textContent);
}

/** Every word this page can say about computers. */
function saysNothingOfComputers(): void {
  expect(document.body.textContent).not.toMatch(/computer|Sandboxes only/i);
}

describe.each([
  { server: "the switch is off", on: false },
  { server: "the server is from before the switch", on: undefined },
])("while $server", ({ on }) => {
  it("shows the environment form as before: rows, Add, Replace and Remove", async () => {
    const user = userEvent.setup();
    const page = mount({ form: "environment", on, team: true });
    await environmentPage(page);
    expect(
      screen.getByText(
        "Values and logins Acme's agents use, on its sandboxes without being seen.",
      ),
    ).toBeTruthy();
    for (const name of ["STRIPE_KEY", "SHELL_PATH"]) {
      await user.click(within(rowOf(name)).getByTestId("secret-row-name"));
      saysNothingOfComputers();
    }

    await openRowMenuAction(user, rowOf("STRIPE_KEY"), "secret-row-replace");
    await screen.findByTestId("secret-row-replace-form");
    saysNothingOfComputers();
    await user.click(screen.getByTestId("secret-editor-cancel"));

    await openRowMenuAction(user, rowOf("STRIPE_KEY"), "secret-row-remove");
    await screen.findByTestId("secret-inline-delete-panel");
    saysNothingOfComputers();
    await user.click(screen.getByTestId("secret-remove-cancel"));

    await user.click(screen.getByTestId("secrets-add"));
    await screen.findByTestId("secret-inline-editor");
    saysNothingOfComputers();
  });

  it("shows the released form's own sentences, and asks nothing more for them", async () => {
    const user = userEvent.setup();
    const page = mount({ form: "released", on, team: true });
    await releasedPage(page);
    saysNothingOfComputers();
    expect(accessReads(page.harness)).toBe(0);

    fireEvent.click(
      releasedRow("STRIPE_KEY").getByRole("button", { name: "Details" }),
    );
    const steps = await screen.findByTestId("secret-recovery");
    expect(steps.textContent).toContain(
      "Remove it first: every sandbox stops using the old value.",
    );
    saysNothingOfComputers();
    await user.keyboard("{Escape}");

    await user.click(
      releasedRow("STRIPE_KEY").getByTestId("secret-row-remove"),
    );
    await screen.findByRole("heading", { name: "Remove STRIPE_KEY?" });
    saysNothingOfComputers();
    await user.keyboard("{Escape}");

    await user.click(
      releasedRow("STRIPE_KEY").getByTestId("secret-row-replace"),
    );
    expect(
      (await screen.findByTestId("secret-replace-custody")).textContent,
    ).toBe(TEAM_TODAY);
    await user.keyboard("{Escape}");

    expect(await openAddForm(user, "api_key")).toBe(TEAM_TODAY);
  });
});

describe("the environment form once computers get secrets", () => {
  it.each([
    { team: false, custody: PERSONAL_ON, added: PERSONAL_NEW },
    { team: true, custody: TEAM_ON, added: TEAM_NEW },
  ])(
    "says under Add's and Replace's value who can read it (team $team)",
    async ({ team, custody, added }) => {
      const user = userEvent.setup();
      const page = mount({ form: "environment", on: true, team });
      await environmentPage(page);
      expect(texts("secrets-cursor-line")).toEqual([
        "On a computer, a Cursor agent can use a secret only in commands it runs with Traycer's shell.",
      ]);

      await openRowMenuAction(user, rowOf("STRIPE_KEY"), "secret-row-replace");
      await screen.findByTestId("secret-row-replace-form");
      expect(texts("secret-computers-custody")).toEqual([custody]);
      await user.click(screen.getByTestId("secret-editor-cancel"));

      // It stays on sandboxes, so its Replace says what it said before.
      await openRowMenuAction(user, rowOf("SHELL_PATH"), "secret-row-replace");
      await screen.findByTestId("secret-row-replace-form");
      expect(texts("secret-computers-custody")).toEqual([]);
      await user.click(screen.getByTestId("secret-editor-cancel"));

      await user.click(screen.getByTestId("secrets-add"));
      await screen.findByTestId("secret-inline-editor");
      expect(texts("secret-computers-custody")).toEqual([added]);
    },
  );

  it("names computers in the team's description", async () => {
    const page = mount({ form: "environment", on: true, team: true });
    await environmentPage(page);
    expect(
      screen.getByText(
        "Values and logins Acme's agents use on its sandboxes and computers.",
      ),
    ).toBeTruthy();
  });

  it.each([
    {
      on: true,
      text: "Values and logins your agents use on sandboxes and computers.",
    },
    { on: false, text: "Values and logins your agents use on sandboxes." },
  ])(
    "says where Personal's secrets go while there are none (on $on)",
    async ({ on, text }) => {
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        // The environment form opens Add instead of an empty text.
        capabilities: {
          environmentSecretsWrite: false,
          environmentSecretsReachComputers: on,
        },
      });
      await waitFor(() => {
        expect(texts("secrets-empty")).toEqual([text]);
      });
    },
  );

  it("says in an opened row why a secret stays on sandboxes", async () => {
    const user = userEvent.setup();
    const page = mount({ form: "environment", on: true, team: false });
    await environmentPage(page);
    for (const { name, line } of [
      {
        name: "SHELL_PATH",
        line: [
          "Sandboxes only: this name changes how programs run or where they send requests.",
        ],
      },
      {
        name: "OLD_LOGIN",
        line: [
          "Sandboxes only: a login saved in parts. Save it again as one address to use it on computers.",
        ],
      },
      { name: "STRIPE_KEY", line: [] },
    ]) {
      const opener = within(rowOf(name)).getByTestId("secret-row-name");
      await user.click(opener);
      expect(texts("secret-row-sandboxes-only")).toEqual(line);
      await user.click(opener);
    }
  });

  it("closes an opened row once its reason is gone, also when the reason comes back", async () => {
    const user = userEvent.setup();
    // A key with no address and no connector says nothing else when opened.
    const page = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeSecret({
          secretId: SECRET_2_ID,
          name: "SHELL_PATH",
          accessMode: "fixed",
        }),
      ],
      capabilities: { environmentSecretsReachComputers: true },
      setup: answerComputers,
    });
    await waitFor(() => {
      expect(rowOf("SHELL_PATH").getAttribute("data-secret-mode")).toBe(
        "fixed",
      );
    });
    await settled(page.harness);
    const opener = (): HTMLElement =>
      within(rowOf("SHELL_PATH")).getByTestId("secret-row-name");
    await user.click(opener());
    expect(texts("secret-row-sandboxes-only")).toHaveLength(1);
    expect(opener().getAttribute("aria-expanded")).toBe("true");

    page.state.computers.set("SHELL_PATH", {
      computerRelease: "released",
      receivedByComputers: [],
    });
    await pollList(page.harness);

    await waitFor(() => {
      expect(texts("secret-row-sandboxes-only")).toEqual([]);
    });
    expect(opener().hasAttribute("disabled")).toBe(true);
    expect(texts("secret-row-expanded")).toEqual([]);

    page.state.computers.set("SHELL_PATH", {
      computerRelease: "reserved_name",
      receivedByComputers: [],
    });
    await pollList(page.harness);

    await waitFor(() => {
      expect(opener().hasAttribute("disabled")).toBe(false);
    });
    expect(opener().getAttribute("aria-expanded")).toBe("false");
    expect(texts("secret-row-expanded")).toEqual([]);
  });

  it("says on Remove what it doesn't reach, and which computers have the value", async () => {
    const user = userEvent.setup();
    const page = mount({ form: "environment", on: true, team: false });
    await environmentPage(page);
    await openRowMenuAction(user, rowOf("STRIPE_KEY"), "secret-row-remove");
    await screen.findByTestId("secret-inline-delete-panel");
    expect(texts("secret-remove-computers")).toEqual([
      REMOVE_ON,
      "3 computers have received this value: studio, build-box and 1 other.",
      "1 computer has received only an earlier value: old-laptop.",
    ]);
    await user.click(screen.getByTestId("secret-remove-cancel"));

    await openRowMenuAction(user, rowOf("SHELL_PATH"), "secret-row-remove");
    await screen.findByTestId("secret-inline-delete-panel");
    expect(texts("secret-remove-computers")).toEqual([]);
  });

  it("says the same over several secrets, each computer named once", async () => {
    const user = userEvent.setup();
    const page = mountSecretsPage({
      source: personalPoolSource(),
      secrets: SECRETS,
      capabilities: {
        bulkRemove: { max: 100 },
        environmentSecretsReachComputers: true,
      },
      setup: (state) => {
        state.computers.set("SHELL_PATH", {
          computerRelease: "released",
          receivedByComputers: [STUDIO],
        });
        state.computers.set("STRIPE_KEY", {
          computerRelease: "released",
          receivedByComputers: [STUDIO, BUILD_BOX],
        });
      },
    });
    await environmentPage(page);
    for (const name of ["STRIPE_KEY", "SHELL_PATH"]) {
      await user.click(within(rowOf(name)).getByRole("checkbox"));
    }
    await user.click(screen.getByTestId("secrets-selection-remove"));
    await screen.findByRole("heading", { name: "Remove 2 secrets?" });
    expect(texts("secrets-remove-computers")).toEqual([
      "Computers stop getting them. A program already running may still have one, so also replace each at the service it belongs to.",
      "2 computers have received a value of at least one of these: studio and build-box.",
    ]);
  });
});

describe("the released form once computers get secrets", () => {
  it("says who can read a new key, and keeps today's words for a login saved in parts", async () => {
    const user = userEvent.setup();
    const page = mount({ form: "released", on: true, team: true });
    await releasedPage(page);
    expect(await openAddForm(user, "api_key")).toBe(TEAM_NEW);
    await user.click(screen.getByRole("button", { name: "Back" }));
    await user.click(await screen.findByTestId("secret-kind-option-database"));
    expect(texts("secret-custody-sentence")).toEqual([TEAM_TODAY]);
  });

  it("goes by the list's answer on a row, its Replace, its Remove and the leak steps", async () => {
    const user = userEvent.setup();
    const page = mount({ form: "released", on: true, team: true });
    await releasedPage(page);
    expect(
      (
        await releasedRow("SHELL_PATH").findByTestId(
          "secret-row-sandboxes-only",
        )
      ).textContent,
    ).toBe(
      "Sandboxes only: this name changes how programs run or where they send requests.",
    );
    expect(
      releasedRow("STRIPE_KEY").queryByTestId("secret-row-sandboxes-only"),
    ).toBeNull();

    for (const { name, custody } of [
      { name: "STRIPE_KEY", custody: TEAM_ON },
      { name: "SHELL_PATH", custody: TEAM_TODAY },
    ]) {
      await user.click(releasedRow(name).getByTestId("secret-row-replace"));
      expect(
        (await screen.findByTestId("secret-replace-custody")).textContent,
      ).toBe(custody);
      await user.keyboard("{Escape}");
    }

    await user.click(
      releasedRow("STRIPE_KEY").getByTestId("secret-row-remove"),
    );
    await screen.findByRole("heading", { name: "Remove STRIPE_KEY?" });
    const received = [
      "3 computers have received this value: studio, build-box and 1 other.",
      "1 computer has received only an earlier value: old-laptop.",
    ];
    expect(texts("secret-remove-computers")).toEqual([REMOVE_ON, ...received]);
    await user.keyboard("{Escape}");

    fireEvent.click(
      releasedRow("STRIPE_KEY").getByRole("button", { name: "Details" }),
    );
    const steps = await screen.findByTestId("secret-recovery");
    expect(steps.textContent).toContain(
      "Remove it first: sandboxes stop using the old value and computers stop getting it.",
    );
    expect(texts("secret-received-by")).toEqual(received);
  });

  it("leaves out that no computer gets a value while the list doesn't say", async () => {
    const user = userEvent.setup();
    const page = mountSecretsPage({
      source: teamSource("editor"),
      teamName: "Acme",
      secrets: SECRETS,
      capabilities: {
        environmentSecretsWrite: false,
        environmentSecretsReachComputers: true,
      },
    });
    await releasedPage(page);
    await user.click(
      releasedRow("STRIPE_KEY").getByTestId("secret-row-replace"),
    );
    expect(
      (await screen.findByTestId("secret-replace-custody")).textContent,
    ).toBe(TEAM_UNKNOWN);
  });
});

it("reads a reason it doesn't know as staying on sandboxes, without one", async () => {
  const user = userEvent.setup();
  const secrets = SECRETS.slice(0, 1).map((secret) => ({
    ...toListRow(secret, true),
    computerRelease: "a_later_reason",
  }));
  const page = mountSecretsPage({
    source: personalPoolSource(),
    secrets: SECRETS,
    capabilities: { environmentSecretsReachComputers: true },
    seed: (harness) => {
      harness.cloudResponses.set(LIST_KEY, () =>
        authnAnswer(200, { secrets, removed: [] }),
      );
    },
  });
  await environmentPage(page);
  await user.click(within(rowOf("STRIPE_KEY")).getByTestId("secret-row-name"));
  expect(texts("secret-row-sandboxes-only")).toEqual(["Sandboxes only."]);
});
