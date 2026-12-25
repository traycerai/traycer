import { describe, expect, it } from "vitest";
import {
  addHeader,
  chooseSignIn,
  openAddForm,
  openEditForm,
  openKeyOnlyForm,
  pickSavedSecret,
  removeHeader,
  replaceHeaderValue,
  submitCustomConnector,
  typeHeaderName,
  typeHeaderValue,
  typeKey,
  typeKeyHeader,
  typeName,
  type CustomConnectorForm,
} from "../custom-connector-form";
import {
  createCredential,
  customConnectorDefinition,
  patchAddedCredential,
  patchCredential,
  trialBody,
} from "../custom-connector-form-body";
import {
  customConnectorCheckBodySchema,
  customConnectorCredentialPatchSchema,
  type CustomConnectorSignIn,
} from "../custom-connector-requests";
import {
  ADDRESS,
  KEY,
  SECRET_ID,
  SERVICES,
  answered,
  pasted,
  savedConnector,
  typed,
} from "./custom-connector-fixtures";

const OTHER_SECRET_ID = "22222222-2222-4222-8222-222222222222";

/** Add or Save pressed on a form that nothing is missing from. */
function saved(form: CustomConnectorForm): CustomConnectorForm {
  const result = submitCustomConnector(form, []);
  expect(result.form.errors).toEqual({});
  expect(result.step).toBe("save");
  return result.form;
}

/** The body of a test before the save, held to the wire schema. */
function trial(form: CustomConnectorForm) {
  const body = trialBody(form);
  if (body !== null)
    expect(customConnectorCheckBodySchema.parse(body)).toEqual(body);
  return body;
}

/** The credential part of an edit, held to the wire schema. */
function patch(form: CustomConnectorForm) {
  const body = patchCredential(form);
  if (Object.keys(body).length > 0)
    expect(customConnectorCredentialPatchSchema.parse(body)).toEqual(body);
  return body;
}

function withHeader(form: CustomConnectorForm): CustomConnectorForm {
  const id = form.nextHeaderId;
  return typeHeaderValue(
    typeHeaderName(addHeader(form), id, "X-Workspace"),
    id,
    "acme",
  );
}

interface SignInRow {
  readonly name: string;
  readonly signIn: CustomConnectorSignIn;
  readonly fill: (form: CustomConnectorForm) => CustomConnectorForm;
  /** Beside `pat` and `customHeaders` on a create. */
  readonly create: {
    readonly pat?: string;
    readonly patSecretId?: string;
    readonly keyHeader?: string;
    readonly oauth?: true;
  };
  /** Beside `signIn` and the header changes on an edit. */
  readonly patch: {
    readonly keyHeader?: string | null;
    readonly pat?: string;
    readonly patSecretId?: string;
  };
  /** Null when nothing is tried. Headers go beside it. */
  readonly trial: {
    readonly key?: string;
    readonly secretId?: string;
    readonly keyHeader?: string | null;
  } | null;
}

const SIGN_IN_ROWS: readonly SignInRow[] = [
  {
    name: "a typed key as Bearer",
    signIn: "key",
    fill: (form) => typeKey(form, KEY),
    create: { pat: KEY },
    patch: { keyHeader: null, pat: KEY },
    trial: { key: KEY, keyHeader: null },
  },
  {
    name: "a typed key in X-API-Key",
    signIn: "key",
    fill: (form) => typeKeyHeader(typeKey(form, KEY), "X-API-Key"),
    create: { pat: KEY, keyHeader: "X-API-Key" },
    patch: { keyHeader: "X-API-Key", pat: KEY },
    trial: { key: KEY, keyHeader: "X-API-Key" },
  },
  {
    name: "a saved secret as Bearer",
    signIn: "key",
    fill: (form) => pickSavedSecret(form, OTHER_SECRET_ID),
    create: { patSecretId: OTHER_SECRET_ID },
    patch: { keyHeader: null, patSecretId: OTHER_SECRET_ID },
    trial: { secretId: OTHER_SECRET_ID, keyHeader: null },
  },
  {
    name: "a saved secret in another header",
    signIn: "key",
    fill: (form) =>
      typeKeyHeader(pickSavedSecret(form, OTHER_SECRET_ID), "X-API-Key"),
    create: { patSecretId: OTHER_SECRET_ID, keyHeader: "X-API-Key" },
    patch: { keyHeader: "X-API-Key", patSecretId: OTHER_SECRET_ID },
    trial: { secretId: OTHER_SECRET_ID, keyHeader: "X-API-Key" },
  },
  {
    name: "a browser login",
    signIn: "browser",
    fill: (form) => form,
    create: { oauth: true },
    patch: {},
    trial: null,
  },
];

const HEADERS: Readonly<Record<string, string>> = { "X-Workspace": "acme" };

describe.each(SIGN_IN_ROWS)("with $name", (row) => {
  it.each([false, true])("is created (extra header: %s)", (header) => {
    const chosen = row.fill(
      chooseSignIn(answered(pasted(ADDRESS), "none"), row.signIn),
    );
    const form = saved(header ? withHeader(chosen) : chosen);

    expect(createCredential(form)).toStrictEqual({
      pat: null,
      customHeaders: header ? HEADERS : null,
      ...row.create,
    });
    expect(trial(form)).toStrictEqual(
      row.trial === null
        ? null
        : {
            url: ADDRESS,
            ...row.trial,
            ...(header ? { headers: HEADERS } : {}),
          },
    );
  });

  it.each([false, true])("is edited to (extra header: %s)", (header) => {
    const before = openEditForm(
      savedConnector(
        {},
        {
          signIn: row.signIn === "browser" ? "none" : "browser",
          secret: null,
          headerNames: [],
        },
      ),
    );
    const chosen = row.fill(chooseSignIn(before, row.signIn));
    const form = saved(header ? withHeader(chosen) : chosen);

    expect(patch(form)).toStrictEqual({
      signIn: row.signIn,
      ...row.patch,
      ...(header ? { customHeaderChanges: { set: HEADERS, remove: [] } } : {}),
    });
    expect(trial(form)).toStrictEqual(
      row.trial === null
        ? null
        : {
            url: ADDRESS,
            ...row.trial,
            ...(header ? { headers: HEADERS } : {}),
          },
    );
  });
});

describe("with no login", () => {
  it.each([false, true])("is created (extra header: %s)", (header) => {
    const chosen = answered(pasted(ADDRESS), "none");
    const form = saved(header ? withHeader(chosen) : chosen);

    expect(createCredential(form)).toStrictEqual({
      pat: null,
      customHeaders: header ? HEADERS : null,
    });
    expect(trial(form)).toStrictEqual(
      header ? { url: ADDRESS, headers: HEADERS } : null,
    );
  });

  it.each([false, true])("is edited to (extra header: %s)", (header) => {
    const before = openEditForm(
      savedConnector({}, { signIn: "browser", secret: null, headerNames: [] }),
    );
    const chosen = chooseSignIn(before, "none");
    const form = saved(header ? withHeader(chosen) : chosen);

    expect(patch(form)).toStrictEqual({
      signIn: "none",
      ...(header ? { customHeaderChanges: { set: HEADERS, remove: [] } } : {}),
    });
    expect(trial(form)).toStrictEqual(
      header ? { url: ADDRESS, headers: HEADERS } : null,
    );
  });
});

describe("a command", () => {
  it("is created with no credential", () => {
    const form = saved(pasted("npx -y acme-mcp"));
    expect(customConnectorDefinition(form)).toEqual({
      name: "Acme",
      transport: "stdio",
      url: null,
      command: "npx",
      args: ["-y", "acme-mcp"],
    });
    expect(createCredential(form)).toStrictEqual({
      pat: null,
      customHeaders: null,
    });
    expect(trial(form)).toBeNull();
  });

  it("goes back exactly as saved when its box was not touched", () => {
    const args = ["-y", "acme-mcp", "--dir", "C:\\x\\", "/a  b ", "", "it's"];
    const form = saved(
      openEditForm({
        name: "Acme",
        url: null,
        command: "/opt/acme tools/run",
        args,
        signIn: null,
        connected: false,
      }),
    );
    expect(customConnectorDefinition(form)).toMatchObject({
      command: "/opt/acme tools/run",
      args,
    });
    expect(patchCredential(form)).toStrictEqual({});
  });

  it("clears the credential of a connector that had an address", () => {
    const form = saved(
      typed(openEditForm(savedConnector({}, {})), "npx -y acme-mcp"),
    );
    expect(customConnectorDefinition(form)).toMatchObject({
      transport: "stdio",
      url: null,
      command: "npx",
    });
    expect(patchCredential(form)).toStrictEqual({
      pat: null,
      customHeaders: null,
    });
  });
});

describe("a Google API address", () => {
  const url = "https://acme.googleapis.com/mcp";

  function withKey() {
    return typeKey(answered(pasted(url), "key"), KEY);
  }

  it("sends its default header as null", () => {
    const form = saved(withKey());
    expect(createCredential(form)).not.toHaveProperty("keyHeader");
    expect(trial(form)?.keyHeader).toBeNull();
  });

  it("sends a typed Authorization by name", () => {
    const form = saved(typeKeyHeader(withKey(), "Authorization"));
    expect(createCredential(form).keyHeader).toBe("Authorization");
    expect(trial(form)?.keyHeader).toBe("Authorization");
  });
});

describe("an edit of a saved key and header", () => {
  const before = savedConnector({}, {});
  const changed = (changes: object) => ({
    signIn: "key",
    keyHeader: null,
    customHeaderChanges: changes,
  });

  it("sends nothing about the credential when only the name changed", () => {
    const form = saved(typeName(openEditForm(before), "Acme 2"));
    expect(customConnectorDefinition(form)).toMatchObject({
      name: "Acme 2",
      url: ADDRESS,
    });
    expect(patch(form)).toStrictEqual({});
    expect(trial(form)).toBeNull();
  });

  it("sends nothing about a picked secret that was left as it is", () => {
    const form = saved(
      openEditForm(
        savedConnector(
          {},
          {
            secret: { id: SECRET_ID, name: "Acme key", owned: false },
            headerNames: [],
          },
        ),
      ),
    );
    expect(patch(form)).toStrictEqual({});
    expect(trial(form)).toBeNull();
  });

  it("never tries the connector's own saved key, which authn refuses by its id", () => {
    const form = saved(
      typeKeyHeader(
        openEditForm(savedConnector({}, { headerNames: [] })),
        "X-API-Key",
      ),
    );
    expect(patch(form)).toStrictEqual({
      signIn: "key",
      keyHeader: "X-API-Key",
    });
    expect(trial(form)).toBeNull();
  });

  it("tries a shared secret by its id when its header changes", () => {
    const secret = { id: SECRET_ID, name: "Acme key", owned: false };
    const form = saved(
      typeKeyHeader(
        openEditForm(savedConnector({}, { secret, headerNames: [] })),
        "X-API-Key",
      ),
    );
    expect(patch(form)).toStrictEqual({
      signIn: "key",
      keyHeader: "X-API-Key",
    });
    expect(trial(form)).toStrictEqual({
      url: ADDRESS,
      secretId: SECRET_ID,
      keyHeader: "X-API-Key",
    });
  });

  it("tries no new key beside a saved header, whose value is not here", () => {
    const form = saved(typeKey(openEditForm(before), KEY));
    expect(patch(form)).toStrictEqual({
      signIn: "key",
      keyHeader: null,
      pat: KEY,
    });
    expect(trial(form)).toBeNull();
  });

  it("renames a header without its value, which leaves nothing to try", () => {
    const form = saved(typeHeaderName(openEditForm(before), 0, "X-Team"));
    expect(patch(form)).toStrictEqual(
      changed({
        set: {},
        remove: [],
        rename: [{ from: "X-Workspace", to: "X-Team" }],
      }),
    );
    expect(trial(form)).toBeNull();
  });

  it.each([
    [
      "replaces",
      typeHeaderValue(replaceHeaderValue(openEditForm(before), 0), 0, "new"),
      { set: { "X-Workspace": "new" }, remove: [] },
    ],
    [
      "removes",
      removeHeader(openEditForm(before), 0),
      { set: {}, remove: ["X-Workspace"] },
    ],
    [
      "adds",
      typeHeaderValue(
        typeHeaderName(addHeader(openEditForm(before)), 1, "X-Team"),
        1,
        "eu",
      ),
      { set: { "X-Team": "eu" }, remove: [] },
    ],
  ])("%s a header and keeps the key, untried", (_name, form, changes) => {
    const ready = saved(form);
    expect(patch(ready)).toStrictEqual(changed(changes));
    expect(trial(ready)).toBeNull();
  });

  it("sends every value again after a move, and names what to remove", () => {
    const two = openEditForm(
      savedConnector({}, { headerNames: ["X-Workspace", "X-Team"] }),
    );
    const url = "https://new.acme.example/mcp";
    const moved = answered(typed(two, url), "key");
    const form = saved(
      typeHeaderValue(typeKey(removeHeader(moved, 1), KEY), 0, "acme"),
    );
    expect(patch(form)).toStrictEqual({
      signIn: "key",
      keyHeader: null,
      pat: KEY,
      customHeaderChanges: { set: HEADERS, remove: ["X-Team"] },
    });
    expect(trial(form)).toStrictEqual({
      url,
      key: KEY,
      keyHeader: null,
      headers: HEADERS,
    });
  });
});

it("gives a service that takes only a key its key as a released app does", () => {
  const open = openKeyOnlyForm({
    service: "Square",
    name: "square",
    url: "https://mcp.squareup.com/sse",
    signIn: null,
  });
  expect(patchCredential(saved(typeKey(open, KEY)))).toStrictEqual({
    customHeaders: null,
    pat: KEY,
  });
  expect(
    patchCredential(saved(pickSavedSecret(open, OTHER_SECRET_ID))),
  ).toStrictEqual({ customHeaders: null, patSecretId: OTHER_SECRET_ID });
});

it("gives a key-only key the place of a saved header of its name, and keeps the rest", () => {
  const open = openKeyOnlyForm({
    service: "Square",
    name: "square",
    url: "https://mcp.squareup.com/sse",
    signIn: {
      signIn: "none",
      keyHeader: null,
      secret: null,
      headerNames: ["Authorization", "X-Workspace"],
    },
  });
  expect(patchCredential(saved(typeKey(open, KEY)))).toStrictEqual({
    signIn: "key",
    keyHeader: null,
    pat: KEY,
    customHeaderChanges: { set: {}, remove: ["Authorization"] },
  });
});

it("tries nothing at an address that could not be reached", () => {
  const failed = chooseSignIn(answered(pasted(ADDRESS), null), "key");
  expect(trial(saved(typeKey(failed, KEY)))).toBeNull();
});

it("sends no key once a header takes its place", () => {
  const form = typeKeyHeader(
    typeKey(answered(pasted(ADDRESS), "key"), KEY),
    "X-Workspace",
  );
  const sent = saved(withHeader(form));
  expect(createCredential(sent)).toStrictEqual({
    pat: null,
    customHeaders: HEADERS,
  });
  expect(trial(sent)).toStrictEqual({ url: ADDRESS, headers: HEADERS });
});

describe("a second Add, after a browser sign-in that did not finish", () => {
  const first = withHeader(answered(pasted(ADDRESS), "browser"));
  const added = saved(first);

  it("removes a header that was removed since the first", () => {
    const form = saved(removeHeader(added, added.headers[0]?.id ?? -1));
    expect(patchAddedCredential(form, added)).toStrictEqual({
      signIn: "browser",
      customHeaderChanges: { set: {}, remove: ["X-Workspace"] },
    });
  });

  it("sends the key after a change to the key sign-in", () => {
    const form = saved(typeKey(chooseSignIn(added, "key"), KEY));
    expect(patchAddedCredential(form, added)).toStrictEqual({
      signIn: "key",
      keyHeader: null,
      pat: KEY,
      customHeaderChanges: { set: HEADERS, remove: [] },
    });
  });
});

it("defines a web connector by its address", () => {
  const form = saved(
    typeName(answered(typed(openAddForm(SERVICES), ADDRESS), "none"), " Acme "),
  );
  expect(customConnectorDefinition(form)).toEqual({
    name: "Acme",
    transport: "http",
    url: ADDRESS,
    command: null,
    args: [],
  });
});

describe("a key authn still keeps in the connector's row", () => {
  const legacy = () =>
    openEditForm(savedConnector({}, { secret: null, headerNames: [] }));

  it.each([
    ["the name changes", typeName(legacy(), "Acme 2")],
    ["its header changes", typeKeyHeader(legacy(), "X-API-Key")],
  ])("is kept, and never tried, when %s", (_name, form) => {
    const ready = saved(form);
    const body = patch(ready);
    expect(body).not.toHaveProperty("pat");
    expect(body).not.toHaveProperty("patSecretId");
    expect(trial(ready)).toBeNull();
  });
});

describe("header changes that name the headers as saved", () => {
  const two = () =>
    openEditForm(savedConnector({}, { headerNames: ["X-A", "X-B"] }));
  const one = () => openEditForm(savedConnector({}, {}));

  it.each([
    [
      "a swap",
      typeHeaderName(typeHeaderName(two(), 0, "X-B"), 1, "X-A"),
      {
        set: {},
        remove: [],
        rename: [
          { from: "X-A", to: "X-B" },
          { from: "X-B", to: "X-A" },
        ],
      },
    ],
    [
      "a remove with a rename onto the freed name",
      typeHeaderName(removeHeader(two(), 1), 0, "X-B"),
      { set: {}, remove: ["X-B"], rename: [{ from: "X-A", to: "X-B" }] },
    ],
    [
      "a rename with a new header of the old name",
      typeHeaderValue(
        typeHeaderName(
          addHeader(typeHeaderName(one(), 0, "X-Team")),
          1,
          "X-Workspace",
        ),
        1,
        "v2",
      ),
      {
        set: { "X-Workspace": "v2" },
        remove: [],
        rename: [{ from: "X-Workspace", to: "X-Team" }],
      },
    ],
  ])("are sent for %s", (_name, form, changes) => {
    expect(patch(saved(form))).toMatchObject({ customHeaderChanges: changes });
  });
});
