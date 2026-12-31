import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  connectorMentionChoiceSchema,
  connectorMentionNameCheckResponseSchema,
  connectorMentionNameQuerySchema,
  connectorMentionNameResponseSchema,
  connectorMentionNameUpdateSchema,
  connectorMentionUpdateSchema,
  connectorMentionsResponseSchema,
} from "../connector-mentions";

const NAME_VERSION = "01890a5d-ac96-774b-bcce-b302099a8057";
const NAME_BOT = {
  taskId: "task-1",
  botOwnerKey: "owner-1",
  botChatId: "bot-chat-1",
  installKey: "install-1",
};
const CONSISTENT_NAME_CASES = [
  { label: "501 ASCII units", mentionName: "x".repeat(501), valid: false },
  { label: "trailing newline", mentionName: "Reviewer\n", valid: false },
  { label: "tab spacing", mentionName: "Reviewer\tTwo", valid: false },
  { label: "leading spacing", mentionName: " Reviewer", valid: false },
  { label: "double spacing", mentionName: "Reviewer  Two", valid: false },
  { label: "500 canonical units", mentionName: "x".repeat(500), valid: true },
] as const;

describe("connector mention choices", () => {
  it("accepts per-install names and keeps names optional for older responses", () => {
    const choice = {
      provider: "github",
      state: "narrowed",
      scopes: [
        { installKey: "primary", scopeKey: "repo:42" },
        { installKey: "secondary", scopeKey: "repo:99" },
      ],
    };
    const name = {
      installKey: "primary",
      scopeKey: null,
      mentionName: "Reviewer 2",
    };
    const workspaceKey = "a".repeat(64);
    const workspaceLabel = "Review workspace";
    const followsDisplayName = false;
    for (const value of [
      choice,
      { ...choice, names: [name] },
      {
        ...choice,
        names: [{ ...name, mentionName: "x".repeat(501) }],
      },
      {
        ...choice,
        names: [{ ...name, workspaceKey, workspaceLabel, followsDisplayName }],
      },
    ])
      expect(connectorMentionChoiceSchema.parse(value)).toEqual(value);
    for (const partial of [
      { workspaceKey },
      { workspaceLabel },
      { workspaceKey, workspaceLabel },
      { followsDisplayName: false },
    ]) {
      expect(
        connectorMentionChoiceSchema.safeParse({
          ...choice,
          names: [{ ...name, ...partial }],
        }).success,
      ).toBe(false);
    }
  });

  it("accepts GitHub per-install updates and rejects them for other providers", () => {
    const update = {
      provider: "github",
      taskId: "task-1",
      botOwnerKey: "owner-1",
      botChatId: "bot-chat-1",
      installKey: "primary",
      scopeKeys: ["repo:42"],
      otherInstalls: [{ installKey: "secondary", scopeKeys: ["repo:99"] }],
    };

    expect(connectorMentionUpdateSchema.parse(update)).toEqual(update);
    expect(
      connectorMentionUpdateSchema.safeParse({
        ...update,
        provider: "linear",
      }).success,
    ).toBe(false);
  });

  it("rejects duplicate or mixed all and narrow scopes", () => {
    const update = {
      provider: "linear",
      taskId: "task-1",
      botOwnerKey: "owner-1",
      botChatId: "bot-chat-1",
      installKey: "install-1",
      scopeKeys: ["team:team-1"],
    };

    expect(
      connectorMentionUpdateSchema.safeParse({
        ...update,
        scopeKeys: ["team:team-1", "team:team-1"],
      }).success,
    ).toBe(false);
    expect(
      connectorMentionUpdateSchema.safeParse({
        ...update,
        scopeKeys: ["all", "team:team-1"],
      }).success,
    ).toBe(false);
  });

  it("lets only GitLab name a project beside all", () => {
    const update = {
      ...NAME_BOT,
      provider: "gitlab",
      scopeKeys: ["all", "project:42"],
    };

    expect(connectorMentionUpdateSchema.parse(update)).toEqual(update);
    expect(
      connectorMentionUpdateSchema.safeParse({
        ...update,
        provider: "github",
        scopeKeys: ["all", "repo:42"],
      }).success,
    ).toBe(false);
  });

  it("drops only what it does not know from the lists beside the choices", () => {
    const chat = {
      provider: "discord",
      installKey: "guild-1",
      state: "everywhere",
      names: [],
    };
    const connected = {
      installKey: "install-1",
      scopeKey: "project:42",
      state: "setting-up",
    };
    const labelled = { ...connected, label: "acme/one", state: "ready" };
    const listing = {
      mentions: [],
      canEdit: false,
      failed: ["jira", "future"],
      chatMentions: [chat, { provider: "matrix", rooms: 2 }],
      gitlabConnected: [
        connected,
        { ...connected, state: "archived" },
        labelled,
        { ...labelled, state: "archived" },
      ],
    };

    expect(connectorMentionsResponseSchema.parse(listing)).toStrictEqual({
      mentions: [],
      canEdit: false,
      failed: ["jira"],
      chatMentions: [chat],
      gitlabConnected: [connected, labelled],
    });
    expect(
      connectorMentionsResponseSchema.safeParse({
        ...listing,
        failed: ["discord"],
      }).success,
    ).toBe(false);
    expect(
      connectorMentionsResponseSchema.safeParse({
        mentions: [],
        chatMentions: [{ ...chat, state: "narrowed" }],
      }).success,
    ).toBe(false);
    expect(
      connectorMentionsResponseSchema.safeParse({
        mentions: [],
        gitlabConnected: [{ ...connected, scopeKey: "group:1" }],
      }).success,
    ).toBe(false);
    expect(
      connectorMentionsResponseSchema.parse({
        mentions: [],
        gitlabConnected: Array.from({ length: 1_000 }, () => connected),
      }).gitlabConnected,
    ).toHaveLength(1_000);
    expect(
      connectorMentionsResponseSchema.parse({ mentions: [] }),
    ).toStrictEqual({ mentions: [] });
  });

  it("keeps that a bot was removed when no account lists a choice", () => {
    const listing = { mentions: [], removed: true };
    expect(connectorMentionsResponseSchema.parse(listing)).toStrictEqual(
      listing,
    );
  });

  it.each(["discord", "teams"])(
    "lets %s only turn a bot on or off everywhere",
    (provider) => {
      const update = { ...NAME_BOT, provider };
      for (const scopeKeys of [[], ["all"]])
        expect(
          connectorMentionUpdateSchema.parse({ ...update, scopeKeys }),
        ).toEqual({ ...update, scopeKeys });
      for (const invalid of [
        { scopeKeys: ["channel:1"] },
        { scopeKeys: ["all", "channel:1"] },
        {
          scopeKeys: ["all"],
          otherInstalls: [{ installKey: "install-2", scopeKeys: ["all"] }],
        },
      ])
        expect(
          connectorMentionUpdateSchema.safeParse({ ...update, ...invalid })
            .success,
          JSON.stringify(invalid),
        ).toBe(false);
      expect(
        connectorMentionsResponseSchema.safeParse({
          mentions: [{ provider, state: "everywhere", scopes: [] }],
        }).success,
      ).toBe(false);
    },
  );

  it("gives the released app a list and a save answer it can read", () => {
    // The response shapes in the released app, which refuses an unknown field
    // on a choice and drops one beside the choices.
    const releasedChoice = z.strictObject({
      provider: z.enum(["github", "gitlab", "linear", "jira"]),
      state: z.enum(["everywhere", "narrowed", "removed"]),
      names: z.array(z.unknown()).optional(),
      scopes: z.array(
        z.strictObject({ installKey: z.string(), scopeKey: z.string() }),
      ),
    });
    const releasedListing = z.object({
      mentions: z.array(releasedChoice).max(4),
      gitlabProjects: z
        .array(
          z.object({
            installKey: z.string(),
            scopeKey: z.string(),
            replies: z.enum(["ready", "unavailable", "plan"]),
          }),
        )
        .max(128)
        .optional(),
    });
    const mention = {
      provider: "gitlab",
      state: "everywhere",
      scopes: [],
      names: [
        {
          installKey: "install-1",
          scopeKey: "project:42",
          mentionName: "Reviewer",
        },
      ],
    };
    const listing = {
      mentions: [mention],
      gitlabProjects: [
        { installKey: "install-1", scopeKey: "project:42", replies: "ready" },
        { installKey: "install-1", scopeKey: "project:43", replies: "plan" },
      ],
      chatMentions: [
        {
          provider: "teams",
          installKey: "tenant-1",
          state: "removed",
          names: [],
        },
      ],
      gitlabConnected: [
        { installKey: "install-1", scopeKey: "project:44", state: "ready" },
      ],
    };

    const sent = connectorMentionsResponseSchema.parse(listing);
    expect(sent).toEqual(listing);
    expect(releasedListing.parse(sent)).toEqual({
      mentions: [mention],
      gitlabProjects: listing.gitlabProjects,
    });
    expect(
      releasedChoice.parse(connectorMentionChoiceSchema.parse(mention)),
    ).toEqual(mention);
  });
});

describe("connector workspace mention names", () => {
  it("requires a concrete project only for GitLab queries", () => {
    const linear = { ...NAME_BOT, provider: "linear" };
    const gitlab = { ...NAME_BOT, provider: "gitlab" };
    const project = { ...gitlab, scopeKey: "project:42" };
    expect(connectorMentionNameQuerySchema.parse(linear)).toEqual({
      ...linear,
      scopeKey: null,
    });
    expect(connectorMentionNameQuerySchema.parse(project)).toEqual(project);
    const chats = ["discord", "teams"].map((provider) => ({
      ...NAME_BOT,
      provider,
    }));
    for (const chat of chats)
      expect(connectorMentionNameQuerySchema.parse(chat)).toEqual({
        ...chat,
        scopeKey: null,
      });
    for (const query of [
      gitlab,
      ...["project:0", "project:01", "project:+1", "42"].map((scopeKey) => ({
        ...gitlab,
        scopeKey,
      })),
      { ...linear, scopeKey: "project:42" },
      { ...linear, scopeKey: null },
      ...chats.map((chat) => ({ ...chat, scopeKey: "project:42" })),
      { ...linear, extra: true },
    ])
      expect(
        connectorMentionNameQuerySchema.safeParse(query).success,
        JSON.stringify(query),
      ).toBe(false);
  });

  it("normalizes names and validates version, scope, and UTF-16 length", () => {
    const base = {
      ...NAME_BOT,
      provider: "github",
      version: NAME_VERSION,
    };
    expect(
      connectorMentionNameUpdateSchema.parse({
        ...base,
        mentionName: "  Reviewer\t  Two  ",
      }),
    ).toEqual({ ...base, scopeKey: null, mentionName: "Reviewer Two" });
    for (const [draft, normalized] of [
      ["\tReviewer\tTwo ", "Reviewer Two"],
      [" Reviewer", "Reviewer"],
      ["Reviewer  Two", "Reviewer Two"],
    ] as const) {
      expect(
        connectorMentionNameUpdateSchema.parse({
          ...base,
          mentionName: draft,
        }).mentionName,
      ).toBe(normalized);
    }
    expect(
      connectorMentionNameUpdateSchema.parse({
        ...base,
        scopeKey: null,
        mentionName: "x".repeat(500),
      }).mentionName,
    ).toHaveLength(500);
    expect(
      connectorMentionNameUpdateSchema.parse({
        ...base,
        scopeKey: null,
        mentionName: "😀".repeat(250),
      }).mentionName,
    ).toHaveLength(500);
    expect(
      connectorMentionNameUpdateSchema.parse({
        ...NAME_BOT,
        provider: "gitlab",
        scopeKey: "project:42",
        version: NAME_VERSION,
        mentionName: "Reviewer",
      }),
    ).toMatchObject({ provider: "gitlab", scopeKey: "project:42" });
    for (const provider of ["discord", "teams"])
      expect(
        connectorMentionNameUpdateSchema.parse({
          ...base,
          provider,
          mentionName: "Reviewer",
        }),
      ).toEqual({
        ...base,
        provider,
        scopeKey: null,
        mentionName: "Reviewer",
      });

    for (const mentionName of [
      "x".repeat(501),
      "😀".repeat(251),
      "Review\nName",
      "Review\rName",
      "Review\u2028Name",
      "Review\u2029Name",
      "Review\n",
      "   \t  ",
      String.fromCharCode(0xd800),
    ]) {
      expect(
        connectorMentionNameUpdateSchema.safeParse({
          ...base,
          scopeKey: null,
          mentionName,
        }).success,
        JSON.stringify(mentionName),
      ).toBe(false);
    }
    for (const invalid of [
      { scopeKey: "project:42" },
      { version: "not-a-uuid" },
      { provider: "gitlab", scopeKey: null },
      { provider: "gitlab" },
      { provider: "discord", scopeKey: "project:42" },
      { provider: "teams", scopeKey: "project:42" },
      { extra: true },
    ]) {
      expect(
        connectorMentionNameUpdateSchema.safeParse({
          ...base,
          mentionName: "Reviewer",
          ...invalid,
        }).success,
        JSON.stringify(invalid),
      ).toBe(false);
    }
  });

  it("validates a workspace name response and its opaque workspace key", () => {
    const response = {
      mentionName: "Reviewer 2",
      version: NAME_VERSION,
      workspaceLabel: "Review workspace",
      workspaceKey: "a".repeat(64),
      followsDisplayName: false,
    };
    expect(connectorMentionNameResponseSchema.parse(response)).toEqual(
      response,
    );
    for (const invalid of [
      { workspaceKey: "a".repeat(63) },
      { workspaceKey: "g".repeat(64) },
      { workspaceLabel: " " },
      { version: "not-a-uuid" },
      { extra: true },
    ]) {
      expect(
        connectorMentionNameResponseSchema.safeParse({
          ...response,
          ...invalid,
        }).success,
        JSON.stringify(invalid),
      ).toBe(false);
    }
    expect(
      connectorMentionNameResponseSchema.safeParse({
        mentionName: "Reviewer 2",
        version: NAME_VERSION,
        workspaceLabel: "Review workspace",
        workspaceKey: "a".repeat(64),
      }).success,
    ).toBe(false);
  });

  it.each(CONSISTENT_NAME_CASES)(
    "validates grouped Copy and editor responses for $label",
    ({ mentionName, valid }) => {
      const workspaceName = {
        installKey: "install-1",
        scopeKey: null,
        mentionName,
        workspaceKey: "a".repeat(64),
        workspaceLabel: "Workspace",
        followsDisplayName: false,
      };
      const choice = {
        provider: "github",
        state: "everywhere",
        names: [workspaceName],
        scopes: [],
      };
      expect(connectorMentionChoiceSchema.safeParse(choice).success).toBe(
        valid,
      );

      const response = {
        mentionName,
        version: NAME_VERSION,
        workspaceLabel: "Workspace",
        workspaceKey: "a".repeat(64),
        followsDisplayName: false,
      };
      expect(
        connectorMentionNameResponseSchema.safeParse(response).success,
      ).toBe(valid);
    },
  );

  it("accepts only the strict read-only name-check response", () => {
    expect(
      connectorMentionNameCheckResponseSchema.parse({ available: true }),
    ).toEqual({ available: true });
    for (const value of [
      { available: false },
      { available: true, extra: true },
    ]) {
      expect(
        connectorMentionNameCheckResponseSchema.safeParse(value).success,
      ).toBe(false);
    }
  });
});
