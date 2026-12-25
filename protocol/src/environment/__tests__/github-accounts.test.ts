import { describe, expect, it } from "vitest";
import {
  githubAccountConnectResponseReaderSchema,
  githubAccountConnectResponseSchema,
  githubAccountListReaderSchema,
  githubAccountListSchema,
  githubAccountsCloseResponseReaderSchema,
  githubAccountsCloseResponseSchema,
  githubRepositoryNamesReaderSchema,
  githubRepositoryNamesSchema,
  githubSignInLossReaderSchema,
  githubSignInLossSchema,
  githubSignInUnlinkResponseReaderSchema,
  githubSignInUnlinkResponseSchema,
  githubUnlinkLossReaderSchema,
  githubUnlinkLossSchema,
} from "../github-accounts";
import { GITHUB_SELECTION_VERSION, githubAccount } from "./github-fixtures";

const listed = {
  installationId: "41",
  accountLogin: "acme",
  accountType: "Organization",
  repositorySelection: "selected",
  repositoryCount: 3,
  state: "available",
  linkId: null,
  manageUrl: "https://github.com/organizations/acme/settings/installations/41",
  alsoIn: ["Acme Team"],
} as const;
const list = {
  login: "samlee",
  version: GITHUB_SELECTION_VERSION,
  accounts: [listed],
};
const names = {
  names: ["api", "docs"],
  more: false,
  manageUrl: null,
  alsoIn: [],
};
const partial = { accountLogin: "acme", lost: 2, total: 3 };
const loss = {
  accounts: ["acme-labs"],
  partial: [partial],
  requests: ["globex"],
  recognition: true,
};
const nothingSelected = { tools: null, install: null };
const link = {
  linkId: githubAccount.linkId,
  ownershipGeneration: githubAccount.ownershipGeneration,
  revision: githubAccount.revision,
  installKey: githubAccount.installKey,
};
const connected = {
  kind: "connected",
  actionSnapshot: nothingSelected,
  githubLink: link,
};
const extra = { futureFact: true };

describe("GitHub account answers", () => {
  it.each([
    [
      "the account list",
      githubAccountListSchema,
      githubAccountListReaderSchema,
      list,
      { ...list, ...extra, accounts: [{ ...listed, ...extra }] },
    ],
    [
      "the repository names",
      githubRepositoryNamesSchema,
      githubRepositoryNamesReaderSchema,
      names,
      { ...names, ...extra },
    ],
    [
      "a loss",
      githubSignInLossSchema,
      githubSignInLossReaderSchema,
      loss,
      { ...loss, ...extra, partial: [{ ...partial, ...extra }] },
    ],
    [
      "the unlink loss",
      githubUnlinkLossSchema,
      githubUnlinkLossReaderSchema,
      { ...loss, login: "samlee" },
      { ...loss, login: "samlee", ...extra },
    ],
    [
      "a direct connect",
      githubAccountConnectResponseSchema,
      githubAccountConnectResponseReaderSchema,
      connected,
      {
        ...connected,
        ...extra,
        actionSnapshot: { ...nothingSelected, ...extra },
        githubLink: { ...link, ...extra },
      },
    ],
    [
      "closing the list",
      githubAccountsCloseResponseSchema,
      githubAccountsCloseResponseReaderSchema,
      {},
      extra,
    ],
    [
      "unlinking",
      githubSignInUnlinkResponseSchema,
      githubSignInUnlinkResponseReaderSchema,
      { status: "unlinked" },
      { status: "unlinked", ...extra },
    ],
  ])(
    "of %s: the reader strips what the writer refuses",
    (_name, writer, reader, answer, additive) => {
      expect(writer.parse(answer)).toEqual(answer);
      expect(writer.safeParse(additive).success).toBe(false);
      expect(reader.parse(additive)).toEqual(answer);
    },
  );

  it("lists a request that has no installation and no name yet", () => {
    const waiting = {
      ...list,
      accounts: [
        {
          ...listed,
          installationId: null,
          accountLogin: null,
          accountType: null,
          repositorySelection: null,
          repositoryCount: null,
          state: "waiting",
          manageUrl: null,
          alsoIn: [],
        },
      ],
    };

    expect(githubAccountListSchema.parse(waiting)).toEqual(waiting);
    expect(githubAccountListReaderSchema.parse(waiting)).toEqual(waiting);
  });

  it("leaves out an account in a state it doesn't know, and keeps the rest", () => {
    const later = { ...listed, state: "a_later_state" };
    const sent = { ...list, accounts: [later, listed] };

    expect(githubAccountListSchema.safeParse(sent).success).toBe(false);
    expect(githubAccountListReaderSchema.parse(sent)).toEqual(list);
  });

  it.each([
    ["a known state with a broken field", { ...listed, repositoryCount: -1 }],
    ["no state", { ...listed, state: undefined }],
    [
      "settings that aren't on GitHub",
      { ...listed, manageUrl: "https://evil.example/settings" },
    ],
  ])("refuses the whole list over %s", (_name, broken) => {
    expect(
      githubAccountListReaderSchema.safeParse({
        ...list,
        accounts: [listed, broken],
      }).success,
    ).toBe(false);
  });

  it("refuses repository names whose settings aren't on GitHub", () => {
    expect(
      githubRepositoryNamesReaderSchema.safeParse({
        ...names,
        manageUrl: "https://evil.example/settings",
      }).success,
    ).toBe(false);
  });

  it("writes at most 300 repository names, and reads what a later server sends", () => {
    const answer = (count: number) => ({
      ...names,
      names: Array.from({ length: count }, (_, index) => `repo-${index}`),
    });

    expect(githubRepositoryNamesSchema.safeParse(answer(300)).success).toBe(
      true,
    );
    expect(githubRepositoryNamesSchema.safeParse(answer(301)).success).toBe(
      false,
    );
    expect(githubRepositoryNamesReaderSchema.parse(answer(301))).toEqual(
      answer(301),
    );
  });
});
