import { describe, expect, it } from "vitest";
import {
  addHeader,
  addServiceAsCustom,
  addressChecked,
  addressToCheck,
  boxText,
  canKeepSavedKey,
  checkAddressAgain,
  chooseKey,
  chooseServer,
  chooseSignIn,
  firstProblem,
  keepSavedKey,
  openAddForm,
  openEditForm,
  openKeyOnlyForm,
  openNextServer,
  pasteIntoBox,
  pickSavedSecret,
  removeHeader,
  replaceSavedKey,
  saveRefused,
  savedSecretsFor,
  settleBox,
  shownKeyHeader,
  signInNotFinished,
  submitCustomConnector,
  takeBoxAsCommand,
  takeBoxAsKey,
  trialAnswered,
  typeHeaderName,
  typeHeaderValue,
  typeInBox,
  typeKey,
  typeKeyHeader,
  typeName,
  type CustomConnectorForm,
  type SavedSecret,
} from "../custom-connector-form";
import {
  customConnectorOutcome,
  lastTrial,
  trialBody,
} from "../custom-connector-form-body";
import {
  anywayLabel,
  boxLines,
  busyLabel,
  canAddAsCustom,
  formTitle,
  headerLine,
  keyChoices,
  keysTitle,
  nextServerLabel,
  outcomeWords,
  serverChoices,
  serversTitle,
  signInStatus,
  submitLabel,
  submitOpensBrowser,
  teamLine,
} from "../custom-connector-form-words";
import { GITHUB_ACCOUNT_COPY } from "../connector-installs";
import {
  ADDRESS,
  BASIC_LOGIN,
  DOTTED_KEY,
  JWT,
  KEY,
  LIVE_KEY,
  PASSWORD,
  PEM_LABEL,
  READ_CASES,
  SECRET_ID,
  SERVICES,
  SLASHED_KEY,
  TEST_KEY,
  TOKEN,
  answered,
  paste,
  pasted,
  savedConnector,
  typed,
} from "./custom-connector-fixtures";

const SECRETS = [
  KEY,
  TOKEN,
  "madeupsecret991",
  "correct-horse-battery",
  "QmZxTrWpLkHgFdSaNbVc",
  "7Hq2ZpXw9LmT",
  "Zx9!kLm2#pQr7",
  "Tr0ub4dor&3xyz",
  PASSWORD,
  LIVE_KEY,
  TEST_KEY,
  SLASHED_KEY,
  "sk-test-1111aaa",
  "sk-live-2222bbb",
  JWT,
  DOTTED_KEY,
  "a1b2c3d4",
  "abc12345",
  BASIC_LOGIN,
];

/** A paste, and a label the form shows for it at some step, or null. */
const SECRET_PASTES: readonly (readonly [string, string | null])[] = [
  [`docker run -i --rm -e ACME_KEY=${KEY} acme/mcp`, "Runs on"],
  [
    `docker run -i --rm -e ACME_TOKEN=${KEY} -e ACME_TEAM=acme ghcr.io/acme/mcp:1.2`,
    "ACME_TOKEN and ACME_TEAM not saved",
  ],
  [`npx -y @acme/mcp --api-key ${KEY}`, "Acme added"],
  [
    `{"mcpServers":{"acme-tools":{"command":"npx","args":["-y","@acme/mcp","--api-key=${KEY}"]}}}`,
    "Acme tools",
  ],
  [`npx -y @acme/mcp --token ${TOKEN}`, "Acme"],
  [`npx -y @acme/mcp -k ${TOKEN}`, "Acme"],
  ["npx -y @acme/mcp 7Hq2ZpXw9LmT4vR8pLk3", "Acme"],
  [
    "npx -y @acme/pg-mcp postgresql://sam:madeupsecret991@db.acme.example/app",
    null,
  ],
  [`sh -c "ACME_TOKEN=${KEY} acme-mcp"`, "ACME_TOKEN"],
  [`export ACME_TOKEN="${TOKEN}"`, "Found a key"],
  [`${ADDRESS}?api_key=${KEY}`, "Key is in the address"],
  [`${ADDRESS}?token=${TOKEN}&team=acme`, "Key is in the address"],
  [`${ADDRESS}#key=${TOKEN}`, "Key is in the address"],
  [
    "https://sam:madeupsecret991@tools.acme.example/mcp",
    "Key is in the address",
  ],
  [
    "https://tools.acme.example/s/7Hq2ZpXw9LmT4vR8pLk3/mcp",
    "Key is in the address",
  ],
  ["correct-horse-battery", "Use as the key"],
  ["QmZxTrWpLkHgFdSaNbVc", "Found a key"],
  ["sam@acme.example:7Hq2ZpXw9LmT", "Username and password found"],
  ["Zx9!kLm2#pQr7", "Use as the key"],
  ["Tr0ub4dor&3xyz", "Use as the key"],
  [`${TOKEN}.app`, "Found a key"],
  [
    `${ADDRESS}\nUsername: sam\nPassword: Tr0ub4dor&3xyz`,
    "Username and password found",
  ],
  [`curl -u sam:${PASSWORD} ${ADDRESS}`, "Used to sign in"],
  [
    `curl --request POST --url ${ADDRESS} --header='X-API-Key: ${KEY}'`,
    "12 tools",
  ],
  [
    `${ADDRESS}\nClient ID: acme-client-4471\nClient secret: ${TOKEN}`,
    "Client ID and secret found",
  ],
  [
    `${ADDRESS}\nThe old key sk-acme-OLD11111 no longer works. Use ${KEY} instead.`,
    "2 keys found",
  ],
  [
    `${ADDRESS}\nAPI key: ${KEY.slice(0, 14)}\nks91aabbccdd`,
    "split over two lines",
  ],
  [
    `Docs: https://docs.acme.example/getting-started\nAPI key: ${KEY}`,
    "Add the address too",
  ],
  [`x-api-key: ${TOKEN}`, "Found a key"],
  [`ACME_API_KEY=${TOKEN}`, "Found a key"],
  [
    `{'acme':{'url':'${ADDRESS}','headers':{'X-API-Key':'${KEY}'}}}`,
    "X-API-Key",
  ],
  [
    `{"acme":{"command":{"path":"npx","args":["-y","acme-mcp"],"env":{"ACME_TOKEN":"${KEY}"}}}}`,
    "ACME_TOKEN",
  ],
  [`claude mcp add-json acme '{"url":"${ADDRESS}"}'`, "Acme"],
  ["docker run -i --rm -e ACME_TOKEN ghcr.io/acme/mcp", "ACME_TOKEN not saved"],
  ["npm install -g @acme/mcp", "only installs"],
  ["$ npx -y acme-mcp", "Acme added"],
  [
    `-----BEGIN ${PEM_LABEL}-----\nMIIabc${TOKEN}\n-----END ${PEM_LABEL}-----`,
    "Private key found",
  ],
  ["Please connect our Linear", "Use Linear"],
  [
    "https://one.acme.example/mcp and https://docs.two.example/mcp",
    "2 servers found",
  ],
  [
    `claude mcp add pw -e TOKEN=${KEY} -- npx -y @playwright/mcp`,
    "TOKEN not saved",
  ],
  // The walk-throughs' own pastes that are not above.
  [`${ADDRESS}\nLive key: ${LIVE_KEY}\nTest key: ${TEST_KEY}`, "2 keys found"],
  [`https://mcp.linear.app/mcp\nAPI key: lin_api_${TOKEN}`, "Key not used"],
  [`GITHUB_TOKEN=${KEY} npx -y @acme/mcp`, "GITHUB_TOKEN not saved"],
  [
    `docker run -i --rm --env GITHUB_PERSONAL_ACCESS_TOKEN=${KEY} ghcr.io/acme/mcp`,
    "GITHUB_PERSONAL_ACCESS_TOKEN not saved",
  ],
  [
    `mcpServers:\n  acme:\n    url: ${ADDRESS}\n    headers:\n      Authorization: Bearer ${KEY}`,
    "Found an address and a key",
  ],
  [`> ${ADDRESS}\n> Your API key: ${KEY}`, "Found an address and a key"],
  [`<${ADDRESS}|our server> key: ${KEY}`, "Found an address and a key"],
  [
    `| Server | ${ADDRESS} |\n| API key | ${KEY} |`,
    "Found an address and a key",
  ],
  [
    `Hallo,\nder Server ist ${ADDRESS}\nDein API-Schlüssel: ${KEY}\nViele Grüße`,
    "Found an address and a key",
  ],
  ...READ_CASES.map((each) => [each.paste, null] as const),
];

/** Everything a person could read. A password field's value is not. */
function readable(form: CustomConnectorForm): readonly string[] {
  const trial = trialBody(form);
  const outcome = outcomeWords(
    form.name,
    customConnectorOutcome(
      form,
      trial === null ? null : { accepted: true, tools: 12 },
    ),
  );
  return [
    form.box,
    ...boxLines(form).flatMap((line) => [line.text, line.action?.label]),
    serversTitle(form),
    ...(form.servers.length > 0
      ? serverChoices(form).flatMap((choice) => [choice.name, choice.address])
      : []),
    form.keys.length > 0 ? keysTitle(form) : null,
    ...keyChoices(form).flatMap((choice) => [choice.label, choice.ending]),
    form.name,
    ...form.headers.flatMap((row) => [row.name, headerLine(form, row)]),
    form.signIn === "key" ? shownKeyHeader(form) : null,
    ...Object.values(form.errors),
    form.formError,
    signInStatus(form)?.text,
    submitLabel(form),
    nextServerLabel(form),
    outcome.title,
    outcome.detail,
  ].filter((text): text is string => typeof text === "string");
}

describe("no pasted secret is readable", () => {
  it.each(SECRET_PASTES)("%s", (text, label) => {
    const first = pasted(text);
    const states = [first];
    const checked =
      addressToCheck(first) === null ? first : answered(first, "none");
    const submitted = submitCustomConnector(checked, []).form;
    states.push(checked, submitted);

    const seen = states.flatMap(readable).join("\n");
    expect(SECRETS.filter((secret) => seen.includes(secret))).toEqual([]);
    if (label !== null) expect(seen).toContain(label);
  });
});

function submit(form: CustomConnectorForm) {
  return submitCustomConnector(form, []);
}

function lineTexts(form: CustomConnectorForm) {
  return boxLines(form).map((line) => line.text);
}

/** An address that was checked and asks for this sign-in. */
function atAddress(signIn: "browser" | "key" | "none" | null) {
  return answered(pasted(ADDRESS), signIn);
}

describe("adding from a paste", () => {
  it("chooses the key sign-in for a pasted key, whatever the address asks for", () => {
    const form = answered(
      pasted(`Server: ${ADDRESS}\nYour API key: ${KEY}`),
      "browser",
    );
    expect(form.signIn).toBe("key");
    expect(signInStatus(form)?.text).toBe("API key pasted");
    expect(lineTexts(form)).toContain("Found an address and a key ending ks91");
    expect(submit(form).step).toBe("save");
  });

  it("waits for the browser and says when the sign-in was not finished", () => {
    const form = atAddress("browser");
    expect(submitLabel(form)).toBe("Connect");
    expect(submitOpensBrowser(form)).toBe(true);
    const back = signInNotFinished(submit(form).form);
    expect(back.formError).toBe("Sign-in wasn’t finished");
    expect(back.name).toBe("Tools");
    expect(typeName(back, "Acme").formError).toBeNull();
  });

  it("offers each pasted server and then the one left over", () => {
    const two = answered(
      pasted(
        `{"mcpServers":{"acme":{"url":"${ADDRESS}"},"playwright":{"command":"npx","args":["-y","@playwright/mcp"]}}}`,
      ),
      "none",
    );
    expect(serversTitle(two)).toBe("2 servers found");

    const second = chooseServer(two, 1);
    expect(boxText(second)).toBe("npx -y @playwright/mcp");
    expect(lineTexts(second)).toContain("Runs on this environment’s computers");
    expect(nextServerLabel(second)).toBe("Add Acme too");

    expect(nextServerLabel(two)).toBe("Add Playwright too");
    const next = openNextServer(two);
    expect(next?.box).toBe("npx -y @playwright/mcp");
    expect(next === null ? null : nextServerLabel(next)).toBeNull();
  });

  it("asks which of two keys is meant", () => {
    const form = answered(
      pasted(`${ADDRESS}\nLive key: ${LIVE_KEY}\nTest key: ${TEST_KEY}`),
      "key",
    );
    expect(keyChoices(form)).toEqual([
      { label: "Live key", ending: "ending ks91" },
      { label: "Test key", ending: "ending cd33" },
    ]);
    const stopped = submit(form);
    expect(stopped.form.errors.keys).toBe("Choose a key");
    const chosen = chooseKey(stopped.form, 0);
    expect(chosen.key).toMatchObject({ value: LIVE_KEY });
    expect(submit(chosen).step).toBe("save");
  });

  it("keeps a key that came alone until its address is typed", () => {
    const alone = pasted(KEY);
    expect(alone.box).toBe("");
    const stopped = submit(alone);
    expect(stopped.form.errors.box).toBe("Add the address too");

    const form = answered(typed(stopped.form, ADDRESS), "browser");
    expect(form.key).toMatchObject({ value: KEY });
    expect(form.signIn).toBe("key");
  });

  it("takes a typed key out of the box", () => {
    const form = typed(openAddForm(SERVICES), KEY);
    expect(form.box).toBe("");
    expect(form.key).toMatchObject({ value: KEY });
  });

  it("leaves a paste that only adds to the text to the browser", () => {
    const form = typeInBox(openAddForm(SERVICES), "https://");
    expect(pasteIntoBox(form, "tools.acme", false)).toBeNull();
  });
});

describe("trying a key", () => {
  function refused() {
    const ready = submit(
      answered(pasted(`${ADDRESS}\nAPI key: ${KEY}`), "key"),
    ).form;
    return trialAnswered(ready, false);
  }

  it("stops on a refused key and offers to add it anyway", () => {
    const { form, step } = refused();
    expect(step).toBe("stopped");
    expect(form.errors.key).toBe("The server refused this key");
    expect(anywayLabel(form)).toBe("Add anyway");
  });

  it("keeps the address when a new key is pasted over the refused one", () => {
    const next = pasteIntoBox(refused().form, TEST_KEY, false);
    expect(next).not.toBeNull();
    expect(next?.box).toBe(ADDRESS);
    expect(next?.key).toMatchObject({ value: TEST_KEY });
    expect(next === null ? "" : anywayLabel(next)).toBeNull();
  });

  it.each([
    [false, "Key refused"],
    [null, "Not checked yet"],
  ])(
    "ends on the same answer when added anyway (accepted: %s)",
    (accepted, detail) => {
      const ready = submit(
        answered(pasted(`${ADDRESS}\nAPI key: ${KEY}`), "key"),
      ).form;
      const { form } = trialAnswered(ready, accepted);
      expect(
        outcomeWords(form.name, customConnectorOutcome(form, lastTrial(form)))
          .detail,
      ).toBe(detail);
    },
  );

  it("says a saved secret could not be tested beside the secret", () => {
    const ready = submit(pickSavedSecret(atAddress("key"), SECRET_ID)).form;
    const { form } = trialAnswered(ready, null);
    expect(form.errors).toEqual({ secret: "Couldn’t test this key" });
    expect(anywayLabel(form)).toBe("Add anyway");
    expect(busyLabel(form, true)).toBe("Testing key…");
  });
});

describe("a service Traycer has", () => {
  it("is offered for its name, and can still be added as a custom one", () => {
    const word = typed(openAddForm(SERVICES), "slack");
    expect(submitLabel(word)).toBe("Use Slack");
    expect(submit(word).step).toBe("use-service");

    const service = pasted("https://mcp.linear.app/mcp");
    expect(submitLabel(service)).toBe("Use Linear");
    expect(canAddAsCustom(service)).toBe(true);
    const custom = answered(addServiceAsCustom(service), "browser");
    expect(custom.name).toBe("Linear");
    expect(custom.signIn).toBe("browser");
  });

  it("does not let GitHub be added by its address", () => {
    const offered = pasted("https://api.githubcopilot.com/mcp/");
    expect(submitLabel(offered)).toBe("Use GitHub");
    expect(canAddAsCustom(offered)).toBe(false);

    const without = answered(
      paste(openAddForm([]), "https://api.githubcopilot.com/mcp/"),
      "browser",
    );
    expect(submit(without).form.errors.box).toBe(GITHUB_ACCOUNT_COPY.reserved);
  });
});

describe("checking the address", () => {
  it("lets the person choose a sign-in when the address could not be reached", () => {
    const failed = atAddress(null);
    expect(boxLines(failed)).toContainEqual({
      tone: "warning",
      text: "Couldn’t reach this address",
      busy: false,
      action: { kind: "check-again", label: "Check again" },
    });
    expect(signInStatus(failed)?.text).toBe("Choose one");
    expect(submit(failed).form.errors.signIn).toBe("Choose a sign-in");

    const chosen = submit(chooseSignIn(failed, "none"));
    expect(chosen.step).toBe("save");
    expect(customConnectorOutcome(chosen.form, null)).toEqual({
      kind: "not-checked",
    });
    expect(addressToCheck(checkAddressAgain(failed))).toBe(ADDRESS);
  });

  it("changes nothing for an address that has left the box", () => {
    const moved = typed(pasted(ADDRESS), "https://new.acme.example/mcp");
    expect(
      addressChecked(moved, ADDRESS, {
        signIn: "none",
        name: "Old",
        tools: 1,
      }),
    ).toBe(moved);
  });

  it("keeps a sign-in picked by hand when the address changes", () => {
    const picked = chooseSignIn(atAddress("browser"), "key");
    const form = answered(typed(picked, `${ADDRESS}2`), "browser");
    expect(form.signIn).toBe("key");
  });

  it("holds Add until the answer, and typing takes it back", () => {
    const early = submit(pasted(ADDRESS));
    expect(early.step).toBe("waiting");
    expect(early.form.pressed).toBe(true);
    expect(typeInBox(early.form, `${ADDRESS}2`).pressed).toBe(false);

    const again = submit(answered(early.form, "key"));
    expect(again.form.errors.key).toBe("Paste the key");
    expect(firstProblem(again.form)).toBe("key");
  });

  it("clears the key and header values when a pasted address moves to another site", () => {
    const form = answered(
      pasted(`${ADDRESS}\nAPI key: ${KEY}\nX-Workspace: acme`),
      "key",
    );
    const moved = typed(form, "https://new.acme.example/mcp");
    expect(moved.key).toMatchObject({ value: "" });
    expect(moved.headers.map((row) => row.value)).toEqual([""]);
    expect(lineTexts(moved)).toContain(
      "New address, key and header values cleared",
    );
  });
});

describe("what is in the box", () => {
  it("asks for something when it is empty", () => {
    expect(submit(openAddForm(SERVICES)).form.errors.box).toBe(
      "Paste an address or a command",
    );
  });

  it.each([
    ["uvx x && rm -rf y"],
    ['npx -y acme-mcp --project "/work/acme web" && rm -rf y'],
  ])("refuses an operator outside quotes: %s", (line) => {
    const { form, step } = submit(pasted(line));
    expect(step).toBe("stopped");
    expect(form.errors.box).toBe("Paste one command only");
    expect(lineTexts(form)).toEqual(["Paste one command only"]);
  });

  it("allows an operator inside quotes", () => {
    expect(submit(pasted('npx -y acme-mcp --filter "a|b"')).step).toBe("save");
  });

  it("offers to run text that is not an address as a command", () => {
    const stopped = submit(typed(openAddForm(SERVICES), "acme-server start"));
    expect(boxLines(stopped.form)).toEqual([
      {
        tone: "error",
        text: "Not an address",
        busy: false,
        action: { kind: "use-as-command", label: "Use as a command" },
      },
    ]);
    const command = takeBoxAsCommand(stopped.form);
    expect(lineTexts(command)).toEqual([
      "Runs on this environment’s computers",
    ]);
    expect(submit(command).step).toBe("save");
  });

  it("takes an unknown word as the key when told to", () => {
    const stopped = submit(pasted("correct-horse-battery"));
    const form = takeBoxAsKey(stopped.form);
    expect(form.box).toBe("");
    expect(form.key).toMatchObject({ value: "correct-horse-battery" });
    expect(lineTexts(form)).toEqual(["Found a key ending tery"]);
  });

  it("keeps a typed secret hidden while the command is typed on", () => {
    const first = typed(openAddForm(SERVICES), `npx acme-mcp --token ${TOKEN}`);
    expect(first.box).toBe("npx acme-mcp --token ••••4vR8");
    const more = typed(first, `${first.box} --verbose`);
    expect(more.box).toBe("npx acme-mcp --token ••••4vR8 --verbose");
    expect(boxText(more)).toBe(`npx acme-mcp --token ${TOKEN} --verbose`);
  });
});

describe("a secret with symbols or spaces", () => {
  it.each([
    [
      "npx acme-mcp --password=Tr0ub4dor&3xyz",
      "npx acme-mcp --password=••••3xyz",
    ],
    [
      'npx acme-mcp --token "correct horse battery"',
      'npx acme-mcp --token "••••tery"',
    ],
    [
      '{"mcpServers":{"acme":{"command":"npx","args":["acme-mcp","--token","correct horse battery"]}}}',
      'npx acme-mcp --token "••••tery"',
    ],
    [
      "npx acme-mcp --password 'Zx9!kLm2 pQr7'",
      'npx acme-mcp --password "••••pQr7"',
    ],
    ["npx acme-mcp -u sam:Tr0ub4dor&3xyz", "npx acme-mcp -u sam:••••3xyz"],
    [
      `${ADDRESS}?password=Tr0ub4dor&team=acme`,
      `${ADDRESS}?password=••••&team=acme`,
    ],
  ])("is hidden whole: %s", (text, box) => {
    expect(pasted(text).box).toBe(box);
  });

  it("is hidden whole when typed", () => {
    const form = typed(
      openAddForm(SERVICES),
      'npx acme-mcp --token "correct horse battery"',
    );
    expect(form.box).toBe('npx acme-mcp --token "••••tery"');
  });

  it.each([
    ["alone", "API key: Zx9!kLm2#pQr7"],
    ["under an address", `${ADDRESS}\nAPI key: Zx9!kLm2#pQr7`],
  ])("is read as the key after its label, %s", (_name, text) => {
    const form = pasted(text);
    expect(form.key).toMatchObject({ value: "Zx9!kLm2#pQr7" });
    expect(readable(form).join("\n")).not.toContain("Zx9!");
  });

  it.each(["required", "correct-horse-battery"])(
    "leaves the key to be pasted after %s",
    (value) => {
      const form = answered(pasted(`${ADDRESS}\nAPI key: ${value}`), "key");
      expect(submit(form).form.errors.key).toBe("Paste the key");
    },
  );

  it("says a password without a user name was not used", () => {
    const form = pasted(`${ADDRESS}\nPassword: Tr0ub4dor&3xyz`);
    expect(lineTexts(form)).toContain("Password found, not used");
    expect(form.key).toMatchObject({ value: "" });
  });

  it("uses a password that reads as a key", () => {
    const form = pasted(`${ADDRESS}\nPassword: ${KEY}`);
    expect(form.key).toMatchObject({ value: KEY });
  });
});

describe("spaces while typing", () => {
  it.each(["npx -y ", "  npx -y acme-mcp"])(
    "stay in the box when it is read: %j",
    (text) => {
      expect(typed(openAddForm(SERVICES), text).box).toBe(text);
    },
  );
});

describe("the saved secrets to pick from", () => {
  function secret(secretId: string, change: Partial<SavedSecret>): SavedSecret {
    return {
      secretId,
      name: secretId,
      kind: "api_key",
      destinations: ["tools.acme.example"],
      revoked: false,
      ...change,
    };
  }

  const secrets = [
    secret("plain", {}),
    secret("with-port", { destinations: ["Tools.Acme.Example:443"] }),
    secret("revoked", { revoked: true }),
    secret("typed-elsewhere", { kind: "mcp_credential" }),
    secret("other-host", { destinations: ["new.acme.example"] }),
  ];

  function ids(form: CustomConnectorForm) {
    return savedSecretsFor(form, secrets).map((each) => each.id);
  }

  it("are those that may be sent to the address", () => {
    expect(ids(atAddress("key"))).toEqual(["plain", "with-port"]);
    expect(ids(openAddForm(SERVICES))).toEqual([]);
  });

  it("include the connector's own saved secret while it stays on its site", () => {
    const form = openEditForm(
      savedConnector(
        {},
        { secret: { id: SECRET_ID, name: "Acme key", owned: false } },
      ),
    );
    expect(ids(form)).toEqual([SECRET_ID, "plain", "with-port"]);
    expect(ids(typed(form, "https://new.acme.example/mcp"))).toEqual([
      "other-host",
    ]);
  });
});

describe("headers", () => {
  it("says a pasted Authorization header signs in", () => {
    const form = answered(
      pasted(`curl ${ADDRESS} -H "Authorization: Basic ${BASIC_LOGIN}"`),
      "browser",
    );
    expect(form.signIn).toBe("none");
    expect(form.headers.map((row) => headerLine(form, row))).toEqual([
      "Used to sign in",
    ]);
    const browser = chooseSignIn(form, "browser");
    expect(browser.headers.map((row) => headerLine(browser, row))).toEqual([
      "Replaces the browser login",
    ]);
  });

  it("asks for the name of the key's header and goes back to Bearer", () => {
    const form = answered(pasted(`${ADDRESS}\nX-Auth-Token: ${KEY}`), "key");
    expect(shownKeyHeader(form)).toBe("X-Auth-Token");
    const unnamed = submit(typeKeyHeader(form, ""));
    expect(unnamed.form.errors.keyHeader).toBe("Add a name");
    const named = submit(typeKeyHeader(unnamed.form, "Authorization"));
    expect(named.step).toBe("save");
  });

  it("names what is wrong with each row and strips a typed Bearer", () => {
    const start = addHeader(typeKey(atAddress("key"), `Bearer ${KEY}`));
    const owned = submit(typeHeaderName(start, 0, "Host"));
    expect(owned.form.errors.headerName0).toBe("This header can’t be set");

    const unfinished = submit(
      typeHeaderName(addHeader(removeHeader(owned.form, 0)), 1, "X-A"),
    );
    expect(unfinished.form.errors).toEqual({ headerValue1: "Add a value" });
    const filled = typeHeaderValue(unfinished.form, 1, "v1");
    const twice = typeHeaderValue(
      typeHeaderName(addHeader(filled), 2, "x-a"),
      2,
      "v2",
    );
    expect(submit(twice).form.errors).toEqual({
      headerName2: "This name is taken",
    });

    const saved = submit(removeHeader(twice, 2));
    expect(saved.step).toBe("save");
    expect(saved.form.key).toMatchObject({ value: KEY });
  });

  it("lets a header take the key's place, until it is removed", () => {
    const start = addHeader(typeKeyHeader(atAddress("key"), "X-API-Key"));
    const form = typeHeaderValue(
      typeHeaderName(start, 0, "x-api-key"),
      0,
      "v1",
    );
    expect(form.headers.map((row) => headerLine(form, row))).toEqual([
      "Replaces the API key",
    ]);
    expect(submit(form).step).toBe("save");
    expect(submit(removeHeader(form, 0)).form.errors.key).toBe("Paste the key");
  });
});

describe("the name", () => {
  it("must be there and not taken", () => {
    const form = atAddress("none");
    expect(submit(typeName(form, "  ")).form.errors.name).toBe("Add a name");
    expect(submitCustomConnector(form, ["Tools"]).form.errors.name).toBe(
      "This name is taken",
    );
    const own = openEditForm(savedConnector({}, {}));
    expect(submitCustomConnector(own, ["Acme tools"]).step).toBe("save");
  });
});

describe("editing", () => {
  const saved = savedConnector({}, {});

  it("keeps, replaces and keeps again the saved key", () => {
    const form = openEditForm(saved);
    expect(formTitle(form)).toBe("Edit Acme tools");
    expect(submitLabel(form)).toBe("Save");
    expect(canKeepSavedKey(form)).toBe(false);
    const replacing = replaceSavedKey(form);
    expect(canKeepSavedKey(replacing)).toBe(true);
    expect(submit(replacing).form.errors.key).toBe("Paste the key");
    expect(keepSavedKey(replacing).key).toEqual({ kind: "kept" });
  });

  it("drops saved values on a move to another site and offers the key on the way back", () => {
    const moved = typed(openEditForm(saved), "https://new.acme.example/mcp");
    expect(lineTexts(moved)).toContain(
      "New address, saved key and header values cleared",
    );
    expect(canKeepSavedKey(moved)).toBe(false);
    const answeredMove = answered(moved, "key");
    expect(submit(answeredMove).form.errors).toEqual({
      key: "Paste the key",
      headerValue0: "Add a value",
    });

    const back = answered(typed(answeredMove, ADDRESS), "key");
    expect(canKeepSavedKey(back)).toBe(true);
  });

  it("keeps the saved headers when a new key is pasted", () => {
    const form = paste(openEditForm(saved), `${ADDRESS}\nKey: ${KEY}`);
    expect(form.headers).toMatchObject([{ name: "X-Workspace", kept: true }]);
    expect(form.key).toMatchObject({ value: KEY });
    expect(canKeepSavedKey(form)).toBe(true);
  });
});

describe("a service that takes only a key", () => {
  it("asks for the key alone and says it connected", () => {
    const form = openKeyOnlyForm({
      service: "Square",
      name: "Square",
      url: "https://mcp.squareup.com/sse",
    });
    expect(formTitle(form)).toBe("Add Square");
    expect(submit(form).form.errors.key).toBe("Paste the key");
    const ready = submit(typeKey(form, KEY));
    expect(ready.step).toBe("save");
    expect(
      outcomeWords(
        ready.form.name,
        customConnectorOutcome(ready.form, { accepted: true, tools: 1 }),
      ),
    ).toEqual({ title: "Square connected", detail: "1 tool", settled: true });
  });
});

describe("the team line", () => {
  const line = "Works in sandboxes, not on computers";

  it("is shown to a team for a key or a header, and for nothing else", () => {
    const key = atAddress("key");
    const none = atAddress("none");
    expect(teamLine(key, true)).toBe(line);
    expect(teamLine(key, false)).toBeNull();
    expect(teamLine(none, true)).toBeNull();
    expect(teamLine(addHeader(none), true)).toBe(line);
    expect(teamLine(atAddress("browser"), true)).toBeNull();
  });
});

describe("a save that is refused", () => {
  const add = atAddress("key");
  const edit = openEditForm(savedConnector({}, {}));
  const picked = pickSavedSecret(add, SECRET_ID);
  const gone = "You can’t change connectors here any more";
  const addFailed = "Couldn’t add this connector. Try again.";
  const editFailed = "Couldn’t save this connector. Try again.";

  it.each([
    ["a taken name", add, "name_taken", null, { name: "This name is taken" }],
    [
      "a secret for another address",
      picked,
      "secret_destination_mismatch",
      "Acme key",
      { secret: "Acme key can’t be sent to this address" },
    ],
    [
      "a secret that can't be bound",
      picked,
      "secret_not_bindable",
      "Acme key",
      { secret: "Acme key can’t be sent to this address" },
    ],
  ])("marks the field for %s", (_name, form, code, secret, errors) => {
    expect(saveRefused(form, code, secret).errors).toEqual(errors);
  });

  it.each([
    ["forbidden", add, "forbidden", gone],
    ["no right in the environment", add, "environment_action_forbidden", gone],
    [
      "a changed connector",
      edit,
      "revision_conflict",
      "This connector changed. Reopen it to edit.",
    ],
    ["a revision conflict on a create", add, "revision_conflict", addFailed],
    [
      "a secret code with no secret picked",
      add,
      "secret_not_bindable",
      addFailed,
    ],
    ["no code on a create", add, null, addFailed],
    ["no code on an edit", edit, null, editFailed],
  ])("says so under the form for %s", (_name, form, code, message) => {
    expect(saveRefused(form, code, null).formError).toBe(message);
  });
});

it("does not read a box whose hidden secret was half erased", () => {
  const form = pasted(`npx acme-mcp --token ${TOKEN}`);
  const broken = settleBox(typeInBox(form, "npx acme-mcp --token •••4vR8"));
  expect(submit(broken).form.errors.box).toBe("Paste an address or a command");
});
