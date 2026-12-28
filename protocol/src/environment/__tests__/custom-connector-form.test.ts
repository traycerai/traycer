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
  fieldsOpen,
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
  customConnectorDefinition,
  customConnectorOutcome,
  lastTrial,
  patchCredential,
  trialBody,
} from "../custom-connector-form-body";
import { customConnectorCheckBodySchema } from "../custom-connector-requests";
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
  signInLine,
} from "../custom-connector-form-words";
import { GITHUB_ACCOUNT_COPY } from "../connector-installs";
import { shownCommandLine } from "../connector-list";
import { commandWords } from "../custom-connector-paste";
import {
  ADDRESS,
  BASIC_LOGIN,
  DOTTED_KEY,
  HEX_ID,
  JWT,
  KEY,
  LIVE_KEY,
  PASSWORD,
  PEM_LABEL,
  READ_CASES,
  SECRET_ID,
  SERVICES,
  SLASHED_KEY,
  SLASH_KEY,
  TEST_KEY,
  TOKEN,
  UUID,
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
  "correct_horse_battery",
  "my-secret-word",
  "some-secret-word",
  "example-9f8e7d",
  "MY_PASS_WORD",
  "the-hidden-door",
  "hunter22word",
];

/** Secrets under a clear name: a placeholder's shape, and names added since. */
const NAMED_SECRETS: readonly string[] = [
  "npx acme-mcp --password correct_horse_battery",
  "npx acme-mcp --password MY_PASS_WORD",
  "npx acme-mcp --token my-secret-word",
  "npx acme-mcp --token some-secret-word",
  "npx acme-mcp --api-key example-9f8e7d",
  `${ADDRESS}?token=correct_horse_battery`,
  `${ADDRESS}?token=the-hidden-door`,
  "https://hunter22word@tools.acme.example/mcp",
  "npx acme-mcp --pass hunter22word",
  "npx acme-mcp --pwd hunter22word",
  "npx acme-mcp --bearer hunter22word",
  "npx acme-mcp --basic-auth sam:hunter22word",
  "npx acme-mcp --user sam:hunter22word",
  'npx acme-mcp --header "X-Auth: hunter22word"',
  'npx acme-mcp --header "Cookie: session=hunter22word"',
  `${ADDRESS}?pass=hunter22word`,
  `${ADDRESS}?pwd=hunter22word`,
  `${ADDRESS}?jwt=hunter22word`,
  `${ADDRESS}?bearer=hunter22word`,
  `${ADDRESS}?signature=hunter22word`,
  `${ADDRESS}?access_code=hunter22word`,
  "Bearer correct-horse-battery",
  "The key is correct-horse-battery",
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
    "acme-tools",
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
  [`claude mcp add-json acme '{"url":"${ADDRESS}"}'`, "acme"],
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
  ...NAMED_SECRETS.map((text) => [text, null] as const),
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

describe("an invalid connector address", () => {
  const addresses = [
    "https://wrong address.invalid",
    "https://",
    "https://[::1",
    "https://mcp.linear.app:bad/mcp",
    "https://mcp.acme.com:65536",
    "https://bad%host.test",
    "https://256.0.0.1",
    "https:/example.com/mcp",
    "https:///example.com",
    "https://example.com\\mcp",
    "ftp://example.com/mcp",
    "localhost:99999/mcp",
    "tools.acme.example:bad/mcp",
  ];

  it.each(addresses)(
    "keeps a key on the next line after %s out of sight",
    (address) => {
      const key = "acme-test-123";
      const form = pasted(`${address}\n${key}`);
      expect(
        [...readable(form), ...readable(submit(form).form)].join("\n"),
      ).not.toContain(key);
      expect(form.key).toMatchObject({ kind: "typed", value: key });
    },
  );

  it.each(addresses)(
    "keeps %s in the box without checking or saving it",
    (text) => {
      for (const form of [
        pasted(text),
        typedByLetter(text),
        typed(openAddForm(SERVICES), text),
      ]) {
        expect(addressToCheck(form)).toBeNull();
        const result = submit(form);
        expect(result.step).toBe("stopped");
        expect(boxText(result.form)).toBe(text);
        expect(result.form.errors.box).toBe("Enter a valid address");
        expect(result.form.boxOffer).toBeNull();
      }
    },
  );

  it.each([
    'address.invalid Use "acme-test-123" as your API key',
    "address.invalid Use acme-test-123 as your API key",
    "address.invalid\nUse acme-test-123 as your API key",
    "address.invalid here",
    "instructions",
    '"address.invalid"',
    "[address.invalid]",
    "(address.invalid)",
    "address.invalid\nmore",
  ])("keeps the reader's address when refusing prose: %j", (rest) => {
    const form = pasted(`https://wrong ${rest}`);
    const result = submit(form);
    expect(result.step).toBe("stopped");
    for (const state of [form, result.form]) {
      expect(state.box).toBe("https://wrong");
      expect(state.errors.box).toBe("Enter a valid address");
      expect(addressToCheck(state)).toBeNull();
      expect(readable(state).join("\n")).not.toContain("acme-test-123");
    }
    expect(addressToCheck(typed(result.form, ADDRESS))).toBe(ADDRESS);
  });

  it("keeps a quoted key following its label out of the address", () => {
    const form = pasted(
      'https://wrong address.invalid API key: "acme-test-123"',
    );
    expect(form.box).toBe("https://wrong");
    expect(form.key).toMatchObject({ kind: "typed", value: "acme-test-123" });
    expect(form.errors.box).toBeUndefined();
  });

  it.each([
    "address.invalid",
    "tools/mcp",
    "address.invalid:8080/svc?ver=1&x=2#api",
  ])("leaves a split address ending in %s visible", (rest) => {
    const text = `https://wrong ${rest}`;
    expect(pasted(text).box).toBe(text);
  });

  it("does not turn a broken address into a command during an edit", () => {
    const saved = savedConnector(
      { url: null, command: "npx", args: ["tools"] },
      {},
    );
    const stopped = submit(
      typed(openEditForm(saved), "https://wrong address.invalid"),
    );
    expect(stopped.step).toBe("stopped");
    expect(stopped.form.errors.box).toBe("Enter a valid address");
    expect(addressToCheck(typed(stopped.form, ADDRESS))).toBe(ADDRESS);
  });
});

function lineTexts(form: CustomConnectorForm) {
  return boxLines(form).map((line) => line.text);
}

/** An address that was checked and asks for this sign-in. */
function atAddress(signIn: "browser" | "key" | "none" | null) {
  return answered(pasted(ADDRESS), signIn);
}

describe("adding from a paste", () => {
  it.each([
    [
      "https://mcp.acme.com/mcp Bearer sk-test-123456789",
      "https://mcp.acme.com/mcp",
      "sk-test-123456789",
    ],
    [
      "https://mcp.acme.com/mcp?key=abc (use OAuth)",
      "https://mcp.acme.com/mcp?key=abc",
      "",
    ],
    [
      "mcp.acme.com/mcp key: sk-test-123456789",
      "https://mcp.acme.com/mcp",
      "sk-test-123456789",
    ],
    [
      "https://mcp.acme.com/mcp is the server to use.",
      "https://mcp.acme.com/mcp",
      "",
    ],
    [
      "mcp.acme.com: Bearer sk-test-123456789",
      "https://mcp.acme.com",
      "sk-test-123456789",
    ],
    ["mcp.acme.com: use OAuth", "https://mcp.acme.com", ""],
    ["tools.acme.example/bad path", "https://tools.acme.example/bad", ""],
    ["http://localhost:3000/a b", "http://localhost:3000/a", ""],
    [
      "https://wrong Bearer sk-test-123456789",
      "https://wrong",
      "sk-test-123456789",
    ],
  ])(
    "reads a leading address and any separate key from %s",
    (text, address, key) => {
      const form = pasted(text);
      expect(form.box).toBe(address);
      expect(boxText(form)).toBe(address);
      expect(form.key).toMatchObject({ kind: "typed", value: key });
      expect(form.errors.box).toBeUndefined();
    },
  );

  it("chooses the key sign-in for a pasted key, whatever the address asks for", () => {
    const form = answered(
      pasted(`Server: ${ADDRESS}\nYour API key: ${KEY}`),
      "browser",
    );
    expect(form.signIn).toBe("key");
    expect(signInStatus(form)?.text).toBe("API key pasted");
    expect(lineTexts(form)).toContain("Found an address and a key ending ks91");
    expect(submit(chooseSignIn(form, "none")).step).toBe("save");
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
    expect(nextServerLabel(second)).toBe("Add acme too");

    expect(nextServerLabel(two)).toBe("Add playwright too");
    const next = openNextServer(two);
    expect(next?.box).toBe("npx -y @playwright/mcp");
    expect(next === null ? null : nextServerLabel(next)).toBeNull();
  });

  it("hides a key in the host of a pasted server's name and address", () => {
    const two = pasted(
      `https://${KEY}.mcp.acme.example/mcp and https://docs.two.example/mcp`,
    );
    const shown = serverChoices(two).flatMap((choice) => [
      choice.name,
      choice.address,
    ]);
    expect(shown).toHaveLength(4);
    expect(shown.join(" ")).not.toContain(KEY);
    expect(shown[1]).toMatch(/^https:\/\/.*\.mcp\.acme\.example\/mcp$/);
  });

  it("hides a key in a host in the box, and saves the address exactly", () => {
    const address = `https://${KEY}.mcp.acme.example/mcp`;
    const two = answered(
      pasted(`${address} and https://docs.two.example/mcp`),
      "none",
    );
    const chosen = chooseServer(two, 0);
    expect(chosen.box).not.toContain(KEY);
    expect(chosen.box).toMatch(/^https:\/\/.*\.mcp\.acme\.example\/mcp$/);
    const named = typeName(answered(chosen, "none"), "Acme");
    const saved = submit(named);
    expect({ step: saved.step, errors: saved.form.errors }).toEqual({
      step: "save",
      errors: {},
    });
    expect(customConnectorDefinition(saved.form).url).toBe(address);
  });

  it("hides a command's password in the choice of pasted servers", () => {
    const two = pasted(
      `{"mcpServers":{"acme":{"url":"${ADDRESS}"},"local":{"command":"node","args":["server.js","-p","hunter2"]}}}`,
    );
    expect(serverChoices(two)[1]?.address).toBe("node server.js -p ••••");
  });

  it("hides a short password in an address's login", () => {
    const address = "https://sam:pw12@tools.acme.example/mcp";
    const form = pasted(address);
    expect(form.box).toBe("https://sam:••••@tools.acme.example/mcp");
    expect(boxText(form)).toBe(address);
  });

  it("reads an address whose port cannot be as no address", () => {
    const form = settleBox(typeInBox(pasted(""), "localhost:99999"));
    expect(form.target).toBeNull();
  });

  it("gives a pasted key to none of two sites", () => {
    const two = pasted(
      `https://one.acme.example/mcp and https://docs.two.example/mcp\nAuthorization: Bearer ${KEY}`,
    );
    const { form } = submit(answered(chooseServer(two, 1), "none"));
    expect(
      JSON.stringify([trialBody(form), customConnectorDefinition(form)]),
    ).not.toContain(KEY);
    expect(JSON.stringify(patchCredential(form))).not.toContain(KEY);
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
  it.each([
    ["IPv4 loopback", "http://127.0.0.1:4317/mcp"],
    ["IPv6 loopback", "http://[::1]:4317/mcp"],
    ["private IPv4", "http://192.168.1.24:4317/mcp"],
    ["private IPv6", "http://[fd12:3456:789a::5]:4317/mcp"],
    ["local name", "http://mcp-server.local:4317/mcp"],
    ["localhost", "http://localhost:4317/mcp"],
  ])("leaves a %s address unchecked and opens sign-in", (_kind, url) => {
    const form = pasted(url);

    expect(addressToCheck(form)).toBeNull();
    expect(boxLines(form)).toContainEqual({
      tone: "muted",
      text: "Not checked yet",
      busy: false,
      action: null,
    });
    expect(fieldsOpen(form)).toBe(true);
    expect(signInStatus(form)).toEqual({ tone: "muted", text: "Choose one" });
    const ready = submit(chooseSignIn(form, "none"));
    expect(ready.step).toBe("save");
    expect(trialBody(ready.form)).toBeNull();
    expect(customConnectorOutcome(ready.form, null)).toEqual({
      kind: "not-checked",
    });
  });

  it("checks a public numeric address instead of treating its shape as local", () => {
    const url = "http://8.8.8.8:4317/mcp";
    expect(addressToCheck(pasted(url))).toBe(url);
  });

  it("does not check a local address read from a named MCP config", () => {
    const form = pasted(
      '{"mcpServers":{"local":{"url":"http://127.0.0.1:4317/mcp"}}}',
    );

    expect(form.name).toBe("local");
    expect(addressToCheck(form)).toBeNull();
    expect(boxLines(form)).toContainEqual({
      tone: "muted",
      text: "Not checked yet",
      busy: false,
      action: null,
    });
    expect(fieldsOpen(form)).toBe(true);
    expect(signInStatus(form)).toEqual({ tone: "muted", text: "Choose one" });
  });

  it("checks a public address after the box changes from a local address", () => {
    const local = pasted("http://127.0.0.1:4317/mcp");
    const publicForm = typed(local, ADDRESS);

    expect(addressToCheck(publicForm)).toBe(ADDRESS);
  });

  it("leaves a local edit unchecked and does not trial its key", () => {
    const saved = savedConnector(
      { url: "http://127.0.0.1:4317/mcp" },
      { signIn: "key" },
    );
    const form = openEditForm(saved);

    expect(addressToCheck(form)).toBeNull();
    expect(boxLines(form)).toContainEqual({
      tone: "muted",
      text: "Not checked yet",
      busy: false,
      action: null,
    });
    expect(fieldsOpen(form)).toBe(true);
    expect(trialBody(form)).toBeNull();
    expect(trialBody(typeKey(form, "new-local-key"))).toBeNull();
    expect(submit(form).step).toBe("save");
  });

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

  it.each([
    ['cmd /c "exit 1"', ""],
    ["cmd /c npx -y acme-mcp", "Acme"],
    ["cmd.exe /d /v:on /c npx -y acme-mcp", "Acme"],
    ['CMD /C "npx -y acme-mcp"', ""],
    ["powershell -NoProfile -File C:/tools/acme.ps1", "Acme"],
    ['powershell.exe -File "C:\\My Files\\acme.ps1"', ""],
    ["pwsh -Command acme-mcp", "Acme"],
    ['"C:\\Program Files\\Acme\\acme.exe" --stdio', ""],
  ])("takes a Windows command: %s", (line, name) => {
    for (const form of [pasted(line), typed(openAddForm(SERVICES), line)]) {
      expect(form.target).toEqual({ kind: "command" });
      expect(form.name).toBe(name);
      // Pasted backslashes are shown in single quotes: the same words.
      expect(commandWords(form.box)).toEqual(commandWords(line));
      expect(submit(typeName(form, "Acme")).step).toBe("save");
    }
  });

  it.each([
    "PowerShell is a useful tool",
    "PowerShell cannot run scripts.ps1",
    "cmd is the command prompt",
    "cmd uses /c to execute a command",
  ])("takes no sentence for a Windows command: %s", (text) => {
    for (const form of [pasted(text), typed(openAddForm(SERVICES), text)])
      expect(form.target).toBeNull();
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
    expect(stopped.form.errors.box).toBe("Not an address or a command");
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
    expect(back.key).toEqual({ kind: "kept" });
    expect(back.headers).toMatchObject([{ name: "X-Workspace", kept: true }]);
  });

  it("keeps the saved headers when a new key is pasted", () => {
    const form = paste(openEditForm(saved), `${ADDRESS}\nKey: ${KEY}`);
    expect(form.headers).toMatchObject([{ name: "X-Workspace", kept: true }]);
    expect(form.key).toMatchObject({ value: KEY });
    expect(canKeepSavedKey(form)).toBe(true);
  });
});

function editCommand(
  command: string,
  args: readonly string[],
): CustomConnectorForm {
  return openEditForm(
    savedConnector({ url: null, command, args, signIn: null }, {}),
  );
}

/** What a press on Save sends of a form it lets through at once. */
function savedAtOnce(form: CustomConnectorForm) {
  const { step, form: sent } = submit(form);
  expect(step).toBe("save");
  return customConnectorDefinition(sent);
}

/** Put behind the box's text in one change, or a letter at a time. */
const WAYS_TO_ADD: readonly (readonly [
  string,
  (form: CustomConnectorForm, more: string) => CustomConnectorForm,
])[] = [
  ["at once", (form, more) => typed(form, form.box + more)],
  [
    "letter by letter",
    (form, more) =>
      [...more].reduce((next, letter) => typed(next, next.box + letter), form),
  ],
];

describe.each(WAYS_TO_ADD)("a saved command, typed on %s", (_way, addTo) => {
  it.each<[string, readonly string[], string]>([
    [
      "mysql",
      ["-u", "root", `-p${PASSWORD}`, "-h", "db"],
      "mysql -u root -p•••• -h db",
    ],
    [
      "mysql",
      ["-u", "root", "-p", PASSWORD, "-P", "3306"],
      "mysql -u root -p •••• -P 3306",
    ],
    [
      "sh",
      ["-c", `mysql -p'${PASSWORD}' -u root`],
      "sh -c \"mysql -p'••••' -u root\"",
    ],
    ["mysql", ["-p", `a"b'c\\d9x`, "-h", "db"], 'mysql -p "••••" -h db'],
    ["mysql", [`-pa"b'c\\d9x`], 'mysql "-p••••"'],
    // A long password shows no ending. A key by its name still does.
    [
      "acme",
      ["-p", TOKEN, "--token", KEY],
      `acme -p •••• --token ••••${KEY.slice(-4)}`,
    ],
  ])("hides the password of %s %j and saves it", (command, args, shown) => {
    const form = editCommand(command, args);
    expect(form.box).toBe(shown);
    expect(savedAtOnce(form)).toMatchObject({ command, args });

    const longer = addTo(form, " -v");
    expect(longer.box).toBe(`${shown} -v`);
    expect(savedAtOnce(longer)).toMatchObject({
      command,
      args: [...args, "-v"],
    });
  });

  it.each<[string, readonly string[]]>([
    ["my-mcp", ["--url", "https://api.acme.test/mcp", "--readonly"]],
    ["npx", ["mcp-remote", "https://api.acme.test/mcp"]],
    ["acme", ["--token", KEY]],
  ])("stays a command with every argument: %s %j", (command, args) => {
    const form = addTo(editCommand(command, args), " --verbose-log");
    expect(lineTexts(form)).toEqual(["Runs on this environment’s computers"]);
    expect(savedAtOnce(form)).toMatchObject({
      transport: "stdio",
      url: null,
      command,
      args: [...args, "--verbose-log"],
    });
  });
});

describe("a saved command", () => {
  it("leaves a paste into its text to the browser, a key too", () => {
    const form = editCommand("acme", ["--token", "old", "--readonly"]);
    for (const text of [" --debug", KEY, "https://api.acme.test/mcp"])
      expect(pasteIntoBox(form, text, false)).toBeNull();
  });

  const FORWARDER = `npx -y mcp-remote ${ADDRESS}`;
  const over = (text: string) => paste(editCommand("npx", ["old-mcp"]), text);

  it.each<[string, readonly string[], readonly string[]]>([
    [
      `{"mcpServers":{"acme":{"command":"npx","args":["-y","acme-mcp"],"env":{"T":"${KEY}"}}}}`,
      ["-y", "acme-mcp"],
      ["T not saved: commands can’t use keys"],
    ],
    [KEY, ["old-mcp"], ["Key not used"]],
    ["claude mcp add acme -- npx -y new-mcp", ["-y", "new-mcp"], []],
    ["$ npx new-mcp", ["new-mcp"], []],
  ])("is read anew from a paste over all of it: %s", (text, args, warnings) => {
    const form = over(text);
    expect(form.warnings).toEqual(warnings);
    expect(savedAtOnce(form)).toMatchObject({
      transport: "stdio",
      command: "npx",
      args,
    });
  });

  it.each([
    [
      `{"mcpServers":{"acme":{"url":"${ADDRESS}","headers":{"Authorization":"Bearer ${KEY}"}}}}`,
    ],
    [`${ADDRESS}\nKey: ${KEY}`],
    [`${FORWARDER} --header "Authorization: Bearer ${KEY}"`],
  ])("becomes the address and key pasted over all of it: %s", (text) => {
    const { step, form: sent } = submit(answered(over(text), "key"));
    expect(step).toBe("save");
    expect(customConnectorDefinition(sent)).toMatchObject({
      transport: "http",
      url: ADDRESS,
      command: null,
      args: [],
    });
    expect(patchCredential(sent)).toMatchObject({ signIn: "key", pat: KEY });
  });

  it("stays a command when a forwarder is pasted into part of it", () => {
    const form = editCommand("env", ["old-mcp"]);
    expect(pasteIntoBox(form, FORWARDER, false)).toBeNull();
    // What the browser then puts in the box.
    expect(savedAtOnce(typed(form, `env ${FORWARDER}`))).toMatchObject({
      transport: "stdio",
      command: "env",
      args: ["npx", "-y", "mcp-remote", ADDRESS],
    });
  });

  it("becomes an address once the whole box is one", () => {
    const form = editCommand("npx", ["mcp-remote", ADDRESS]);
    const { step, form: sent } = submit(answered(typed(form, ADDRESS), "none"));
    expect(step).toBe("save");
    expect(customConnectorDefinition(sent)).toMatchObject({
      transport: "http",
      url: ADDRESS,
      command: null,
      args: [],
    });
  });
});

describe("a command's password, in the list and in Edit", () => {
  /** A key that stands where a variable's name does. */
  const NAMED_KEY = [
    "ghp_",
    "aB3dE9fG12hJ",
    "4kLmN7pQ8rS5",
    "tUvWx2yZ6bCd",
  ].join("");

  function shownIn(command: string, args: readonly string[]) {
    const form = editCommand(command, args);
    expect(savedAtOnce(form)).toMatchObject({ command, args });
    return [shownCommandLine(command, args), form.box];
  }

  it.each<[string, readonly string[], string]>([
    [
      "a short value",
      ["server.js", "--password", "abcde"],
      "node server.js --password ••••",
    ],
    [
      "one letter, only where the value stands",
      ["server.js", "--password", "e", "--x", "e"],
      "node server.js --password •••• --x e",
    ],
    [
      "one digit in an address",
      ["https://x.test/mcp?token=1&page=1"],
      "node https://x.test/mcp?token=••••&page=1",
    ],
    [
      "no variable",
      ["server.js", "--password", "$TOK", "--token", "${TOK}"],
      "node server.js --password $TOK --token ${TOK}",
    ],
  ])("after its own name, hides %s", (_name, args, line) => {
    expect(shownIn("node", args)).toEqual([line, line]);
  });

  it.each([
    "npx -y acme-mcp --max-tokens 4096 --auth none",
    "npx acme-mcp --token-limit 500",
    "npx acme-mcp --token-type jwt",
    "npx acme-mcp --sort-key name",
    "npx acme-mcp --require-token true",
    "npx acme-mcp --secret-store aws",
    "docker run -e MAX_TOKENS=4096 acme/mcp",
    "docker run -e PLAYWRIGHT_BROWSER=chromium acme/mcp",
    "docker run -e API_TIMEOUT=30000 acme/mcp",
    "docker run --env=NODE_ENV=production acme/mcp",
    "npx acme-mcp --viewportSize=1280x720",
    "npx acme-mcp --bypass proxy1",
    "npx acme-mcp --server.port 8080",
    "npx acme-mcp --auth.type oauth",
  ])("leaves a plain setting readable: %s", (line) => {
    const [command = "", ...args] = commandWords(line);
    expect(shownIn(command, args)).toEqual([line, line]);
  });

  it.each<[readonly string[], string]>([
    [["--password", "abc"], "--password ••••"],
    [["DB_PASSWORD=abc"], "DB_PASSWORD=••••"],
    [["--api-key", "abc"], "--api-key ••••"],
    [["--secret-key", "ab"], "--secret-key ••••"],
    [["--header", "X-Api-Key: a"], '--header "X-Api-Key: ••••"'],
    [["--json", '{"token":"q"}'], `--json '{"token":"••••"}'`],
    [["-e", "API_KEY=zq7x"], "-e API_KEY=••••"],
    [["--env=DB_PASSWORD=hunter22"], "--env=DB_PASSWORD=••••"],
    ...["--dbpass", "--db.password", "--mypwd", "--userpass"].flatMap(
      (name): [readonly string[], string][] => [
        [[name, "abc"], `${name} ••••`],
        [[name, "hunter22"], `${name} ••••`],
      ],
    ),
    [["-e", `${NAMED_KEY}=x`], "-e ••••Cd=x"],
  ])("hides only the secret of %j", (args, shown) => {
    const line = `acme-mcp ${shown}`;
    expect(shownIn("acme-mcp", args)).toEqual([line, line]);
  });

  it.each<[string, readonly string[], string]>([
    [
      "mysql",
      ["-u", "root", "-pa1", "--dir", "/data1"],
      "mysql -u root -p•••• --dir /data1",
    ],
    [
      "sh",
      ["-c", "mysql -pa1 --dir /data1"],
      'sh -c "mysql -p•••• --dir /data1"',
    ],
    ["tool", ["-p", "a1", "--name", "a1"], "tool -p •••• --name ••••"],
  ])(
    "is hidden in Edit only as a word when it is short: %s %j",
    (command, args, line) => {
      const [, box] = shownIn(command, args);
      expect(box).toBe(line);
    },
  );

  it.each<[readonly string[], string]>([
    [["--call", "acme-mcp -p hunter2"], 'npx --call "acme-mcp -p ••••"'],
    [["--call=acme-mcp -p hunter2"], 'npx "--call=acme-mcp -p ••••"'],
  ])("is hidden in the script of npx %j", (args, line) => {
    expect(shownIn("npx", args)).toEqual([line, line]);
  });

  it("is hidden in the script of PowerShell -C", () => {
    const line = 'PowerShell -C "acme -p ••••"';
    expect(shownIn("PowerShell", ["-C", "acme -p hunter2"])).toEqual([
      line,
      line,
    ]);
  });

  it.each(["sh -c", "pwsh -Command", "cmd /c"])(
    "is hidden between a script's own quotes, typed after %s",
    (shell) => {
      const line = `${shell} "acme --token \\"hunter'2 x\\" --stdio"`;
      const { box } = typed(openAddForm(SERVICES), line);
      expect(box).toBe(`${shell} "acme --token \\"••••\\" --stdio"`);
    },
  );

  it("is hidden in JSON inside quotes, as it is typed", () => {
    const line =
      'npx acme --config "{\\"token\\":\\"hunter2\\",\\"mode\\":\\"on\\"}"';
    expect(typed(openAddForm(SERVICES), line).box).toBe(
      line.replace("hunter2", "••••"),
    );
  });

  it("leaves the folder after git -C readable", () => {
    const line = 'git -C "/tmp/demo -p backup" status';
    expect(shownIn("git", ["-C", "/tmp/demo -p backup", "status"])).toEqual([
      line,
      line,
    ]);
  });

  it("is hidden in the script of cmd /c", () => {
    const line = 'cmd /c "npx acme -p ••••"';
    expect(shownIn("cmd", ["/c", "npx acme -p hunter2"])).toEqual([line, line]);
  });

  it("is hidden whole when a script escapes the quotes in it", () => {
    const script = 'tool -p "alpha \\"beta gamma\\" delta" --readonly';
    for (const shown of shownIn("sh", ["-c", script])) {
      expect(shown).not.toMatch(/alpha|beta|gamma|delta/);
      expect(shown).toContain("--readonly");
    }
  });
});

describe("an erased part of a hidden value", () => {
  /** Made up, and put together here so the secret scan sees no whole token. */
  const TOKEN = `--token=${["abcd", "1234", "efgh"].join("")}`;
  const LONG = ["acme", "--password=hunter2", TOKEN];
  const SHORT = ["acme", "--password=hunter2", "--token=p4ssw0rd"];

  it.each<[string, readonly string[], string, string]>([
    ["the last character of an ending", LONG, "••••efgh", "••••efg"],
    ["a character inside an ending", LONG, "••••efgh", "••••efh"],
    ["the first character of an ending", LONG, "••••efgh", "••••fgh"],
    ["a dot of the longer of two marks", SHORT, "=•••••", "=••••"],
  ])("stops a save: %s", (_name, args, shown, left) => {
    const form = editCommand("npx", args);
    expect(form.box).toContain(shown);
    const { step, form: stopped } = submit(
      typed(form, form.box.replace(shown, left)),
    );
    expect(step).toBe("stopped");
    expect(stopped.errors).toEqual({ box: "Paste an address or a command" });
  });

  it("is not seen when a whole option goes with its value", () => {
    const form = editCommand("npx", LONG);
    const without = typed(form, form.box.replace(" --password=••••", ""));
    expect(savedAtOnce(without)).toMatchObject({
      args: ["acme", TOKEN],
    });
  });

  it("is not seen when only the name changes", () => {
    const renamed = typeName(editCommand("npx", LONG), "Acme work");
    expect(savedAtOnce(renamed)).toMatchObject({ args: LONG });
  });
});

describe("a variable in a saved command", () => {
  const notSaved = (name: string) =>
    `${name} not saved: commands can’t use keys`;

  it.each<[string, string, readonly string[], string, readonly string[]]>([
    [
      "in front of the program",
      "npx",
      ["-y", "acme-mcp"],
      `ACME_TOKEN=${KEY} npx -y acme-mcp`,
      ["-y", "acme-mcp"],
    ],
    [
      "of a container",
      "docker",
      ["run", "-i", "--rm", "acme/mcp"],
      `docker run -i --rm -e ACME_TOKEN=${KEY} acme/mcp`,
      ["run", "-i", "--rm", "acme/mcp"],
    ],
    [
      "of a container, in one word",
      "docker",
      ["run", "acme/mcp"],
      `docker run --env=ACME_TOKEN=${KEY} acme/mcp`,
      ["run", "acme/mcp"],
    ],
    [
      "beside one that was saved",
      "docker",
      ["run", "-e", "MODE=fast", "acme/mcp"],
      `docker run -e MODE=fast -e ACME_TOKEN=${KEY} acme/mcp`,
      ["run", "-e", "MODE=fast", "acme/mcp"],
    ],
    [
      "in a shell's script",
      "sh",
      ["-c", "acme-mcp --stdio"],
      `sh -c "ACME_TOKEN=${KEY} acme-mcp --stdio"`,
      ["-c", "acme-mcp --stdio"],
    ],
    [
      "whose name alone was saved",
      "docker",
      ["run", "-e", "ACME_TOKEN", "acme/mcp"],
      `docker run -e ACME_TOKEN=${KEY} acme/mcp`,
      ["run", "-e", "ACME_TOKEN", "acme/mcp"],
    ],
    [
      "in front of mcp-remote",
      "npx",
      ["-y", "mcp-remote", ADDRESS],
      `ACME_TOKEN=${KEY} npx -y mcp-remote ${ADDRESS}`,
      ["-y", "mcp-remote", ADDRESS],
    ],
    [
      "in front of supergateway",
      "npx",
      ["-y", "supergateway", "--sse", ADDRESS],
      `ACME_TOKEN=${KEY} npx -y supergateway --sse ${ADDRESS}`,
      ["-y", "supergateway", "--sse", ADDRESS],
    ],
    [
      "of a container that forwards",
      "docker",
      ["run", "mcp-remote", ADDRESS],
      `docker run -e ACME_TOKEN=${KEY} mcp-remote ${ADDRESS}`,
      ["run", "mcp-remote", ADDRESS],
    ],
  ])(
    "is left out when it was typed in, and named: %s",
    (_where, command, args, text, sent) => {
      const form = typed(editCommand(command, args), text);
      expect(form.box).not.toContain(KEY);
      expect(form.warnings).toEqual([notSaved("ACME_TOKEN")]);

      const { step, form: ready } = submit(form);
      expect(step).toBe("save");
      expect(ready.warnings).toEqual([notSaved("ACME_TOKEN")]);
      expect(customConnectorDefinition(ready)).toMatchObject({
        transport: "stdio",
        command,
        args: sent,
      });
      expect(boxText(ready)).not.toContain(KEY);
    },
  );

  it.each<[string, string, string]>([
    [
      "in single quotes",
      `docker run -i --rm -v "$(pwd)":/w acme/mcp`,
      `sh -c 'docker run -i --rm -e ACME_TOKEN=${KEY} -v "$(pwd)":/w acme/mcp'`,
    ],
    [
      "in double quotes",
      `docker run --rm -v "$HOME/my files":/w acme/mcp`,
      `sh -c "docker run --rm -e ACME_TOKEN=${KEY} -v \\"\\$HOME/my files\\":/w acme/mcp"`,
    ],
    [
      "in double quotes, in one word",
      `docker run --rm acme/mcp "*.ts"`,
      `sh -c "docker run --rm --env=ACME_TOKEN=${KEY} acme/mcp \\"*.ts\\""`,
    ],
    [
      "quoted with its name",
      "docker run --rm acme/mcp",
      `sh -c "docker run --rm -e \\"ACME_TOKEN=${KEY}\\" acme/mcp"`,
    ],
    [
      "whose value has a space",
      "docker run --rm acme/mcp",
      `sh -c "docker run --rm -e ACME_TOKEN=\\"${KEY} two\\" acme/mcp"`,
    ],
  ])(
    "goes alone from a script, whose rest stays as written: %s",
    (_where, script, text) => {
      const form = typed(editCommand("sh", ["-c", script]), text);
      expect(form.box).not.toContain(KEY);
      expect(form.warnings).toEqual([notSaved("ACME_TOKEN")]);
      expect(savedAtOnce(form)).toMatchObject({
        command: "sh",
        args: ["-c", script],
      });
    },
  );

  it("stops a press made before its line was shown, once", () => {
    const live = typeInBox(
      editCommand("npx", ["-y", "acme-mcp"]),
      `ACME_TOKEN=${KEY} npx -y acme-mcp`,
    );
    const { step, form } = submit(live);
    expect(step).toBe("stopped");
    expect(form.warnings).toEqual([notSaved("ACME_TOKEN")]);
    expect(savedAtOnce(form)).toMatchObject({
      command: "npx",
      args: ["-y", "acme-mcp"],
    });
  });

  it.each<[string, readonly string[], string, readonly string[]]>([
    [
      "docker",
      ["run", "-i", "-e", "MODE=fast", "acme/mcp"],
      "docker run -i -e MODE=slow acme/mcp",
      ["run", "-i", "-e", "MODE=slow", "acme/mcp"],
    ],
    [
      "sh",
      ["-c", "MODE=fast acme-mcp"],
      'sh -c "MODE=slow acme-mcp"',
      ["-c", "MODE=slow acme-mcp"],
    ],
  ])(
    "takes its new value when it was saved with one: %s %j",
    (command, args, text, sent) => {
      const form = typed(editCommand(command, args), text);
      expect(form.warnings).toEqual([]);
      expect(savedAtOnce(form)).toMatchObject({ command, args: sent });
    },
  );

  it.each<[string, readonly string[], string]>([
    ["a bare name", ["run", "-e", "REGION", "acme/mcp"], " -v"],
    ["an empty value", ["run", "-e", "REGION=", "acme/mcp"], " -v"],
    ["a new bare name", ["run", "acme/mcp"], " -e REGION"],
  ])("is sent as it stands, unnamed, for %s", (_name, args, more) => {
    const saved = editCommand("docker", args);
    const live = typeInBox(saved, saved.box + more);
    expect(settleBox(live).warnings).toEqual([]);
    expect(savedAtOnce(live)).toMatchObject({
      command: "docker",
      args: [...args, ...more.trim().split(" ")],
    });
  });
});

it.each([
  ["Paste one command only", " | cat"],
  ["This command is too long", ` ${"x".repeat(4097)}`],
])("keeps a command's password hidden under %s", (message, more) => {
  const form = editCommand("mysql", ["-u", "root", "-phunter2"]);
  const { step, form: stopped } = submit(typed(form, form.box + more));
  expect(step).toBe("stopped");
  expect(stopped.errors).toEqual({ box: message });
  expect(stopped.box).toBe(`mysql -u root -p••••${more}`);
});

describe("a saved address that becomes a command", () => {
  const NOT_USED = ["Key not used", "Headers not used"];
  const command = "npx -y acme-mcp";
  const edit = () => openEditForm(savedConnector({}, {}));

  it("says first that its saved key and headers are not used, then saves without them", () => {
    const stopped = submit(typeInBox(edit(), command));
    expect(stopped.step).toBe("stopped");
    expect(stopped.form.errors).toEqual({});
    expect(lineTexts(stopped.form)).toEqual(expect.arrayContaining(NOT_USED));

    expect(savedAtOnce(stopped.form)).toMatchObject({
      transport: "stdio",
      url: null,
      command: "npx",
    });
    expect(patchCredential(submit(stopped.form).form)).toEqual({
      pat: null,
      customHeaders: null,
    });
  });

  it("saves on the first press when the lines were there before it", () => {
    const settled = typed(edit(), command);
    expect(lineTexts(settled)).toEqual(expect.arrayContaining(NOT_USED));
    expect(submit(settled).step).toBe("save");
  });

  it("names only what it holds", () => {
    const keyOnly = openEditForm(savedConnector({}, { headerNames: [] }));
    expect(typed(keyOnly, command).warnings).toEqual(["Key not used"]);
    const headerOnly = openEditForm(
      savedConnector({}, { signIn: "none", secret: null }),
    );
    expect(typed(headerOnly, command).warnings).toEqual(["Headers not used"]);
  });
});

describe("a service that takes only a key", () => {
  it("asks for the key alone and says it connected", () => {
    const form = openKeyOnlyForm({
      service: "Square",
      name: "Square",
      url: "https://mcp.squareup.com/sse",
      signIn: null,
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

/** The address answered for, then the sign-in chosen by hand. */
function signingIn(url: string, signIn: "browser" | "key" | "none") {
  return chooseSignIn(answered(pasted(url), "none"), signIn);
}

function withHeader(form: CustomConnectorForm) {
  const id = form.nextHeaderId;
  return typeHeaderValue(
    typeHeaderName(addHeader(form), id, "X-Workspace"),
    id,
    "acme",
  );
}

describe("the line under the sign-in choices", () => {
  const sandboxes = "Works in sandboxes, not on computers";
  const computers = "Works on computers, not in sandboxes";
  const neither = "Won’t work with this address";
  /** Addresses a sandbox takes no header for. */
  const PLAIN = ADDRESS.replace(/^https:/u, "http:");
  const LOGIN = `https://sam:${PASSWORD}@tools.acme.example/mcp`;
  const HASH = `${ADDRESS}#tools`;
  const LOCAL = "https://localhost:4321/mcp";

  it.each<[string, CustomConnectorForm, string | null, string | null]>([
    ["a default key", signingIn(ADDRESS, "key"), sandboxes, null],
    ["no login and no header", signingIn(ADDRESS, "none"), null, null],
    ["a header", withHeader(signingIn(ADDRESS, "none")), sandboxes, null],
    [
      "a header over http",
      withHeader(signingIn(PLAIN, "none")),
      neither,
      computers,
    ],
    [
      "a header beside a login in the address",
      withHeader(signingIn(LOGIN, "none")),
      neither,
      computers,
    ],
    [
      "a header beside a # in the address",
      withHeader(signingIn(HASH, "none")),
      neither,
      computers,
    ],
    ["a default key over http", signingIn(PLAIN, "key"), sandboxes, null],
    [
      "a key in its own header over http",
      typeKeyHeader(signingIn(PLAIN, "key"), "X-API-Key"),
      neither,
      computers,
    ],
    [
      "a default key to a server on a computer",
      chooseSignIn(pasted(LOCAL), "key"),
      neither,
      computers,
    ],
    [
      "a header to a server on a computer",
      withHeader(chooseSignIn(pasted(LOCAL), "none")),
      neither,
      computers,
    ],
    [
      "no login to a server on a computer",
      chooseSignIn(pasted(LOCAL), "none"),
      null,
      null,
    ],
    [
      "a browser login with a header over http",
      withHeader(signingIn(PLAIN, "browser")),
      null,
      null,
    ],
    [
      "a browser login with a header to a server on a computer",
      withHeader(chooseSignIn(pasted(LOCAL), "browser")),
      neither,
      null,
    ],
    [
      "a browser login to a server on a computer",
      chooseSignIn(pasted(LOCAL), "browser"),
      null,
      null,
    ],
  ])("for %s", (_name, form, team, personal) => {
    expect(signInLine(form, true)).toBe(team);
    expect(signInLine(form, false)).toBe(personal);
  });

  it("never stops a save", () => {
    const form = withHeader(signingIn(PLAIN, "none"));
    expect(submit(form).step).toBe("save");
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
    [
      "a browser login the connector does not offer",
      signingIn(ADDRESS, "browser"),
      "oauth_not_enabled",
      null,
      { signIn: "This connector doesn’t offer a browser login" },
    ],
    [
      "a browser login that isn't set up",
      signingIn(ADDRESS, "browser"),
      "oauth_client_unconfigured",
      null,
      { signIn: "No browser login here. Use an API key" },
    ],
    [
      "a key in the way of a browser login",
      chooseSignIn(edit, "browser"),
      "connector_credential_conflict",
      null,
      { signIn: "Remove the key and headers to use this login" },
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
    [
      "a credential conflict without a browser login",
      add,
      "connector_credential_conflict",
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

const NEW_SITE = "https://new.other.example/mcp";
const NEW_SITE_CLEARED = /^New address, .+ cleared$/;

/** What an edit holds on to of the saved connector's values. */
function savedValues(form: CustomConnectorForm) {
  return {
    key: form.key,
    kept: form.headers.map((row) => row.kept),
  };
}

describe("a move to another site, whatever the box held in between", () => {
  const edit = () => openEditForm(savedConnector({}, {}));
  const added = () =>
    answered(pasted(`${ADDRESS}\nAPI key: ${KEY}\nX-Workspace: acme`), "key");
  const marked = () =>
    answered(pasted(`${ADDRESS}?api_key=${TOKEN}\nX-Workspace: acme`), "none");

  it.each([
    ["nothing", ""],
    ["a service name", "linear"],
    ["a command", "npx -y acme-mcp"],
  ])("clears the saved values of an edit after %s", (_name, between) => {
    const moved = answered(typed(typed(edit(), between), NEW_SITE), "key");
    expect(lineTexts(moved)).toContain(
      "New address, saved key and header values cleared",
    );
    expect(submit(moved).form.errors).toEqual({
      key: "Paste the key",
      headerValue0: "Add a value",
    });
  });

  it.each([
    ["nothing", ""],
    ["a service name", "linear"],
    ["a command", "npx -y acme-mcp"],
  ])("clears a pasted key and header after %s", (_name, between) => {
    const moved = answered(typed(typed(added(), between), NEW_SITE), "key");
    expect(moved.key).toMatchObject({ value: "" });
    expect(moved.headers.map((row) => row.value)).toEqual([""]);
    expect(lineTexts(moved)).toContain(
      "New address, key and header values cleared",
    );
  });

  it("clears a header after half a hidden secret was erased", () => {
    const start = marked();
    const broken = typed(start, start.box.slice(0, -2));
    const moved = answered(typed(broken, NEW_SITE), "none");
    expect(moved.headers.map((row) => row.value)).toEqual([""]);
    expect(lineTexts(moved).some((line) => NEW_SITE_CLEARED.test(line))).toBe(
      true,
    );
  });

  it("clears a picked secret, with the box emptied in between", () => {
    const picked = pickSavedSecret(atAddress("key"), SECRET_ID);
    const moved = answered(typed(typed(picked, ""), NEW_SITE), "key");
    expect(moved.key).toMatchObject({ kind: "typed", value: "" });
    expect(lineTexts(moved).some((line) => NEW_SITE_CLEARED.test(line))).toBe(
      true,
    );
  });

  it("clears a key that was pasted before its address was checked", () => {
    const first = answered(typed(pasted(KEY), ADDRESS), "key");
    const moved = answered(typed(first, NEW_SITE), "key");
    expect(moved.key).toMatchObject({ value: "" });
  });

  it("drops two keys that were not chosen between", () => {
    const two = answered(
      pasted(`${ADDRESS}\nLive key: ${LIVE_KEY}\nTest key: ${TEST_KEY}`),
      "key",
    );
    const moved = answered(typed(two, NEW_SITE), "key");
    expect(moved.keys).toEqual([]);
  });

  it("clears a key that was chosen between two", () => {
    const two = answered(
      pasted(`${ADDRESS}\nLive key: ${LIVE_KEY}\nTest key: ${TEST_KEY}`),
      "key",
    );
    const chosen = chooseKey(two, 1);
    expect(chosen.key).toMatchObject({ value: TEST_KEY });
    const moved = answered(typed(chosen, NEW_SITE), "key");
    expect(moved.key).toMatchObject({ value: "" });
  });

  it("keeps everything when the box is emptied and the same site pasted", () => {
    const back = paste(typed(edit(), ""), `${ADDRESS}/v2`);
    expect(savedValues(back)).toEqual(savedValues(edit()));
    expect(lineTexts(back).some((line) => NEW_SITE_CLEARED.test(line))).toBe(
      false,
    );
  });

  it("says what was cleared when another site is pasted over an edit", () => {
    expect(lineTexts(paste(edit(), NEW_SITE))).toContain(
      "New address, saved key and header values cleared",
    );
  });

  it.each([
    ["typed", typed],
    ["pasted", paste],
  ])("shows them as saved again when the saved site is %s", (_name, back) => {
    const moved = answered(typed(edit(), NEW_SITE), "key");
    expect(savedValues(back(moved, ADDRESS))).toEqual(savedValues(edit()));
  });
});

describe("a name never holds a secret", () => {
  it.each([
    [`sh -c "ACME_TOKEN=${KEY} acme-mcp"`, "Acme"],
    [`sh -c "export ACME_TOKEN=${KEY}; npx acme-mcp"`, ""],
    [`python -c "import acme; acme.run('${TOKEN}')"`, ""],
    ["npx --token hunter2x acme-mcp", "Acme"],
    ['npx --password "correct horse battery" acme-mcp', "Acme"],
    [`deno run https://sam:${TOKEN}@x.example/mcp.ts`, ""],
    [`npx https://x.example/pkg?token=${KEY}`, ""],
  ])("names %s %j", (text, name) => {
    expect(pasted(text).name).toBe(name);
    expect(typed(openAddForm(SERVICES), text).name).toBe(name);
  });

  it("takes the address's name over a given one that holds a key", () => {
    const form = pasted(`claude mcp add "acme ${KEY}" ${ADDRESS}`);
    expect(form.name).toBe("");
    expect(answered(form, "key").name).toBe("Tools");
  });
});

describe("a key's label never holds another key", () => {
  it.each([
    ["Test token a1b2c3d4, live token e5f6g7h8", ["a1b2c3d4", "e5f6g7h8"]],
    ["key a1b2c3d4 or key e5f6g7h8", ["a1b2c3d4", "e5f6g7h8"]],
    [
      `login sam pw hunter22 key ${KEY}\nkey ${TOKEN}`,
      ["hunter22", KEY, TOKEN],
    ],
  ])("%s", (text, secrets) => {
    const form = answered(pasted(`${ADDRESS}\n${text}`), "key");
    const labels = keyChoices(form)
      .map((choice) => choice.label)
      .join("\n");
    expect(form.keys.length).toBeGreaterThan(1);
    expect(secrets.filter((secret) => labels.includes(secret))).toEqual([]);
  });
});

describe("what hiding does not change", () => {
  it("takes a snake_case value after its label as the key", () => {
    const form = pasted(`${ADDRESS}\nAPI key: correct_horse_battery`);
    expect(form.key).toMatchObject({ value: "correct_horse_battery" });
  });

  it("does not call a placeholder a key in the address", () => {
    const form = answered(pasted(`${ADDRESS}?api_key=YOUR_KEY`), "key");
    expect(signInStatus(form)?.text).not.toBe("Key is in the address");
    expect(form.signIn).toBe("key");
  });
});

describe("a program's path", () => {
  const PATHS = [
    "/home/sam1234/bin/acme-mcp",
    "/opt/acme/server2024",
    "~/bin/acme2024",
    "C:/Users/sam1234/acme.exe",
    `/srv/${HEX_ID.slice(0, 12)}/acme-mcp`,
  ];

  it("is a command on a lowercase drive, with its arguments", () => {
    const line = "c:\\tools\\acme-mcp.exe --stdio";
    expect(pasted(line).target).toEqual({ kind: "command" });
  });

  it.each(PATHS)("is a command on a new form: %s", (path) => {
    for (const form of [pasted(path), typed(openAddForm(SERVICES), path)]) {
      expect(form.box).toBe(path);
      expect(form.target).toEqual({ kind: "command" });
      expect(form.key).toMatchObject({ value: "" });
    }
  });

  it.each(PATHS)("takes the place of a saved command: %s", (path) => {
    const edit = openEditForm({
      ...savedConnector({ url: null, command: "npx", args: ["acme-mcp"] }, {}),
      signIn: null,
    });
    const form = typed(edit, path);
    expect(form.box).toBe(path);
    const { step, form: sent } = submit(form);
    expect(step).toBe("save");
    expect(customConnectorDefinition(sent)).toMatchObject({
      command: path,
      args: [],
    });
  });

  it("is not a key that starts with a slash", () => {
    for (const form of [
      pasted(SLASH_KEY),
      typed(openAddForm(SERVICES), SLASH_KEY),
    ])
      expect(form.key).toMatchObject({ value: SLASH_KEY });
  });
});

describe("a UUID", () => {
  it("is hidden in an address and saved whole", () => {
    const address = `https://eu2.acme.example/mcp/api/v1/u/${UUID}/sse`;
    const form = answered(pasted(address), "none");
    expect(form.box).not.toContain(UUID.slice(0, -4));
    const { step, form: sent } = submit(form);
    expect(step).toBe("save");
    expect(customConnectorDefinition(sent).url).toBe(address);
  });

  it("stays readable in a command", () => {
    const command = `npx acme-mcp --id ${UUID}`;
    expect(pasted(command).box).toBe(command);
  });
});

/** Before the pause that settles the box. */
function lettersOf(text: string): CustomConnectorForm {
  let form = openAddForm(SERVICES);
  for (const letter of text) form = typeInBox(form, form.box + letter);
  return form;
}

function typedByLetter(text: string): CustomConnectorForm {
  return settleBox(lettersOf(text));
}

describe("a key that came before its address", () => {
  it.each([
    [KEY, null],
    [`x-api-key: ${KEY}`, "x-api-key"],
  ])("stays when the address is pasted after %s", (text, keyHeader) => {
    const form = answered(paste(pasted(text), ADDRESS), "none");
    expect(form.key).toMatchObject({ value: KEY });
    expect(form.keyHeader).toBe(keyHeader);
    expect(form.signIn).toBe("key");
  });

  it("is named as not used when a command is pasted", () => {
    const form = paste(pasted(KEY), "npx -y acme-mcp");
    expect(lineTexts(form)).toContain("Key not used");
  });

  it("is used in an edit of a connector saved with no login", () => {
    const edit = openEditForm(
      savedConnector({}, { signIn: "none", secret: null, headerNames: [] }),
    );
    const form = typed(paste(typed(edit, ""), KEY), ADDRESS);
    const { step, form: sent } = submit(answered(form, "none"));
    expect(step).toBe("save");
    expect(sent.signIn).toBe("key");
    expect(patchCredential(sent)).toMatchObject({ pat: KEY });
  });
});

it("names the headers a service has no use for", () => {
  const form = pasted('curl https://mcp.linear.app/mcp -H "X-Team: acme"');
  expect(form.target).toMatchObject({ kind: "service" });
  expect(lineTexts(form)).toContain("Headers not used");
});

it("brings the saved key back for a pasted server without one", () => {
  const two = paste(
    openEditForm(savedConnector({}, {})),
    `{"mcpServers":{"a":{"url":"${ADDRESS}","headers":{"Authorization":"Bearer ${KEY}"}},"b":{"url":"${ADDRESS}/v2"}}}`,
  );
  expect(two.key).toMatchObject({ value: KEY });
  expect(chooseServer(two, 1).key).toEqual({ kind: "kept" });
});

describe("text that arrives at once", () => {
  it.each([
    {
      shape: "Claude or Cursor mcpServers JSON",
      text: `{"mcpServers":{"claude-5":{"command":"npx","args":["-y","@acme/mcp"]}}}`,
      expected: { name: "claude-5", command: "npx", args: ["-y", "@acme/mcp"] },
    },
    {
      shape: "VS Code servers JSON",
      text: `{"servers":{"vscode-2":{"type":"http","url":"${ADDRESS}"}}}`,
      expected: { name: "vscode-2", url: ADDRESS },
    },
    {
      shape: "Codex TOML",
      text: `[mcp_servers.codex-3]\ncommand = "uvx"\nargs = ["acme-server"]`,
      expected: { name: "codex-3", command: "uvx", args: ["acme-server"] },
    },
    {
      shape: "bare server JSON",
      text: `{"type":"http","url":"${ADDRESS}"}`,
      expected: { name: "", url: ADDRESS },
    },
    {
      shape: "two servers in one paste",
      text: `{"mcpServers":{"first-4":{"url":"${ADDRESS}"},"second-8":{"command":"npx","args":["second"]}}}`,
      expected: { name: "first-4", url: ADDRESS },
    },
    {
      shape: "plain command line",
      text: "npx -y acme-mcp",
      expected: { name: "Acme", command: "npx", args: ["-y", "acme-mcp"] },
    },
    {
      shape: "QA missing command name",
      text: `{"mcpServers":{"QAJ685Missing":{"command":"npx-qa-jira685-missing","args":[]}}}`,
      expected: {
        name: "QAJ685Missing",
        command: "npx-qa-jira685-missing",
        args: [],
      },
    },
    {
      shape: "QA shell command",
      text: `{"mcpServers":{"QAJ685Shell":{"command":"sh","args":["-c","exit 1"]}}}`,
      expected: {
        name: "QAJ685Shell",
        command: "sh",
        args: ["-c", "exit 1"],
      },
    },
    {
      shape: "launcher with mcp-remote as an ordinary argument",
      text: `{"mcpServers":{"remote-launcher":{"command":"npx","args":["-y","mcp-remote","acme-package"]}}}`,
      expected: {
        name: "remote-launcher",
        command: "npx",
        args: ["-y", "mcp-remote", "acme-package"],
      },
    },
    {
      shape: "command whose env is not saved",
      text: `{"mcpServers":{"env-command":{"command":"npx","args":["-y","acme-mcp"],"env":{"ACME_TOKEN":"${KEY}"}}}}`,
      expected: {
        name: "env-command",
        command: "npx",
        args: ["-y", "acme-mcp"],
      },
    },
    {
      shape: "QA URL config",
      text: `{"mcpServers":{"QAJ685Url":{"url":"http://127.0.0.1:49513/mcp"}}}`,
      expected: { name: "QAJ685Url", url: "http://127.0.0.1:49513/mcp" },
    },
  ])("pastes $shape with exact form values", ({ text, expected }) => {
    const form = paste(openAddForm(SERVICES), text);
    expect(form.name).toBe(expected.name);
    expect(form.key).toMatchObject({ kind: "typed", value: "" });
    if ("url" in expected) {
      expect(form.target).toMatchObject({ url: expected.url });
      return;
    }
    const result = submit(form);
    expect(result.step).toBe("save");
    expect(customConnectorDefinition(result.form)).toMatchObject(expected);
  });

  it("keeps a literal config label ahead of a command-derived name", () => {
    const form = paste(
      openAddForm(SERVICES),
      '{"mcpServers":{"api-tools-2025":{"command":"npx","args":["acme-mcp"]}}}',
    );
    const result = submit(form);

    expect(result.step).toBe("save");
    expect(customConnectorDefinition(result.form)).toEqual({
      name: "api-tools-2025",
      transport: "stdio",
      url: null,
      command: "npx",
      args: ["acme-mcp"],
    });
  });

  it("converts mcp-remote after the npx separator and resolves its env header", () => {
    const url = "https://mcp.example/mcp";
    const form = paste(
      openAddForm(SERVICES),
      JSON.stringify({
        mcpServers: {
          "remote-tools-1": {
            command: "npx",
            args: [
              "--",
              "mcp-remote",
              url,
              "--header",
              "X-Workspace: ${REGION}",
            ],
            env: { REGION: "eu" },
          },
        },
      }),
    );

    expect(form.target).toMatchObject({ kind: "web", url });
    expect(form.headers).toMatchObject([{ name: "X-Workspace", value: "eu" }]);
    expect(customConnectorDefinition(form)).toEqual({
      name: "remote-tools-1",
      transport: "http",
      url,
      command: null,
      args: [],
    });
  });

  it("keeps both pasted servers available with their literal names", () => {
    const form = paste(
      openAddForm(SERVICES),
      `{"mcpServers":{"first-4":{"url":"${ADDRESS}"},"second-8":{"command":"npx","args":["second"]}}}`,
    );

    expect(form.servers).toHaveLength(2);
    expect(form.name).toBe("first-4");
    expect(chooseServer(form, 1).name).toBe("second-8");
    expect(
      customConnectorDefinition(submit(chooseServer(form, 1)).form),
    ).toMatchObject({
      name: "second-8",
      command: "npx",
      args: ["second"],
      url: null,
    });
  });

  it.each([
    ["a literal URL", ADDRESS, ADDRESS, []],
    [
      "curl with a header",
      `curl ${ADDRESS} -H "X-Workspace: acme"`,
      ADDRESS,
      [{ name: "X-Workspace", value: "acme" }],
    ],
  ] as const)(
    "pastes %s as the exact web address and headers",
    (_shape, text, url, headers) => {
      const form = paste(openAddForm(SERVICES), text);
      expect(form.target).toMatchObject({ url });
      expect(boxText(form)).toBe(url);
      expect(form.headers).toMatchObject(headers);
    },
  );

  it("converts configured mcp-remote and supergateway entries with the literal name and resolved header", () => {
    const text = JSON.stringify({
      mcpServers: {
        QAJ685Forwarder: {
          command: "npx",
          args: [
            "-y",
            "mcp-remote",
            ADDRESS,
            "--header",
            "Authorization: Bearer ${TOKEN}",
            "--header",
            "X-Workspace: ${REGION}",
          ],
          env: { TOKEN: KEY, REGION: "eu" },
        },
        QAJ685Gateway: {
          command: "npx",
          args: ["-y", "supergateway", "--sse", ADDRESS],
          env: { REGION: "eu" },
        },
      },
    });
    const form = paste(openAddForm(SERVICES), text);
    expect(form.name).toBe("QAJ685Forwarder");
    expect(form.key).toMatchObject({ value: KEY });
    expect(form.headers).toMatchObject([{ name: "X-Workspace", value: "eu" }]);
    expect(form.servers).toHaveLength(2);
    expect(customConnectorDefinition(form)).toMatchObject({
      transport: "http",
      url: ADDRESS,
      command: null,
      args: [],
    });
    expect(chooseServer(form, 1).name).toBe("QAJ685Gateway");
    expect(chooseServer(form, 1).target).toMatchObject({
      kind: "web",
      url: ADDRESS,
    });
  });

  it.each([
    {
      shape: "positional arguments, options and a cut off value",
      text: '{"command":"node","args":["--stdio","--password","basil',
      masked: '{"command":"node","args":["••••","•••••","••••••',
    },
    {
      shape: "single-quoted command line",
      text: "{'command':'acme -p basil'",
      masked: "{'command':'••••'",
    },
    {
      shape: "a command string with escaped quotes",
      text: String.raw`{"command":"acme -p \"1234 basil\""`,
      masked: '{"command":"••••"',
    },
    {
      shape: "TOML command with escaped quotes",
      text: '[mcp_servers.acme]\ncommand = "acme -p \\"1234 basil\\"',
      masked: '[mcp_servers.acme]\ncommand = "••••',
    },
    {
      shape: "an inline command with a path",
      text: '{"command":["/usr/bin/node","--token=basil"]',
      masked: '{"command":["/usr/bin/node","••••"]',
    },
    {
      shape: "a malformed TOML heading with a credential",
      text: '[mcp_servers.acme\nurl = "https://tools.acme.example/mcp"\nhttp_headers = { "X-API-Key" = "basil" }',
      masked:
        '[mcp_servers.acme\nurl = "https://tools.acme.example••••"\nhttp_headers = { "X-API-Key" = "•••••" }',
    },
    {
      shape: "an unclosed TOML command string",
      text: '[mcp_servers.acme]\ncommand = "npx',
      masked: '[mcp_servers.acme]\ncommand = "npx',
    },
    {
      shape: "an address with user info and a query",
      text: '{"url":"https://alice:basil@tools.example:8080/private?x=2"',
      masked: '{"url":"https://••••@tools.example:8080•••••"',
    },
    {
      shape: "an address cut off inside a possible login",
      text: '{"url":"https://basil',
      masked: '{"url":"https://••••',
    },
    {
      shape:
        "a nested server, unknown value and env entries named after other fields",
      text: '{"mcpServers":{"acme":{"command":"node","other":"basil","env":{"command":"echo","url":"https://private.example/"',
      masked:
        '{"mcpServers":{"acme":{"command":"node","other":"••••","env":{"command":"•••••","url":"••••••"',
    },
    {
      shape: "TOML header section",
      text: '[mcp_servers.acme.http_headers]\ncommand = "basil',
      masked: '[mcp_servers.acme.http_headers]\ncommand = "••••',
    },
    {
      shape: "a value whose position is unclear",
      text: '{"command":"node", "basil"',
      masked: '{"command":"node", "••••"',
    },
  ])("keeps $shape editable with values hidden", ({ text, masked }) => {
    const form = paste(openAddForm(SERVICES), text);
    const result = submit(form);

    expect(result.step).toBe("stopped");
    expect(lineTexts(result.form)).toContain("Couldn't read this config.");
    expect(boxText(result.form)).toBe(text);
    expect(result.form.box).toBe(masked);
  });

  it.each(["-u", "--user"])(
    "hides the complete %s login in incomplete JSON",
    (option) => {
      const text = JSON.stringify({
        command: "curl",
        args: [option, "sam:basil", ADDRESS],
      }).slice(0, -1);
      const form = paste(openAddForm([]), text);
      expect(form.box).toBe(
        '{"command":"curl","args":["••••","•••••","••••••"]',
      );
      expect(boxText(form)).toBe(text);
    },
  );

  it.each([
    '[mcp_servers.acme]\ncommand = "node"\n[mcp_servers.acme.env]\nVALUE = ',
    '[mcp_servers.acme]\nurl = "https://example.org"\n[mcp_servers.acme.http_headers]\nX-Workspace = ',
    '[mcp_servers.acme]\ncommand = "node"\nargs = [',
  ])("hides every cut of a multiline TOML value after %s", (prefix) => {
    for (const quote of ['"""', "'''"]) {
      for (const value of [
        "basil\nrosemary",
        "\n" + SLASHED_KEY + "\nrosemary",
      ]) {
        const open = prefix + quote;
        const text = open + value + quote + (prefix.endsWith("[") ? "]" : "");
        const end = open.length + value.length + quote.length;
        for (let cut = 1; cut <= text.length; cut += 1) {
          const broken = text.slice(0, cut);
          const form = paste(openAddForm([]), broken);
          if (form.target === null) expect(boxText(form)).toBe(broken);
          if (cut > open.length) {
            expect(form.target).toBeNull();
            expect(form.box).toBe(
              open +
                "••••" +
                (cut < end ? "" : broken.slice(end - quote.length)),
            );
          }
        }
      }
    }
  });

  // Last column counts cuts that displayed a complete credential on main
  // (acd1c0db). Compare the same inputs, including cuts inside escapes.
  it.each([
    ["JSON positional", '{"command":"node","args":[', "]", 0],
    ["JSON option", '{"command":"node","args":["--data",', "]", 0],
    ["JSON env", '{"command":"node","env":{"VALUE":', "}", 0],
    [
      "JSON header",
      '{"url":"https://example.org","headers":{"X-Workspace":',
      "}",
      0,
    ],
    ["JSON address", '{"url":"https://example.org/', "", 4],
    [
      "TOML positional",
      '[mcp_servers.acme]\ncommand = "node"\nargs = [',
      "",
      0,
    ],
    [
      "TOML option",
      '[mcp_servers.acme]\ncommand = "node"\nargs = ["--data", ',
      "",
      0,
    ],
    [
      "TOML env",
      '[mcp_servers.acme]\ncommand = "node"\nenv = { VALUE = ',
      "",
      0,
    ],
    [
      "TOML header",
      '[mcp_servers.acme]\nurl = "https://example.org"\nhttp_headers = { "X-Workspace" = ',
      "",
      0,
    ],
    [
      "TOML address",
      '[mcp_servers.acme]\nurl = "https://example.org/',
      "",
      355,
    ],
  ] as const)(
    "keeps each incomplete %s paste editable and masked",
    (shape, prefix, suffix, exposedOnMain) => {
      const credentials = [
        KEY,
        TEST_KEY,
        LIVE_KEY,
        TOKEN,
        DOTTED_KEY,
        SLASHED_KEY,
        SLASH_KEY,
        HEX_ID,
        UUID,
        JWT,
        BASIC_LOGIN,
        PASSWORD,
        SECRET_ID,
      ];
      const address = shape.endsWith("address");
      let exposed = 0;
      for (const credential of credentials) {
        let value: string = credential;
        for (let level = 0; level <= 3; level += 1) {
          const literal = JSON.stringify(value);
          const text =
            prefix + (address ? literal.slice(1, -1) : literal) + suffix;
          const start = text.indexOf(credential);
          const before = prefix.replace('"--data"', '"••••"');
          const mark = prefix.includes('"--data"') ? "•••••" : "••••";
          const shown = address
            ? before.slice(0, -1) + mark
            : before + '"' + mark;
          for (let cut = 1; cut <= text.length; cut += 1) {
            const broken = text.slice(0, cut);
            const form = paste(openAddForm([]), broken);
            if (form.target === null) expect(boxText(form)).toBe(broken);
            if (form.box.includes(credential)) exposed++;
            if (cut > start) {
              expect(form.target).toBeNull();
              expect(form.box).toBe(
                shown + broken.slice(prefix.length + literal.length - 1),
              );
            }
          }
          value = JSON.stringify({ id: value });
        }
      }
      expect(exposed).toBeLessThanOrEqual(exposedOnMain);
    },
  );

  it("hides an env value after a placeholder in an unfinished config", () => {
    const text =
      '{"mcpServers":{"tools":{"env":{"A":"${NAME}","B":"private value"}';
    const form = paste(openAddForm(SERVICES), text);
    expect(form.box).not.toContain("private value");
    expect(boxText(form)).toBe(text);
  });

  it("asks for an address or command when submitted with ordinary prose", () => {
    const result = submit(paste(openAddForm(SERVICES), "Please connect Acme"));

    expect(result.step).toBe("stopped");
    expect(result.form.errors.box).toBe("Paste an address or a command");
  });

  it("restores each argument when the missing braces are typed after the masks", () => {
    const broken = paste(
      openAddForm(SERVICES),
      `{"mcpServers":{"acme":{"command":"npx","args":["-y","acme-mcp"]}`,
    );
    const stopped = submit(broken);
    expect(stopped.step).toBe("stopped");
    expect(lineTexts(stopped.form)).toContain("Couldn't read this config.");

    expect(stopped.form.box).toContain('["••••","•••••"]');
    const first = typed(stopped.form, stopped.form.box + "}");
    const corrected = typed(first, first.box + "}");
    const saved = submit(corrected);

    expect(saved.step).toBe("save");
    expect(lineTexts(saved.form)).not.toContain("Couldn't read this config.");
    expect(customConnectorDefinition(saved.form)).toMatchObject({
      name: "acme",
      command: "npx",
      args: ["-y", "acme-mcp"],
      url: null,
    });
  });

  it("is a command without the prompt before it", () => {
    const form = typed(openAddForm(SERVICES), "$ npx -y acme-mcp");
    expect(form.box).toBe("npx -y acme-mcp");
  });

  it("gives only the key of a variable", () => {
    const form = typed(openAddForm(SERVICES), `ACME_TOKEN=${KEY}`);
    expect(form.key).toMatchObject({ value: KEY });
  });

  it.each([
    [
      `ACME_TOKEN=${KEY} npx acme-mcp`,
      "npx acme-mcp",
      "ACME_TOKEN not saved: commands can’t use keys",
    ],
    [
      `docker run -i -e ACME_TOKEN=${KEY} acme/mcp`,
      "docker run -i -e ACME_TOKEN acme/mcp",
      "ACME_TOKEN not saved: commands can’t use keys",
    ],
  ])("reads %s as a paste is read", (text, box, line) => {
    const form = typed(openAddForm(SERVICES), text);
    expect(form.box).toBe(box);
    expect(lineTexts(form)).toContain(line);
  });

  it("says what a command's config held only when nothing in it was left out", () => {
    const linesOf = (server: object) =>
      lineTexts(
        typed(
          openAddForm(SERVICES),
          JSON.stringify({ mcpServers: { acme: server } }),
        ),
      );
    const runs = "Runs on this environment’s computers";
    const command = { command: "npx", args: ["-y", "acme-mcp"] };
    expect(linesOf(command)).toEqual([runs, "Found a command and a name"]);
    expect(linesOf({ ...command, env: { ACME_TOKEN: KEY } })).toEqual([
      runs,
      "ACME_TOKEN not saved: commands can’t use keys",
    ]);
  });

  it.each([
    [`curl ${ADDRESS} -H "X-API-Key: ${KEY}"`, ADDRESS, "X-API-Key"],
    [
      `claude mcp add acme ${ADDRESS} --header "X-API-Key: ${KEY}"`,
      ADDRESS,
      "X-API-Key",
    ],
    [`API key: ${KEY}`, "", null],
  ])("moves the key of %s into its field", (text, box, keyHeader) => {
    const form = typed(openAddForm(SERVICES), text);
    expect(form.box).toBe(box);
    expect(form.key).toMatchObject({ value: KEY });
    expect(form.keyHeader).toBe(keyHeader);
  });
});

describe("text typed letter by letter", () => {
  it.each([
    [
      `ACME_TOKEN=${KEY} npx acme-mcp`,
      "ACME_TOKEN not saved: commands can’t use keys",
      ["npx", "acme-mcp"],
    ],
    [
      `docker run -i -e ACME_TOKEN=${KEY} acme/mcp`,
      "ACME_TOKEN not saved: commands can’t use keys",
      ["docker", "run", "-i", "-e", "ACME_TOKEN", "acme/mcp"],
    ],
  ])(
    "is saved once the form has said what it drops: %s",
    (text, line, words) => {
      const early = submit(lettersOf(text));
      expect(early.step).toBe("stopped");
      expect(lineTexts(early.form)).toContain(line);

      const settled = typedByLetter(text);
      expect(boxText(settled)).toBe(text);
      expect(settled.box).not.toContain(KEY);
      expect(lineTexts(settled)).toContain(line);

      for (const { step, form } of [submit(early.form), submit(settled)]) {
        expect(step).toBe("save");
        const { command, args } = customConnectorDefinition(form);
        expect([command, ...args]).toEqual(words);
      }
    },
  );

  it.each([
    `curl ${ADDRESS} -H "X-API-Key: ${KEY}"`,
    `API key: ${KEY}`,
    `ACME_TOKEN=${KEY}`,
    `claude mcp add acme ${ADDRESS} --header "X-API-Key: ${KEY}"`,
  ])("hides the key where it stands, and Add reads %s", (text) => {
    const form = typedByLetter(text);
    expect(boxText(form)).toBe(text);
    expect(form.box).not.toContain(KEY);
    const read = submit(form).form;
    expect(read.key).toMatchObject({ value: KEY });
    expect(read.box).not.toContain("curl");
    expect(read.box).not.toContain("claude");
  });
});

it("stops Add once when reading a web address left a key out", () => {
  const first = submit(typedByLetter(`curl ${ADDRESS} -b "session=${KEY}"`));
  expect(first.step).toBe("stopped");
  expect(first.form.errors).toEqual({});
  expect(lineTexts(first.form)).toContain("Key found, not used");
  expect(submit(first.form).step).toBe("waiting");
  expect(submit(answered(first.form, "none")).step).toBe("save");
});

/** Everything of a paste that the form would send or offer. */
function held(form: CustomConnectorForm): string {
  return JSON.stringify([form.key, form.headers, form.keys]);
}

describe("nothing secret in a paste is dropped silently", () => {
  const KEY_NOT_USED = /^Key found, not used$/;
  const SOMETHING_NOT_USED = /found, not used$/;
  const both = [TOKEN, KEY];
  const basic = (secret: string) =>
    Buffer.from(`sam:${secret}`).toString("base64");

  it.each<[string, readonly string[], RegExp]>([
    [
      `{"mcpServers":{"acme":{"url":"${ADDRESS}","headers":{"apikey":"${TOKEN}","Authorization":"Bearer ${KEY}"}}}}`,
      both,
      KEY_NOT_USED,
    ],
    [
      `${ADDRESS}\napikey: ${TOKEN}\nAuthorization: Bearer ${KEY}`,
      both,
      KEY_NOT_USED,
    ],
    [
      `gemini mcp add --transport http acme ${ADDRESS} --header "apikey: ${TOKEN}" -H "Authorization: Bearer ${KEY}"`,
      both,
      KEY_NOT_USED,
    ],
    [
      `[mcp_servers.acme]\nurl = "${ADDRESS}"\nbearer_token = "${KEY}"\nhttp_headers = { "X-API-Key" = "${TOKEN}" }`,
      both,
      KEY_NOT_USED,
    ],
    [
      `{"url":"${ADDRESS}","authorization_token":"${KEY}"}`,
      [KEY],
      KEY_NOT_USED,
    ],
    [`{"url":"${ADDRESS}","apiKey":"${KEY}"}`, [KEY], KEY_NOT_USED],
    [
      `{"url":"${ADDRESS}","auth":{"CLIENT_SECRET":"${TOKEN}"}}`,
      [TOKEN],
      SOMETHING_NOT_USED,
    ],
    [
      `{"mcpServers":{"acme":{"url":"${ADDRESS}","env":{"ACME_TOKEN":"${KEY}"}}}}`,
      [KEY],
      KEY_NOT_USED,
    ],
    [
      `npx -y mcp-remote ${ADDRESS} --header=X-API-Key:${KEY}`,
      [KEY],
      KEY_NOT_USED,
    ],
    [
      `{"mcpServers":{"acme":{"command":"npx","args":["mcp-remote","${ADDRESS}"],"env":{"ACME_TOKEN":"${KEY}"}}}}`,
      [KEY],
      KEY_NOT_USED,
    ],
    [`curl ${ADDRESS} --oauth2-bearer ${KEY}`, [KEY], KEY_NOT_USED],
    [`curl ${ADDRESS} --user=sam:${TOKEN}`, [TOKEN], SOMETHING_NOT_USED],
    [`curl ${ADDRESS} -usam:${TOKEN}`, [TOKEN], SOMETHING_NOT_USED],
    [`curl ${ADDRESS} -b "session=${KEY}"`, [KEY], KEY_NOT_USED],
    [
      `claude mcp add acme ${ADDRESS} -e ACME_TOKEN=${KEY}`,
      [KEY],
      KEY_NOT_USED,
    ],
    [
      `claude mcp add acme ${ADDRESS} --client-secret ${TOKEN}`,
      [TOKEN],
      SOMETHING_NOT_USED,
    ],
    [
      `Hi,\n{"mcpServers":{"acme":{"url":"${ADDRESS}","headers":{"Authorization":"Bearer YOUR_API_KEY"}}}}\nYour API key: ${KEY}`,
      [KEY],
      KEY_NOT_USED,
    ],
    [
      `${ADDRESS}\nUsername: sam\nPassword: ${PASSWORD}\nAPI key: ${KEY}`,
      [KEY],
      KEY_NOT_USED,
    ],
  ])("reads or names each secret of %s", (text, secrets, line) => {
    const form = pasted(text);
    const said = lineTexts(form).some((each) => line.test(each));
    const lost = secrets.filter(
      (secret) =>
        !held(form).includes(secret) && !held(form).includes(basic(secret)),
    );
    expect(said ? [] : lost).toEqual([]);
  });
});

describe("a connector signed in through the browser", () => {
  const address = "Disconnect it before changing the address";
  const signIn = "Disconnect it before changing the sign-in";

  function browser(connected: boolean) {
    return openEditForm(
      savedConnector(
        { connected },
        { signIn: "browser", secret: null, headerNames: [] },
      ),
    );
  }

  /** Where a refusal can be read on the form. */
  function refusals(form: CustomConnectorForm) {
    return [form.formError, ...Object.values(form.errors)];
  }

  it.each([`${ADDRESS}/v2`, NEW_SITE])(
    "may not move to %s, and says so before and after Save",
    (url) => {
      const moved = typed(browser(true), url);
      expect(lineTexts(moved)).toContain(address);
      expect(submit(answered(moved, "browser")).step).toBe("stopped");
      expect(
        refusals(saveRefused(moved, "connector_connected", null)),
      ).toContain(address);
    },
  );

  it("may not change its sign-in", () => {
    const changed = chooseSignIn(browser(true), "none");
    expect(signInLine(changed, false)).toBe(signIn);
    expect(submit(changed).step).toBe("stopped");
    expect(
      refusals(saveRefused(changed, "connector_connected", null)),
    ).toContain(signIn);
  });

  it.each([
    ["typed", typed],
    ["pasted", paste],
  ])("is as it was once its own address is %s again", (_name, back) => {
    const moved = answered(back(browser(true), NEW_SITE), "key");
    // No answer: the sign-in is the saved one, not one that was detected.
    const form = answered(back(moved, ADDRESS), null);
    expect(form.signIn).toBe("browser");
    expect(lineTexts(form)).not.toContain(address);
    expect(signInLine(form, false)).toBeNull();
    const { step, form: sent } = submit(form);
    expect(step).toBe("save");
    expect(patchCredential(sent)).toStrictEqual({});
  });

  it("may change both while it is not signed in", () => {
    const moved = typed(browser(false), `${ADDRESS}/v2`);
    expect(lineTexts(moved)).not.toContain(address);
    const changed = chooseSignIn(answered(moved, "browser"), "none");
    expect(signInLine(changed, false)).toBeNull();
    expect(submit(changed).step).toBe("save");
  });
});

describe("the sign-in an address answers", () => {
  const withId = (signIn: "browser" | "key" | "none" | null) =>
    answered(
      pasted(`https://acme.example/api/2.0/mcp/genie/${HEX_ID}`),
      signIn,
    );

  it("is browser login even when the address holds something hidden", () => {
    expect(withId("browser").signIn).toBe("browser");
  });

  it("is an API key even when the address holds something hidden", () => {
    const form = withId("key");
    expect(form.signIn).toBe("key");
    expect(signInStatus(form)?.text).toBe("API key detected");
    const { step, form: stopped } = submit(form);
    expect(step).toBe("stopped");
    expect(stopped.errors).toEqual({ key: "Paste the key" });
  });

  it("does not say the key is in an address that asks for one", () => {
    const form = chooseSignIn(withId("key"), "none");
    expect(signInStatus(form)?.text).toBe("API key detected");
  });

  it.each(["none", null] as const)(
    "is none when the address holds the key and the check says %s",
    (signIn) => {
      const form = withId(signIn);
      expect(form.signIn).toBe("none");
      expect(signInStatus(form)?.text).toBe("Key is in the address");
    },
  );

  it.each(["browser", "key"] as const)(
    "is selected when a command is edited into an address that asks for %s",
    (asked) => {
      const command = openEditForm({
        ...savedConnector(
          { url: null, command: "npx", args: ["acme-mcp"] },
          {},
        ),
        signIn: null,
      });
      const form = answered(typed(command, ADDRESS), asked);
      expect(form.signIn).toBe(asked);
    },
  );
});

/** A form that submit lets through, or the errors that stopped it. */
function outcomeOf(form: CustomConnectorForm) {
  const { step, form: next } = submit(form);
  return step === "save" ? "save" : next.errors;
}

describe("limits", () => {
  const keyed = (length: number) =>
    typeKey(atAddress("key"), "k".repeat(length));
  const headed = (value: string) =>
    typeHeaderValue(
      typeHeaderName(addHeader(atAddress("none")), 0, "X-A"),
      0,
      value,
    );
  const named = (length: number) =>
    typeName(atAddress("none"), "n".repeat(length));
  const commanded = (count: number) =>
    pasted(
      `npx ${Array.from({ length: count }, (_, index) => `a${index}`).join(" ")}`,
    );
  const longAddress = (length: number) =>
    typed(
      openAddForm([]),
      `${ADDRESS}/${"a/".repeat(length)}`.slice(0, length),
    );
  const addressed = (length: number) => answered(longAddress(length), "none");

  it.each([
    ["a key", keyed(4096), "save"],
    ["a long key", keyed(4097), { key: "This key is too long" }],
    ["a header value", headed("v".repeat(8192)), "save"],
    [
      "a long header value",
      headed("v".repeat(8193)),
      { headerValue0: "This value is too long" },
    ],
    ["a name", named(128), "save"],
    ["a long name", named(129), { name: "This name is too long" }],
    ["64 arguments", commanded(64), "save"],
    ["65 arguments", commanded(65), { box: "This command is too long" }],
    ["an address", addressed(2048), "save"],
    [
      "a key with a line break",
      typeKey(atAddress("key"), "line\nbreak"),
      { key: "This key can’t be sent" },
    ],
    [
      "a key with a curly quote",
      typeKey(atAddress("key"), "ab“cd"),
      { key: "This key can’t be sent" },
    ],
    [
      "a header value with a line break",
      headed("line\nbreak"),
      { headerValue0: "This value can’t be sent" },
    ],
    [
      "a header value with a curly quote",
      headed("ab“cd"),
      { headerValue0: "This value can’t be sent" },
    ],
  ])("%s", (_name, form, expected) => {
    expect(outcomeOf(form)).toEqual(expected);
  });

  it("stops an address over 2,048 characters", () => {
    expect(submit(longAddress(2049)).step).toBe("stopped");
  });

  it.each([
    ["a key at the limit", keyed(4096)],
    ["a header value at the limit", headed("v".repeat(8192))],
  ])("tries %s with a body authn's schema takes", (_name, form) => {
    const body = trialBody(submit(form).form);
    expect(body).not.toBeNull();
    expect(customConnectorCheckBodySchema.parse(body)).toEqual(body);
  });

  it("checks an address at the limit with a body authn's schema takes", () => {
    const body = { url: addressToCheck(longAddress(2048)) };
    expect(body.url).toHaveLength(2048);
    expect(customConnectorCheckBodySchema.parse(body)).toEqual(body);
  });
});

it("says when the headers of a connector without a key were refused", () => {
  const form = submit(withHeader(atAddress("none"))).form;
  expect(
    outcomeWords(
      form.name,
      customConnectorOutcome(form, { accepted: false, tools: null }),
    ).detail,
  ).toBe("Headers refused");
});

it("leaves an untouched command with a backslash before a line break as saved", () => {
  const args = ["one\\\ntwo", "last"];
  const form = openEditForm({
    ...savedConnector({ url: null, command: "acme", args }, {}),
    signIn: null,
  });
  expect(customConnectorDefinition(submit(form).form)).toMatchObject({
    command: "acme",
    args,
  });
});

it.each([
  ["pasted", pasted],
  ["typed", (text: string) => typed(openAddForm(SERVICES), text)],
])("shows the command behind a key in a shell script, %s", (_name, enter) => {
  const form = enter(`bash -lc "ACME_TOKEN=${KEY} npx acme-mcp && true"`);
  expect(form.box).not.toContain(KEY);
  expect(form.box).toContain("npx acme-mcp && true");
});

it.each([
  [
    "another address of a connected browser connector",
    () =>
      typed(
        openEditForm({
          ...savedConnector({ url: ADDRESS }, { signIn: "browser" }),
          connected: true,
        }),
        "https://api.other.test/mcp",
      ),
    "https://api.other.test/mcp",
    "Disconnect it before changing the address",
  ],
  [
    "a command that only installs",
    () => typed(openAddForm([]), "npm install @acme/mcp"),
    "npm install @acme/mcp",
    "This only installs it",
  ],
  [
    "GitHub's address where GitHub isn't offered",
    () => typed(openAddForm([]), "https://api.githubcopilot.com/mcp/"),
    "https://api.githubcopilot.com/mcp/",
    GITHUB_ACCOUNT_COPY.reserved,
  ],
])("keeps %s readable when it is refused", (_name, open, text, line) => {
  const { form, step } = submit(open());
  expect(step).toBe("stopped");
  expect(form.errors.box).toBe(line);
  expect(form.box).toBe(text);
});
