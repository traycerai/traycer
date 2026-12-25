import { describe, expect, it } from "vitest";
import type { SecretHolding } from "@traycer-clients/shared/environment/configuration-secrets-broker";
import {
  secretCardView,
  type SecretCardView,
} from "@/components/chat/segments/request-secret-policy";
import type {
  EnvironmentSecretPlace,
  SecretPlace,
  SecretSaveRight,
} from "@/hooks/environment/team/use-requested-secret";

const NAME = "STRIPE_KEY";
const HOST_ID = "host-a";
const PERSONAL = {
  environmentId: "env-personal",
  label: "Personal",
  personal: true,
};
const ACME = { environmentId: "env-acme", label: "Acme", personal: false };
const TARGET = { secretId: "secret-1", expectedVersionId: "version-1" };

const SKIP_ONLY: SecretCardView = {
  lines: [],
  save: null,
  keep: null,
  checking: false,
  retry: false,
};
const CHECKING: SecretCardView = { ...SKIP_ONLY, checking: true };
const PLACE_UNREAD: SecretCardView = {
  ...SKIP_ONLY,
  lines: ["Couldn't check where this is saved."],
  retry: true,
};
const CREATE: SecretCardView = {
  ...SKIP_ONLY,
  lines: ["Saved to Acme › Secrets for all its sandboxes."],
  save: { kind: "create", environment: ACME },
};
const ROLE_REFUSED: SecretCardView = {
  ...SKIP_ONLY,
  lines: ["Only an Admin or Editor of Acme can save this."],
};
const SAVED_LINE = `${NAME} is already saved in Acme.`;
const SITE_LINE = "It is sent only to api.example.com.";
const NOT_GIVEN: SecretCardView = {
  ...SKIP_ONLY,
  lines: [
    `${NAME} is already used by a key this sandbox isn't given. The agent can ask under another name.`,
  ],
};
/** Kept, and replaceable by a person who may save. */
const KEEP_OR_REPLACE: SecretCardView = {
  ...SKIP_ONLY,
  lines: [SAVED_LINE],
  save: { kind: "replace", environment: ACME, target: TARGET },
  keep: ACME,
};
const KEEP_ONLY: SecretCardView = {
  ...SKIP_ONLY,
  lines: [SAVED_LINE],
  keep: ACME,
};

function otherName(use: string): SecretCardView {
  return {
    ...SKIP_ONLY,
    lines: [
      `${NAME} is already used for ${use}, and agents aren't given it by that name. The agent can ask under another name.`,
    ],
  };
}

/** A key the sandbox holds, saved for programs under its own name. */
function ordinaryKey(overrides: Partial<SecretHolding>): SecretHolding {
  return {
    id: TARGET.secretId,
    name: NAME,
    kind: "api_key",
    protocol: "https",
    hosts: [],
    variables: [],
    currentVersionId: TARGET.expectedVersionId,
    heldBy: [{ hostId: HOST_ID }],
    accessMode: "environment",
    destinationPatterns: [],
    ...overrides,
  };
}

/** A secret bound to fixed sites. */
function fixedKey(overrides: Partial<SecretHolding>): SecretHolding {
  return ordinaryKey({
    accessMode: "fixed",
    hosts: ["api.example.com"],
    ...overrides,
  });
}

function sandbox(
  right: SecretSaveRight,
  holdings: readonly SecretHolding[] | null,
  holdingsFailed: boolean,
): EnvironmentSecretPlace {
  return {
    kind: "environment",
    host: "sandbox",
    environment: ACME,
    right,
    reachesComputers: false,
    holdings,
    holdingsFailed,
  };
}

/** A computer whose programs get the environment's secrets. */
function computer(
  right: SecretSaveRight,
  holdings: readonly SecretHolding[],
): EnvironmentSecretPlace {
  return {
    ...sandbox(right, holdings, false),
    host: "computer",
    reachesComputers: true,
  };
}

function viewOf(place: SecretPlace, canTell: boolean): SecretCardView {
  return secretCardView({ name: NAME, hostId: HOST_ID, place, canTell });
}

describe("secretCardView: where a save goes", () => {
  it.each<{
    readonly row: string;
    readonly place: SecretPlace;
    readonly canTell: boolean;
    readonly view: SecretCardView;
  }>([
    {
      row: "a place still being read",
      place: { kind: "checking" },
      canTell: true,
      view: CHECKING,
    },
    {
      row: "a place whose read failed",
      place: { kind: "unknown" },
      canTell: true,
      view: PLACE_UNREAD,
    },
    {
      row: "a computer in no environment",
      place: { kind: "this_machine" },
      canTell: false,
      view: {
        ...SKIP_ONLY,
        lines: ["Saved to Settings › Secrets."],
        save: { kind: "this_machine" },
      },
    },
    {
      row: "a computer whose programs get none of the environment's secrets",
      place: { kind: "computer_without_secrets", environment: PERSONAL },
      canTell: true,
      view: {
        ...SKIP_ONLY,
        lines: [
          "Agents on this computer can't use a secret from Personal yet.",
        ],
      },
    },
    {
      row: "a sandbox whose host can't be told",
      place: sandbox("may", [], false),
      canTell: false,
      view: { ...SKIP_ONLY, lines: ["Secrets can't be saved here yet."] },
    },
    {
      row: "a sandbox whose list hasn't answered",
      place: sandbox("may", null, false),
      canTell: true,
      view: CHECKING,
    },
    {
      row: "a sandbox whose list failed",
      place: sandbox("may", null, true),
      canTell: true,
      view: {
        ...SKIP_ONLY,
        lines: [`Couldn't check whether ${NAME} is already saved.`],
        retry: true,
      },
    },
  ])("$row", ({ place, canTell, view }) => {
    expect(viewOf(place, canTell)).toEqual(view);
  });

  it.each<{
    readonly right: SecretSaveRight;
    readonly view: SecretCardView;
  }>([
    { right: "may", view: CREATE },
    { right: "checking", view: CHECKING },
    { right: "unknown", view: PLACE_UNREAD },
    { right: "refused", view: ROLE_REFUSED },
    {
      right: "off",
      view: { ...SKIP_ONLY, lines: ["Secrets can't be saved here yet."] },
    },
    {
      right: "elsewhere",
      view: {
        ...SKIP_ONLY,
        lines: [
          "Open this chat on your own computer to save this in Personal.",
        ],
      },
    },
  ])("a sandbox, a free name and the right $right", ({ right, view }) => {
    expect(viewOf(sandbox(right, [], false), true)).toEqual(view);
  });
});

describe("secretCardView: a name that is taken", () => {
  it.each<{
    readonly row: string;
    readonly holding: SecretHolding;
    readonly view: SecretCardView;
  }>([
    {
      row: "an ordinary key",
      holding: ordinaryKey({}),
      view: KEEP_OR_REPLACE,
    },
    {
      row: "an ordinary key with site limits",
      holding: ordinaryKey({ destinationPatterns: ["api.example.com"] }),
      view: { ...KEEP_OR_REPLACE, lines: [SAVED_LINE, SITE_LINE] },
    },
    {
      row: "a connector's own credential",
      holding: ordinaryKey({ kind: "mcp_credential" }),
      view: KEEP_ONLY,
    },
    {
      row: "a GitHub connection's key",
      holding: ordinaryKey({ kind: "github" }),
      view: KEEP_ONLY,
    },
    {
      row: "a web key bound to fixed sites",
      holding: fixedKey({}),
      view: { ...KEEP_ONLY, lines: [SAVED_LINE, SITE_LINE] },
    },
    {
      row: "a web key bound to two sites",
      holding: fixedKey({ hosts: ["a.example.com", "b.example.com"] }),
      view: {
        ...KEEP_ONLY,
        lines: [
          SAVED_LINE,
          "It is sent only to a.example.com and b.example.com.",
        ],
      },
    },
    {
      row: "a web key from an older server, without the access fields",
      holding: fixedKey({
        accessMode: undefined,
        destinationPatterns: undefined,
      }),
      view: KEEP_ONLY,
    },
    {
      row: "a mail login",
      holding: fixedKey({ protocol: "smtp", hosts: ["smtp.example.com"] }),
      view: otherName("smtp.example.com"),
    },
    {
      row: "a login with no site",
      holding: fixedKey({ protocol: "ssh", hosts: [] }),
      view: otherName("another login"),
    },
    {
      row: "a provider's key",
      holding: fixedKey({ kind: "provider" }),
      view: otherName("api.example.com"),
    },
    {
      row: "a fixed login that gives programs the name as a variable",
      holding: fixedKey({
        protocol: "postgres",
        hosts: ["db.example.com"],
        variables: [{ name: NAME }],
      }),
      view: {
        ...KEEP_ONLY,
        lines: [SAVED_LINE, "It is sent only to db.example.com."],
      },
    },
    {
      row: "a key this sandbox isn't given",
      holding: ordinaryKey({ heldBy: [{ hostId: "host-b" }] }),
      view: NOT_GIVEN,
    },
    {
      row: "a connector's credential this sandbox isn't given",
      holding: fixedKey({ kind: "mcp_credential", heldBy: [] }),
      view: NOT_GIVEN,
    },
    {
      row: "a variable another secret gives this sandbox",
      holding: ordinaryKey({
        id: "secret-2",
        name: "ORDERS_DB",
        variables: [{ name: NAME }],
      }),
      view: {
        ...KEEP_ONLY,
        lines: [SAVED_LINE, `${NAME} already comes from the secret ORDERS_DB.`],
      },
    },
    {
      row: "a variable of a secret this sandbox isn't given",
      holding: ordinaryKey({
        id: "secret-2",
        name: "ORDERS_DB",
        variables: [{ name: NAME }],
        heldBy: [],
      }),
      view: CREATE,
    },
  ])("$row", ({ holding, view }) => {
    expect(viewOf(sandbox("may", [holding], false), true)).toEqual(view);
  });

  it.each<SecretSaveRight>([
    "checking",
    "unknown",
    "refused",
    "off",
    "elsewhere",
  ])("offers Keep and writes nothing when the right is %s", (right) => {
    expect(viewOf(sandbox(right, [ordinaryKey({})], false), true)).toEqual(
      KEEP_ONLY,
    );
  });

  it("gives a plain member Keep only once the name is saved", () => {
    expect(viewOf(sandbox("refused", [], false), true)).toEqual(ROLE_REFUSED);
    expect(viewOf(sandbox("refused", [ordinaryKey({})], false), true)).toEqual(
      KEEP_ONLY,
    );
  });
});

describe("secretCardView: an environment that gives its secrets to its computers", () => {
  const TEAM_LINE =
    "Saved to Acme › Secrets for all its sandboxes and computers. Anyone who can run work on one of its computers can read it.";
  const PERSONAL_LINE =
    "Saved to Personal › Secrets for all its sandboxes and computers. Programs on your computers can read it.";

  it.each<EnvironmentSecretPlace["host"]>(["sandbox", "computer"])(
    "says on a %s who can read a new secret",
    (host) => {
      const team = { ...computer("may", []), host };
      expect(viewOf(team, true)).toEqual({ ...CREATE, lines: [TEAM_LINE] });
      expect(viewOf({ ...team, environment: PERSONAL }, true).lines).toEqual([
        PERSONAL_LINE,
      ]);
    },
  );

  it("names no computers on a computer whose sign-in service stopped giving them secrets", () => {
    expect(
      viewOf({ ...computer("may", []), reachesComputers: false }, true),
    ).toEqual(CREATE);
  });

  const RELEASED: SecretCardView = {
    ...KEEP_OR_REPLACE,
    lines: [
      SAVED_LINE,
      "Anyone who can run work on one of its computers can read it.",
    ],
  };

  it("says for a key saved in Personal that programs on your computers can read it", () => {
    const place = {
      ...computer("may", [ordinaryKey({ computerRelease: "released" })]),
      environment: PERSONAL,
    };
    expect(viewOf(place, true).lines).toEqual([
      `${NAME} is already saved in Personal.`,
      "Programs on your computers can read it.",
    ]);
  });

  const askAgain = "The agent can ask under another name.";
  it.each<{
    readonly row: string;
    readonly holding: SecretHolding;
    readonly view: SecretCardView;
  }>([
    {
      row: "a key computers get, held by no sandbox and with site limits",
      holding: ordinaryKey({
        computerRelease: "released",
        heldBy: [],
        destinationPatterns: ["api.example.com"],
      }),
      view: RELEASED,
    },
    {
      row: "a key for fixed sites that computers get",
      holding: fixedKey({ computerRelease: "released" }),
      view: RELEASED,
    },
    {
      row: "a login saved in parts",
      holding: fixedKey({ computerRelease: "login_in_parts" }),
      view: {
        ...SKIP_ONLY,
        lines: [
          `${NAME} is already used by a login saved in parts, which computers aren't given. ${askAgain}`,
        ],
      },
    },
    {
      row: "a kind that isn't one value",
      holding: fixedKey({ computerRelease: "not_a_variable" }),
      view: {
        ...SKIP_ONLY,
        lines: [
          `${NAME} is already used by a key that isn't one value a program can read. ${askAgain}`,
        ],
      },
    },
    {
      row: "a reserved name",
      holding: ordinaryKey({ computerRelease: "reserved_name" }),
      view: {
        ...SKIP_ONLY,
        lines: [
          `${NAME} is already saved, but computers aren't given a name that changes how programs run or where they send requests. ${askAgain}`,
        ],
      },
    },
    {
      row: "a reason this build doesn't know",
      holding: ordinaryKey({ computerRelease: "withheld" }),
      view: {
        ...SKIP_ONLY,
        lines: [
          `${NAME} is already used by a key this computer isn't given. ${askAgain}`,
        ],
      },
    },
    {
      row: "a provider's key, which computers may get in another way",
      holding: ordinaryKey({ kind: "provider" }),
      view: {
        ...SKIP_ONLY,
        lines: [
          `${NAME} is already saved for another use, so it can't be saved here. ${askAgain}`,
        ],
      },
    },
    {
      row: "a name another secret gives sandboxes",
      holding: ordinaryKey({
        id: "secret-2",
        name: "ORDERS_DB",
        variables: [{ name: NAME }],
        heldBy: [],
        computerRelease: "login_in_parts",
      }),
      view: {
        ...SKIP_ONLY,
        lines: [
          `${NAME} already comes from the secret ORDERS_DB on sandboxes. ${askAgain}`,
        ],
      },
    },
  ])("a computer's request for $row", ({ holding, view }) => {
    expect(viewOf(computer("may", [holding]), true)).toEqual(view);
  });

  it("gives a person who may not save Keep only", () => {
    expect(
      viewOf(
        computer("refused", [ordinaryKey({ computerRelease: "released" })]),
        true,
      ),
    ).toEqual({ ...RELEASED, save: null });
  });
});
