import {
  BASE_PATH,
  CREATE_KEY,
  DESTROY,
  REQUEST_LIMIT_MS,
  SECRET_1_ID,
  SECRET_2_ID,
  SECRET_NEW_ID,
  TYPED_SECRET,
  VERSION_1_ID,
  VERSION_2_ID,
  type HarnessState,
  type MountedPage,
  advance,
  asInput,
  cachedText,
  createRoleStore,
  environmentRow,
  holdClock,
  holdLists,
  host,
  liveNames,
  loseAdd,
  loseAnswer,
  loseRemove,
  makeSecret,
  mountSecretsPage,
  pollList,
  removedKey,
  rowOf,
  secretRequests,
  servingComputer,
  setRoleUnknown,
  settled,
  typeNameAndValue,
} from "./secrets-page-environment-test-support";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  authnAnswer,
  personalPoolSource,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { openRowMenuAction } from "@/components/settings/secrets/__tests__/secret-row-test-support";

const STRIPE = makeSecret({ name: "STRIPE_KEY" });
const OTHER = makeSecret({ secretId: SECRET_2_ID, name: "OTHER_KEY" });
const FRESH = makeSecret({
  secretId: SECRET_NEW_ID,
  name: "FRESH_KEY",
  versionId: VERSION_2_ID,
});
const OTHER_DESTROY = `POST ${BASE_PATH}/${SECRET_2_ID}/versions/${VERSION_1_ID}/destroy`;
const STRIPE_DESTROY = DESTROY.replace("POST ", `POST ${BASE_PATH}`);
const REMOVE_UNCONFIRMED =
  "Couldn't confirm STRIPE_KEY was removed. Try again.";
const ADD_UNCONFIRMED = "Couldn't confirm FRESH_KEY was saved. Try again.";

describe("a Remove whose answer is lost", () => {
  const destroys = (harness: TeamPageHarness): string[] =>
    secretRequests(harness).filter((request) => request === DESTROY);

  it.each([
    {
      list: "no longer names the key",
      change: (state: HarnessState) => {
        state.secrets = [];
      },
      removedGroup: false,
    },
    {
      list: "has the key among the removed ones",
      change: (state: HarnessState) => {
        state.secrets = [];
        state.removed = [
          removedKey(SECRET_1_ID, "STRIPE_KEY", [
            host("dev-box", "requested", false),
          ]),
        ];
      },
      removedGroup: true,
    },
  ])(
    "closes the panel when the list $list",
    async ({ change, removedGroup }) => {
      const { harness } = await loseRemove(change);

      expect(screen.queryByTestId("secret-inline-delete-panel")).toBeNull();
      expect(screen.queryByTestId("secret-environment-row")).toBeNull();
      expect(screen.queryByTestId("secrets-removed-disclosure") !== null).toBe(
        removedGroup,
      );
      expect(destroys(harness)).toHaveLength(1);
    },
  );

  it.each([
    { list: "still names the key", change: () => undefined },
    {
      list: "can't be read",
      change: (state: HarnessState) => {
        state.plainListFailing = true;
      },
    },
  ])(
    "keeps the panel, saying it couldn't confirm, when the list $list",
    async ({ change }) => {
      const { harness } = await loseRemove(change);

      expect(screen.getByTestId("secret-remove-error").textContent).toBe(
        REMOVE_UNCONFIRMED,
      );
      expect(screen.getByTestId("secret-inline-delete-panel")).toBeTruthy();
      expect(destroys(harness)).toHaveLength(1);
    },
  );
});

describe("an Add whose answer is lost", () => {
  const creates = (harness: TeamPageHarness): string[] =>
    secretRequests(harness).filter((request) => request === "POST /values");

  it("closes as saved and draws the row when the list names the key", async () => {
    const { harness } = await loseAdd([], (state) => {
      state.secrets = [FRESH];
    });

    expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
    expect(rowOf("FRESH_KEY")).toBeTruthy();
    expect(creates(harness)).toHaveLength(1);
  });

  it.each([
    { list: "doesn't name the key", listedBefore: [] },
    { list: "named the key before the press", listedBefore: [FRESH] },
  ])(
    "keeps the form, saying it couldn't confirm, when the list $list",
    async ({ listedBefore }) => {
      const { harness } = await loseAdd(listedBefore, () => undefined);

      const editor = screen.getByTestId("secrets-inline-add");
      expect(
        within(editor).getByTestId("secret-editor-problem").textContent,
      ).toContain(ADD_UNCONFIRMED);
      expect(creates(harness)).toHaveLength(1);
    },
  );

  it("keeps the typed value out of every cache while it can't be confirmed", async () => {
    const { harness } = await loseAdd([], () => undefined);

    const cached = cachedText(harness);
    expect(cached).toContain("FRESH_KEY");
    expect(cached).not.toContain(TYPED_SECRET);
  });
});

/** Draws STRIPE_KEY and OTHER_KEY, each with its Remove panel open. */
async function openBothRemoves(): Promise<
  MountedPage & { readonly confirms: readonly HTMLElement[] }
> {
  const user = userEvent.setup();
  const mounted = mountSecretsPage({
    source: personalPoolSource(),
    secrets: [STRIPE, OTHER],
  });
  for (const name of ["STRIPE_KEY", "OTHER_KEY"]) {
    await openRowMenuAction(
      user,
      await environmentRow(name),
      "secret-row-remove",
    );
  }
  await settled(mounted.harness);
  return {
    ...mounted,
    confirms: screen.getAllByTestId("secret-remove-confirm"),
  };
}

/** Opens Add with FRESH_KEY and a value typed, not yet sent. */
async function typeAdd(user: UserEvent): Promise<HTMLElement> {
  await user.click(await screen.findByTestId("secrets-add"));
  const editor = screen.getByTestId("secrets-inline-add");
  await typeNameAndValue(user, editor, "FRESH_KEY");
  return editor;
}

/** Presses on a held clock, with the page's own poll of the list running on it. */
async function pressWhilePolling(
  harness: TeamPageHarness,
  press: () => void,
): Promise<void> {
  // The list is polled only while the window has focus.
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  onTestFinished(() => {
    focus.mockRestore();
  });
  holdClock();
  press();
  await advance(2_000);
  await act(() => pollList(harness));
}

/**
 * Past a press whose answer is already lost: the page polls while the settling
 * read is held, and `change` is what only the poll sees. Returns the two held
 * reads' releases, the settling one first.
 */
async function overtakeSettlingRead(
  harness: TeamPageHarness,
  press: () => void,
  change: () => void,
): Promise<Array<() => void>> {
  await pressWhilePolling(harness, press);
  await advance(12_000);
  const held = holdLists(harness);
  await advance(1_000);
  change();
  await advance(2_500);
  expect(held).toHaveLength(2);
  return held;
}

/**
 * Past a press whose answer is already lost: the page polls and sees `change`,
 * then the settling read fails.
 */
async function failSettlingReadAfterPoll(
  { harness, state }: MountedPage,
  press: () => void,
  change: () => void,
): Promise<void> {
  await pressWhilePolling(harness, press);
  change();
  await advance(12_500);
  state.plainListFailing = true;
  await advance(1_000);
}

/** The reads of the page's list sent after the first create. */
function listReadsAfterCreate(harness: TeamPageHarness): string[] {
  const requests = secretRequests(harness);
  return requests
    .slice(requests.indexOf("POST /values") + 1)
    .filter(
      (request) =>
        request.startsWith("GET ?") && !request.includes("include=access"),
    );
}

async function release(answer: () => void): Promise<void> {
  answer();
  await advance(0);
}

describe("lost answers beside other reads of the list", () => {
  it("keeps an accepted Remove's key gone when another Remove's settling read answers first", async () => {
    const { harness, confirms } = await openBothRemoves();
    loseAnswer(harness, STRIPE_DESTROY, () => undefined);
    holdClock();
    fireEvent.click(confirms[0]);
    await advance(100);
    const held = holdLists(harness);
    await advance(REQUEST_LIMIT_MS);
    expect(held).toHaveLength(1);
    fireEvent.click(confirms[1]);
    await advance(0);
    expect(held).toHaveLength(2);

    await release(held[0]);
    await release(held[1]);

    expect(liveNames()).toEqual(["STRIPE_KEY"]);
    expect(screen.getByTestId("secret-remove-error").textContent).toBe(
      REMOVE_UNCONFIRMED,
    );
  });

  it("closes a lost Remove on a poll that answered first, and doesn't bring the key back", async () => {
    const user = userEvent.setup();
    const { harness, state } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [STRIPE, OTHER],
    });
    await openRowMenuAction(
      user,
      await environmentRow("STRIPE_KEY"),
      "secret-row-remove",
    );
    const confirm = await screen.findByTestId("secret-remove-confirm");
    await settled(harness);
    loseAnswer(harness, STRIPE_DESTROY, () => undefined);

    const [settling, poll] = await overtakeSettlingRead(
      harness,
      () => fireEvent.click(confirm),
      () => {
        state.secrets = [OTHER];
        state.removed = [
          removedKey(SECRET_1_ID, "STRIPE_KEY", [
            host("dev-box", "requested", false),
          ]),
        ];
      },
    );
    await release(poll);
    await release(settling);

    expect(liveNames()).toEqual(["OTHER_KEY"]);
    expect(screen.queryByTestId("secret-inline-delete-panel")).toBeNull();
    expect(screen.queryByTestId("secret-remove-error")).toBeNull();
  });

  it("closes a lost Add as saved on a poll that answered first, and keeps its row", async () => {
    const user = userEvent.setup();
    const { harness, state } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [OTHER],
    });
    await environmentRow("OTHER_KEY");
    const editor = await typeAdd(user);
    await settled(harness);
    loseAnswer(harness, CREATE_KEY, () => undefined);

    const [settling, poll] = await overtakeSettlingRead(
      harness,
      () => fireEvent.click(within(editor).getByTestId("secret-editor-submit")),
      () => {
        state.secrets = [OTHER, FRESH];
      },
    );
    await release(poll);
    await release(settling);

    expect(liveNames()).toEqual(["OTHER_KEY", "FRESH_KEY"]);
    expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
  });

  it("closes both of two lost Removes when the later settling read answers first", async () => {
    const { harness, state, confirms } = await openBothRemoves();
    loseAnswer(harness, STRIPE_DESTROY, () => {
      state.secrets = [OTHER];
    });
    loseAnswer(harness, OTHER_DESTROY, () => undefined);
    holdClock();
    fireEvent.click(confirms[0]);
    await advance(1_000);
    fireEvent.click(confirms[1]);
    const held = holdLists(harness);
    // STRIPE_KEY's settling read, asked while OTHER_KEY is still listed.
    await advance(REQUEST_LIMIT_MS - 1_000);
    state.secrets = [];
    await advance(1_000);
    expect(held).toHaveLength(2);

    await release(held[1]);
    await release(held[0]);

    expect(liveNames()).toEqual([]);
    expect(screen.queryByTestId("secret-inline-delete-panel")).toBeNull();
    expect(
      secretRequests(harness).filter((request) => request.endsWith("/destroy")),
    ).toEqual([DESTROY, OTHER_DESTROY.replace(BASE_PATH, "")]);
  });
});

describe("a lost answer whose settling read fails", () => {
  it("closes Add as saved on the key a poll already drew", async () => {
    const user = userEvent.setup();
    const mounted = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [OTHER],
    });
    const { harness, state } = mounted;
    await environmentRow("OTHER_KEY");
    const editor = await typeAdd(user);
    await settled(harness);
    loseAnswer(harness, CREATE_KEY, () => undefined);

    await failSettlingReadAfterPoll(
      mounted,
      () => fireEvent.click(within(editor).getByTestId("secret-editor-submit")),
      () => {
        state.secrets = [OTHER, FRESH];
      },
    );

    expect(liveNames()).toEqual(["OTHER_KEY", "FRESH_KEY"]);
    expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
  });

  it("keeps the form and asks for the list once more when no poll drew the key", async () => {
    const { harness } = await loseAdd([], (state) => {
      state.plainListFailing = true;
    });

    expect(
      within(screen.getByTestId("secrets-inline-add")).getByTestId(
        "secret-editor-problem",
      ).textContent,
    ).toContain(ADD_UNCONFIRMED);
    // The settling read, then the one that follows its failure.
    expect(listReadsAfterCreate(harness)).toHaveLength(2);
  });

  it("still tells the computers of a Remove a poll already showed", async () => {
    servingComputer.serves = true;
    const user = userEvent.setup();
    const mounted = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [STRIPE, OTHER],
    });
    const { harness, state } = mounted;
    await openRowMenuAction(
      user,
      await environmentRow("STRIPE_KEY"),
      "secret-row-remove",
    );
    const confirm = await screen.findByTestId("secret-remove-confirm");
    await settled(harness);
    loseAnswer(harness, STRIPE_DESTROY, () => undefined);

    await failSettlingReadAfterPoll(
      mounted,
      () => fireEvent.click(confirm),
      () => {
        state.secrets = [OTHER];
        state.removed = [
          removedKey(SECRET_1_ID, "STRIPE_KEY", [
            host("dev-box", "requested", false),
          ]),
        ];
      },
    );

    expect(liveNames()).toEqual(["OTHER_KEY"]);
    expect(state.readNowReceived).toBe(1);
  });
});

describe("an Add of a name an earlier Add is done with", () => {
  it.each([
    { ended: "was lost and settled as saved", lost: true },
    { ended: "was accepted", lost: false },
  ])(
    "closes as saved on a lost answer, after the first $ended",
    async ({ lost }) => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [OTHER],
      });
      await environmentRow("OTHER_KEY");
      const first = await typeAdd(user);
      await settled(harness);
      const accept = harness.cloudResponses.get(CREATE_KEY);
      if (accept === undefined) throw new Error(`No handler for ${CREATE_KEY}`);
      if (lost) {
        loseAnswer(harness, CREATE_KEY, () => {
          state.secrets = [OTHER, FRESH];
        });
      }
      holdClock();
      fireEvent.click(within(first).getByTestId("secret-editor-submit"));
      await advance(lost ? REQUEST_LIMIT_MS : 100);
      await advance(0);
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      expect(liveNames()).toEqual(["OTHER_KEY", "FRESH_KEY"]);

      // The key is removed, then added again with another value.
      state.secrets = [OTHER];
      await act(() => pollList(harness));
      await advance(0);
      loseAnswer(harness, CREATE_KEY, () => {
        state.secrets = [OTHER, FRESH];
      });
      fireEvent.click(screen.getByTestId("secrets-add"));
      const second = screen.getByTestId("secrets-inline-add");
      fireEvent.change(within(second).getByTestId("secret-editor-name"), {
        target: { value: "FRESH_KEY" },
      });
      fireEvent.change(within(second).getByTestId("secret-editor-value"), {
        target: { value: "sk_live_SECOND_VALUE" },
      });
      fireEvent.click(within(second).getByTestId("secret-editor-submit"));
      await advance(REQUEST_LIMIT_MS);
      await advance(0);

      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      expect(liveNames()).toEqual(["OTHER_KEY", "FRESH_KEY"]);
    },
  );

  it("closes as saved on a lost answer after authn refused the first value", async () => {
    const user = userEvent.setup();
    const { harness, state } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [OTHER],
    });
    await environmentRow("OTHER_KEY");
    const editor = await typeAdd(user);
    await settled(harness);
    harness.cloudResponses.set(CREATE_KEY, () =>
      authnAnswer(403, { code: "forbidden", error: "Forbidden" }),
    );
    holdClock();
    const submit = (): void => {
      fireEvent.click(within(editor).getByTestId("secret-editor-submit"));
    };
    submit();
    await advance(100);
    expect(
      within(editor).getByTestId("secret-editor-problem").textContent,
    ).not.toBe("");

    loseAnswer(harness, CREATE_KEY, () => {
      state.secrets = [OTHER, FRESH];
    });
    fireEvent.change(within(editor).getByTestId("secret-editor-value"), {
      target: { value: "sk_live_SECOND_VALUE" },
    });
    submit();
    await advance(REQUEST_LIMIT_MS);
    await advance(0);

    expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
    expect(liveNames()).toEqual(["OTHER_KEY", "FRESH_KEY"]);
  });
});

describe("an Add sent again after its answer was lost", () => {
  const editorOf = (): HTMLElement => screen.getByTestId("secrets-inline-add");
  const submit = (): void => {
    fireEvent.click(within(editorOf()).getByTestId("secret-editor-submit"));
  };
  const problem = (): string | null =>
    within(editorOf()).getByTestId("secret-editor-problem").textContent;

  it.each([
    {
      changed: "value",
      edit: () => {
        fireEvent.change(
          within(editorOf()).getByTestId("secret-editor-value"),
          { target: { value: "sk_live_SECOND_VALUE" } },
        );
      },
    },
    {
      changed: "domain limits",
      edit: () => {
        fireEvent.click(
          within(editorOf()).getByTestId("secret-editor-limit-domains"),
        );
        fireEvent.change(
          within(editorOf()).getByTestId("secret-access-pattern-input"),
          { target: { value: "api.example.com" } },
        );
      },
    },
  ])(
    "doesn't take the first one landing as this one saved after its $changed changed, and offers Replace at the next press",
    async ({ edit }) => {
      const { harness, state } = await loseAdd([], () => undefined);
      edit();
      submit();
      await advance(100);
      state.secrets = [FRESH];
      await advance(REQUEST_LIMIT_MS);
      await advance(0);

      expect(problem()).toContain(ADD_UNCONFIRMED);

      harness.cloudResponses.set(CREATE_KEY, () =>
        authnAnswer(409, {
          code: "secret_name_taken",
          message: "FRESH_KEY is already in use.",
          accessMode: "environment",
          secretId: SECRET_NEW_ID,
          versionId: VERSION_2_ID,
        }),
      );
      submit();
      await advance(100);
      expect(
        within(editorOf()).getByTestId("secret-editor-replace-instead"),
      ).toBeTruthy();
    },
  );

  it("closes as saved when the same value and limits were sent both times", async () => {
    const { state } = await loseAdd([], () => undefined);
    expect(problem()).toContain(ADD_UNCONFIRMED);
    submit();
    await advance(100);
    state.secrets = [FRESH];
    await advance(REQUEST_LIMIT_MS);
    await advance(0);

    expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
    expect(rowOf("FRESH_KEY")).toBeTruthy();
  });
});

/** authn applies `change` to the requests of `key`, and the answer is dropped. */
function dropAnswer(
  harness: TeamPageHarness,
  key: string,
  change: () => void,
): void {
  harness.cloudResponses.set(key, () => {
    change();
    throw new Error("The answer was lost.");
  });
}

describe("edit rights lost while a lost answer is being settled", () => {
  it("leaves a freshly opened Add alone when the old one turns out saved", async () => {
    const user = userEvent.setup();
    const roleStore = createRoleStore();
    const { harness, state } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [OTHER],
      roleStore,
    });
    await environmentRow("OTHER_KEY");
    const editor = await typeAdd(user);
    await settled(harness);
    dropAnswer(harness, CREATE_KEY, () => {
      state.secrets = [OTHER, FRESH];
    });
    const held = holdLists(harness);
    await user.click(within(editor).getByTestId("secret-editor-submit"));
    await waitFor(() => {
      expect(held).toHaveLength(1);
    });
    setRoleUnknown(roleStore, true);
    await waitFor(() => {
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
    });
    setRoleUnknown(roleStore, false);
    await user.click(await screen.findByTestId("secrets-add"));

    held[0]();
    await environmentRow("FRESH_KEY");
    await settled(harness);

    const fresh = screen.getByTestId("secrets-inline-add");
    expect(asInput(within(fresh).getByTestId("secret-editor-name")).value).toBe(
      "",
    );
    expect(
      asInput(within(fresh).getByTestId("secret-editor-value")).value,
    ).toBe("");
    expect(
      secretRequests(harness).filter((request) => !request.startsWith("GET ")),
    ).toEqual(["POST /values"]);
  });

  it("still drops a removed key's row, and writes nothing more", async () => {
    const user = userEvent.setup();
    const roleStore = createRoleStore();
    const { harness, state } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [STRIPE, OTHER],
      roleStore,
    });
    await openRowMenuAction(
      user,
      await environmentRow("STRIPE_KEY"),
      "secret-row-remove",
    );
    const confirm = await screen.findByTestId("secret-remove-confirm");
    await settled(harness);
    dropAnswer(harness, STRIPE_DESTROY, () => {
      state.secrets = [OTHER];
    });
    const held = holdLists(harness);
    await user.click(confirm);
    await waitFor(() => {
      expect(held).toHaveLength(1);
    });
    setRoleUnknown(roleStore, true);

    held[0]();
    await waitFor(() => {
      expect(liveNames()).toEqual(["OTHER_KEY"]);
    });
    await settled(harness);

    expect(
      secretRequests(harness).filter((request) => !request.startsWith("GET ")),
    ).toEqual([DESTROY]);
  });
});

const unavailable = () =>
  authnAnswer(503, { code: "unavailable", error: "Unavailable" });
const forbidden = () =>
  authnAnswer(403, { code: "forbidden", error: "Forbidden" });
const NEEDS_PERMISSION = "This change needs permission.";

/** Draws OTHER_KEY and saves FRESH_KEY, which authn answers with `answer`. */
async function addAnswered(
  answer: () => EnvironmentTransportAnswer,
): Promise<MountedPage & { readonly editor: HTMLElement }> {
  const user = userEvent.setup();
  const mounted = mountSecretsPage({
    source: personalPoolSource(),
    secrets: [OTHER],
  });
  await environmentRow("OTHER_KEY");
  const editor = await typeAdd(user);
  await settled(mounted.harness);
  mounted.harness.cloudResponses.set(CREATE_KEY, answer);
  await user.click(within(editor).getByTestId("secret-editor-submit"));
  await within(editor).findByTestId("secret-editor-problem");
  await settled(mounted.harness);
  return { ...mounted, editor };
}

describe("a write authn answers with an error", () => {
  it("says it couldn't confirm a Remove answered by a server failure", async () => {
    const user = userEvent.setup();
    const { harness } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [STRIPE],
    });
    await openRowMenuAction(
      user,
      await environmentRow("STRIPE_KEY"),
      "secret-row-remove",
    );
    const confirm = await screen.findByTestId("secret-remove-confirm");
    await settled(harness);
    harness.cloudResponses.set(STRIPE_DESTROY, unavailable);

    await user.click(confirm);

    const error = await screen.findByTestId("secret-remove-error");
    expect(error.textContent).toBe(REMOVE_UNCONFIRMED);
  });

  it("says it couldn't confirm an Add answered by a server failure", async () => {
    const { editor } = await addAnswered(unavailable);

    expect(
      within(editor).getByTestId("secret-editor-problem").textContent,
    ).toContain(ADD_UNCONFIRMED);
  });

  it("says why an Add was refused, and doesn't follow it as a write", async () => {
    servingComputer.serves = true;

    const { editor, state } = await addAnswered(forbidden);

    const problem = within(editor).getByTestId("secret-editor-problem");
    expect(problem.textContent).toContain(NEEDS_PERMISSION);
    expect(problem.textContent).not.toContain("Couldn't confirm");
    expect(state.readNowReceived).toBe(0);
  });

  it.each([
    {
      failure: "a server failure",
      answer: unavailable,
      line: "Couldn't confirm the new value was saved. Try again.",
    },
    {
      failure: "an ended sign-in",
      answer: () =>
        authnAnswer(401, { code: "unauthorized", error: "Unauthorized" }),
      line: "Sign in again to manage secrets.",
    },
  ])("words a Replace answered by $failure", async ({ answer, line }) => {
    const user = userEvent.setup();
    const { harness } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [STRIPE],
    });
    const row = await environmentRow("STRIPE_KEY");
    await openRowMenuAction(user, row, "secret-row-replace");
    const form = await within(row).findByTestId("secret-row-replace-form");
    await user.type(
      within(form).getByTestId("secret-editor-value"),
      TYPED_SECRET,
    );
    await settled(harness);
    harness.cloudResponses.set(`PATCH ${BASE_PATH}/${SECRET_1_ID}`, answer);

    await user.click(within(form).getByTestId("secret-editor-submit"));

    const problem = await within(form).findByTestId("secret-editor-problem");
    expect(problem.textContent).toBe(line);
  });
});
