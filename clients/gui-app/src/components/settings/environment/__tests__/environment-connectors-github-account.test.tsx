import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import { ConnectorReturnControls } from "@/components/settings/environment/connector-return-controls";
import { deliverConnectorReturn } from "@/components/settings/environment/connector-return-broker";
import { useConnectorServices } from "@/hooks/environment/use-connector-services";
import { useGithubConnect } from "@/hooks/environment/use-github-connect";
import {
  FAILED_LINE,
  RECEIPT,
  json,
  mountGithubReturns,
  newWorld,
} from "./environment-connectors-github-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  githubAccount,
  githubRow,
} from "./environment-connectors-support";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  wireEnvelope,
} from "./connector-return-runtime-test-support";

const PRESSED = githubAccount(1, {
  status: "disconnected",
  statusReason: "github_reproving",
});
const NAMELESS = githubAccount(1, {
  accountLogin: null,
  status: "disconnected",
  statusReason: "github_reproving",
});

interface RefusalWords {
  readonly title: string;
  readonly refusal: Readonly<Record<string, string>>;
  readonly line: string;
}

/** The hook under the GitHub row, pressed for one account or for any. */
function AccountPress({ account }: { account: GithubConnectorAccount | null }) {
  const services = useConnectorServices("env-a");
  const connection = useGithubConnect(
    services,
    true,
    "settings",
    () => undefined,
  );
  return (
    <>
      <button
        type="button"
        disabled={connection.row === undefined}
        onClick={() => connection.connect(account)}
      >
        Press
      </button>
      {connection.install ? (
        <ConnectorReturnControls view={connection.install} />
      ) : null}
    </>
  );
}

/**
 * Presses over a server that lists `pressed`, saying or not saying that a start
 * may name an account, and waits for the browser to open.
 */
async function press(input: {
  readonly listed: GithubConnectorAccount;
  readonly pressed: GithubConnectorAccount | null;
  readonly connectsAccount: boolean;
  /** What the browser's return is answered with. */
  readonly refusal: Readonly<Record<string, string>>;
}) {
  const { listed, pressed, connectsAccount, refusal } = input;
  const { harness, wire, runtime } = await mountGithubReturns(
    newWorld([listed]),
    "editor",
    {
      attempt: (call, operation) =>
        operation === "redeem"
          ? wireEnvelope(
              call,
              { kind: "refused", reason: null, ...refusal },
              WIRE_PHASE_ID,
            )
          : null,
    },
  );
  const row = githubRow([listed], false);
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
    json(200, {
      connectors: [
        {
          ...row,
          github: {
            ...row.github,
            ...(connectsAccount && { connectsAccount: true }),
          },
        },
      ],
    }),
  );
  render(<AccountPress account={pressed} />, { wrapper: harness.Wrapper });
  const button = screen.getByRole("button", { name: "Press" });
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  fireEvent.click(button);
  await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
  return { wire, runtime };
}

function comeBack(attemptId: string | null | undefined): void {
  if (attemptId === undefined || attemptId === null)
    throw new Error("No attempt was prepared.");
  act(() => {
    deliverConnectorReturn({ attemptId, receipt: RECEIPT });
  });
}

describe("GitHub Connect pressed for one account", () => {
  it.each([
    {
      title: "sends the pressed account's link when the server takes one",
      pressed: PRESSED,
      connectsAccount: true,
      sent: PRESSED.linkId,
    },
    {
      title: "sends no link to a server that doesn't say it takes one",
      pressed: PRESSED,
      connectsAccount: false,
      sent: undefined,
    },
    {
      title: "sends no link for a press that names no account",
      pressed: null,
      connectsAccount: true,
      sent: undefined,
    },
  ])("$title", async ({ pressed, connectsAccount, sent }) => {
    const { wire } = await press({
      listed: PRESSED,
      pressed,
      connectsAccount,
      refusal: { code: "revision_conflict" },
    });

    expect(wire.prepares()).toHaveLength(1);
    const { selection } = wire.prepares()[0].body;
    expect(selection).toHaveProperty("part", "events");
    expect(selection).toHaveProperty("selectionVersion");
    expect(
      typeof selection === "object" &&
        selection !== null &&
        "githubLinkId" in selection
        ? selection.githubLinkId
        : undefined,
    ).toBe(sent);
  });

  it("saves the attempt without the link, which an older app would refuse", async () => {
    const { wire, runtime } = await press({
      listed: PRESSED,
      pressed: PRESSED,
      connectsAccount: true,
      refusal: { code: "revision_conflict" },
    });

    expect(wire.prepares()[0].body.selection).toHaveProperty(
      "githubLinkId",
      PRESSED.linkId,
    );
    expect(runtime.saved()).toHaveLength(1);
    expect(runtime.saved()[0].selection).toHaveProperty("part", "events");
    expect(runtime.saved()[0].selection).not.toHaveProperty("githubLinkId");
  });

  it.each<RefusalWords>([
    {
      title: "github_linked_not_owner from the answer's names",
      refusal: {
        code: "github_linked_not_owner",
        linkedLogin: "main-user",
        accountLogin: "acme",
      },
      line: "Your linked GitHub account, @main-user, doesn't own acme. An owner can reconnect it, or you can change your linked account in Account settings.",
    },
    {
      title: "github_linked_not_owner with the pressed line's name",
      refusal: { code: "github_linked_not_owner" },
      line: "Your linked GitHub account doesn't own octo-1. An owner can reconnect it, or you can change your linked account in Account settings.",
    },
    {
      title: "github_linked_other_account from the answer's names",
      refusal: {
        code: "github_linked_other_account",
        linkedLogin: "main-user",
        accountLogin: "acme",
      },
      line: "Your linked GitHub account, @main-user, isn't @acme. @acme can reconnect it, or you can change your linked account in Account settings.",
    },
    {
      title: "github_linked_other_account with the pressed line's name",
      refusal: { code: "github_linked_other_account" },
      line: "Your linked GitHub account isn't @octo-1. @octo-1 can reconnect it, or you can change your linked account in Account settings.",
    },
    {
      title: "github_linked_no_access from the answer's names",
      refusal: {
        code: "github_linked_no_access",
        linkedLogin: "main-user",
        accountLogin: "acme",
      },
      line: "Your linked GitHub account, @main-user, has no access to acme. Get access on GitHub, or change your linked account in Account settings.",
    },
    {
      title: "github_linked_no_access with the pressed line's name",
      refusal: { code: "github_linked_no_access" },
      line: "Your linked GitHub account has no access to octo-1. Get access on GitHub, or change your linked account in Account settings.",
    },
    {
      title: "github_no_access from the answer's names",
      refusal: {
        code: "github_no_access",
        signedInLogin: "other-user",
        accountLogin: "acme",
      },
      line: "@other-user has no access to acme. Get access on GitHub, then press Reconnect again.",
    },
    {
      title: "github_no_access with the pressed line's name",
      refusal: { code: "github_no_access" },
      line: "This GitHub account has no access to octo-1. Get access on GitHub, then press Reconnect again.",
    },
    {
      title: "github_owner_required with the pressed line's name",
      refusal: { code: "github_owner_required" },
      line: "Only an owner of octo-1 on GitHub can connect it here.",
    },
  ])("words $title", async ({ refusal, line }) => {
    const { wire } = await press({
      listed: PRESSED,
      pressed: PRESSED,
      connectsAccount: true,
      refusal,
    });

    comeBack(wire.prepares()[0].attemptId);

    expect(await screen.findByText(line)).toBeTruthy();
  });

  it.each([
    { code: "github_linked_not_owner", line: FAILED_LINE },
    { code: "github_linked_other_account", line: FAILED_LINE },
    { code: "github_linked_no_access", line: FAILED_LINE },
    { code: "github_no_access", line: FAILED_LINE },
    {
      code: "github_owner_required",
      line: "Only an owner of this account on GitHub can connect it here.",
    },
  ])(
    "names no account for $code when the server connects any account",
    async ({ code, line }) => {
      const { wire } = await press({
        listed: PRESSED,
        pressed: PRESSED,
        connectsAccount: false,
        refusal: { code },
      });

      comeBack(wire.prepares()[0].attemptId);

      expect(await screen.findByText(line)).toBeTruthy();
      expect(document.body.textContent).not.toContain("octo-1");
    },
  );

  it.each([
    "github_linked_not_owner",
    "github_linked_other_account",
    "github_linked_no_access",
    "github_no_access",
  ])(
    "shows the general line for %s when neither the answer nor the line names it",
    async (code) => {
      const { wire } = await press({
        listed: NAMELESS,
        pressed: NAMELESS,
        connectsAccount: true,
        refusal: { code },
      });

      comeBack(wire.prepares()[0].attemptId);

      expect(await screen.findByText(FAILED_LINE)).toBeTruthy();
    },
  );
});
