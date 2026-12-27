import { describe, expect, it } from "vitest";
import {
  CONNECTOR_TRIGGER_DESCRIPTOR_INSTALLS_MAX,
  connectorTriggerDescriptorsResponseReaderSchema,
  connectorTriggerDescriptorsResponseSchema,
  validateTriggerProposal,
} from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  TRAYCER_TRIGGER_KIND,
  TRAYCER_TRIGGER_SCOPE_KINDS,
} from "@traycer/protocol/environment/traycer-trigger";

const bindingSchema = {
  triggers: [
    {
      kind: "mention",
      label: "Mention",
      sender: "human",
      requiresExistingConversation: false,
      addressesBot: true,
      parameters: [],
    },
  ],
  scopeKinds: ["channel"],
} as const;

const slack = {
  provider: "slack",
  bindingSchema,
  installs: [{ installKey: "T1", accountDisplayName: null }],
} as const;
const github = {
  provider: "github",
  bindingSchema,
  installs: [
    { installKey: "org-1", accountDisplayName: "Acme" },
    { installKey: "org-2", accountDisplayName: "Acme Labs" },
  ],
} as const;

const answer = { providers: [slack, github] };

function strictAccepts(value: unknown): boolean {
  return connectorTriggerDescriptorsResponseSchema.safeParse(value).success;
}

function readerAccepts(value: unknown): boolean {
  return connectorTriggerDescriptorsResponseReaderSchema.safeParse(value)
    .success;
}

function installs(count: number): Array<{
  installKey: string;
  accountDisplayName: null;
}> {
  return Array.from({ length: count }, (_unused, index) => ({
    installKey: `install-${String(index)}`,
    accountDisplayName: null,
  }));
}

describe("connector trigger descriptors answer", () => {
  it("keeps known failures separate from disconnected providers", () => {
    const value = { providers: [{ ...slack, installs: [] }], failed: ["jira"] };
    expect(
      connectorTriggerDescriptorsResponseReaderSchema.parse({
        ...value,
        failed: ["jira", "future"],
      }),
    ).toEqual(connectorTriggerDescriptorsResponseSchema.parse(value));
    expect(readerAccepts({ ...value, failed: ["slack"] })).toBe(false);
  });

  it("parses providers in order, with a null or a named account, under the strict schema and the reader", () => {
    expect(connectorTriggerDescriptorsResponseSchema.parse(answer)).toEqual(
      answer,
    );
    expect(
      connectorTriggerDescriptorsResponseReaderSchema.parse(answer),
    ).toEqual(answer);
  });

  it("parses no providers, and a provider with no installs", () => {
    for (const value of [
      { providers: [] },
      { providers: [{ ...slack, installs: [] }] },
    ]) {
      expect(strictAccepts(value)).toBe(true);
      expect(readerAccepts(value)).toBe(true);
    }
  });

  it("takes the most installs a provider lists, and refuses one more", () => {
    const most = CONNECTOR_TRIGGER_DESCRIPTOR_INSTALLS_MAX;

    expect(most).toBe(100);
    expect(
      strictAccepts({ providers: [{ ...slack, installs: installs(most) }] }),
    ).toBe(true);
    expect(
      strictAccepts({
        providers: [{ ...slack, installs: installs(most + 1) }],
      }),
    ).toBe(false);
  });
});

describe("connector trigger descriptors refusals", () => {
  const duplicateInstalls = {
    providers: [
      {
        ...slack,
        installs: [
          { installKey: "T1", accountDisplayName: null },
          { installKey: "T1", accountDisplayName: "Acme" },
        ],
      },
    ],
  };

  it.each([
    ["providers out of order", { providers: [github, slack] }],
    ["a provider listed twice", { providers: [slack, slack] }],
    ["an unknown provider", { providers: [{ ...slack, provider: "myspace" }] }],
    ["a repeated installKey", duplicateInstalls],
  ])("is refused by the strict schema for %s", (_name, value) => {
    expect(strictAccepts(value)).toBe(false);
  });

  it("is refused by the reader for a repeated installKey", () => {
    expect(readerAccepts(duplicateInstalls)).toBe(false);
  });

  it.each([
    [
      "an empty installKey",
      {
        providers: [
          {
            ...slack,
            installs: [{ installKey: "", accountDisplayName: null }],
          },
        ],
      },
    ],
    [
      "an empty accountDisplayName",
      {
        providers: [
          {
            ...slack,
            installs: [{ installKey: "T1", accountDisplayName: "" }],
          },
        ],
      },
    ],
  ])("is refused for %s", (_name, value) => {
    expect(strictAccepts(value)).toBe(false);
  });

  it("takes an account name of 100 characters, and refuses one of 101, under the strict schema and the reader", () => {
    const named = (length: number): unknown => ({
      providers: [
        {
          ...slack,
          installs: [
            { installKey: "T1", accountDisplayName: "a".repeat(length) },
          ],
        },
      ],
    });

    expect(strictAccepts(named(100))).toBe(true);
    expect(readerAccepts(named(100))).toBe(true);
    expect(strictAccepts(named(101))).toBe(false);
    expect(readerAccepts(named(101))).toBe(false);
  });

  it.each([
    ["the answer", { ...answer, extra: 1 }],
    ["a provider", { providers: [{ ...slack, extra: 1 }] }],
    [
      "an install",
      {
        providers: [
          {
            ...slack,
            installs: [
              { installKey: "T1", accountDisplayName: null, extra: 1 },
            ],
          },
        ],
      },
    ],
  ])(
    "refuses an extra key on %s under the strict schema, and the reader drops it",
    (_level, value) => {
      expect(strictAccepts(value)).toBe(false);
      expect(
        JSON.stringify(
          connectorTriggerDescriptorsResponseReaderSchema.parse(value),
        ),
      ).not.toContain("extra");
    },
  );
});

describe("connector trigger descriptors from a newer server", () => {
  function read(value: unknown): unknown {
    return connectorTriggerDescriptorsResponseReaderSchema.parse(value);
  }

  it("drops an unknown provider and keeps the known ones in provider order, each once", () => {
    expect(
      read({
        providers: [github, { ...slack, provider: "myspace" }, slack, slack],
      }),
    ).toEqual({ providers: [slack, github] });
  });

  it("drops a trigger naming an unknown sender or parameter type and keeps the rest", () => {
    const [mention] = bindingSchema.triggers;
    const unknownSender = { ...mention, kind: "broadcast", sender: "bot" };
    const unknownType = {
      ...mention,
      kind: "labelled",
      parameters: [{ key: "label", type: "colour", required: true }],
    };
    expect(
      read({
        providers: [
          {
            ...slack,
            bindingSchema: {
              ...bindingSchema,
              triggers: [unknownSender, mention, unknownType],
            },
          },
        ],
      }),
    ).toEqual({ providers: [slack] });
  });

  it("keeps that a parameter is filled, and adds no such key to one that isn't", () => {
    const [mention] = bindingSchema.triggers;
    const parameter = { type: "string-list", required: false };
    const providers = [
      {
        ...slack,
        bindingSchema: {
          ...bindingSchema,
          triggers: [
            {
              ...mention,
              parameters: [
                { ...parameter, key: "stateIds", filled: true },
                { ...parameter, key: "statusNames" },
              ],
            },
          ],
        },
      },
    ];

    expect(read({ providers })).toStrictEqual({ providers });
  });

  it("drops keys it does not read inside a binding definition", () => {
    const [mention] = bindingSchema.triggers;
    expect(
      read({
        providers: [
          {
            ...slack,
            bindingSchema: {
              ...bindingSchema,
              futureDefinitionFact: true,
              triggers: [{ ...mention, futureTriggerFact: true }],
            },
          },
        ],
      }),
    ).toEqual({ providers: [slack] });
  });
});

describe("parameters the server fills", () => {
  const trigger = {
    kind: "issue.status_changed",
    label: "Issue status changed",
    sender: "either",
    requiresExistingConversation: false,
    addressesBot: false,
    parameters: [
      { key: "statusNames", type: "string-list", required: false },
      { key: "stateIds", type: "string-list", required: false, filled: true },
    ],
  } as const;
  const linear = {
    provider: "linear",
    bindingSchema: { triggers: [trigger], scopeKinds: ["all"] },
    installs: [{ installKey: "org-1", accountDisplayName: null }],
  } as const;

  it("refuses a proposal that names one, offering the others only", () => {
    expect(
      validateTriggerProposal(
        {
          catalogueId: "linear",
          scopeKey: "all",
          eventKind: "issue.status_changed",
          filters: { stateIds: ["state-1"] },
        },
        connectorTriggerDescriptorsResponseSchema.parse({
          providers: [linear],
        }),
      ),
    ).toBe("Use only the offered filters: statusNames.");
  });

  it("reads a mark that isn't true as no mark, and keeps the trigger", () => {
    const [names, ids] = trigger.parameters;
    const answered = (parameter: unknown): unknown => ({
      providers: [
        {
          ...linear,
          bindingSchema: {
            ...linear.bindingSchema,
            triggers: [{ ...trigger, parameters: [names, parameter] }],
          },
        },
      ],
    });
    const { filled: _filled, ...unmarked } = ids;

    expect(
      connectorTriggerDescriptorsResponseReaderSchema.parse(
        answered({ ...ids, filled: "yes" }),
      ),
    ).toStrictEqual(answered(unmarked));
  });
});

describe("the Traycer trigger", () => {
  const traycer = {
    provider: "traycer",
    bindingSchema: {
      triggers: [
        {
          kind: TRAYCER_TRIGGER_KIND,
          label: "Notification",
          sender: "either",
          requiresExistingConversation: false,
          addressesBot: false,
          parameters: [
            { key: "kinds", type: "string-list", required: false },
            {
              key: "throttleMs",
              type: "number",
              required: false,
              proposedOnly: true,
            },
          ],
        },
      ],
      scopeKinds: [...TRAYCER_TRIGGER_SCOPE_KINDS],
    },
    installs: [{ installKey: "user-1", accountDisplayName: null }],
  };

  function propose(scopeKey: string): unknown {
    return validateTriggerProposal(
      {
        catalogueId: "traycer",
        scopeKey,
        eventKind: TRAYCER_TRIGGER_KIND,
        filters: { throttleMs: 300000 },
      },
      connectorTriggerDescriptorsResponseSchema.parse({
        providers: [traycer],
      }),
    );
  }

  it("keeps that a parameter is only proposed, and adds no such key to one that isn't", () => {
    expect(
      connectorTriggerDescriptorsResponseReaderSchema.parse({
        providers: [traycer],
      }),
    ).toStrictEqual({ providers: [traycer] });
  });

  it("accepts a proposal about the tasks the bot started", () => {
    expect(propose("started")).toEqual({
      state: "connected",
      installKeys: ["user-1"],
    });
  });

  it.each([
    ["started:abc", "Use started without an identifier."],
    ["task", "Use task:name or task:id."],
  ])("refuses the scope %s", (scopeKey, message) => {
    expect(propose(scopeKey)).toBe(message);
  });
});
