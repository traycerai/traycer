import {
  addressBox,
  checked,
  json,
  mountFormAuthn,
  openForm,
  paste,
} from "./custom-connector-form-test-support";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

/** Made up, and put together here so the secret scan sees no whole key. */
const K = ["sk", "acme", "83hd72ks91"].join("-");
const H = ["7Hq2ZpXw", "9LmT4vR8"].join("");
const LONG = `${H}pLk3`;
const DB = ["madeup", "secret991"].join("");
const PHRASE = ["correct", "horse", "battery"].join("-");
const WORD = ["QmZxTrWpLk", "HgFdSaNbVc"].join("");
const SHORT = H.slice(0, 12);
const SYMBOLS = ["Zx9!kLm2", "#pQr7"].join("");
const PASSWORD = ["Tr0ub4dor", "&3xyz"].join("");
const PLAIN = ["madeup", "12345"].join("");
const LIVE = ["sk", "live", "83hd72ks91"].join("-");
const TEST = ["sk", "test", "11ab22cd33"].join("-");
const SPLIT = ["sk-acme-83hd72", "ks91aabbccdd"];
const SECRETS = [
  K,
  H,
  DB,
  PHRASE,
  WORD,
  SHORT,
  SYMBOLS,
  PASSWORD,
  PLAIN,
  LIVE,
  TEST,
  SPLIT.join(""),
  ...SPLIT,
];

const A = "https://tools.acme.example/mcp";

const PASTES: readonly string[] = [
  `docker run -i --rm -e ACME_KEY=${K} acme/mcp`,
  `docker run -i --rm -e ACME_TOKEN=${K} -e ACME_TEAM=acme ghcr.io/acme/mcp:1.2`,
  `npx -y @acme/mcp --api-key ${K}`,
  `{"mcpServers":{"acme-tools":{"command":"npx","args":["-y","@acme/mcp","--api-key=${K}"]}}}`,
  `npx -y @acme/mcp --token ${H}`,
  `npx -y @acme/mcp -k ${H}`,
  `npx -y @acme/mcp ${LONG}`,
  `npx -y @acme/pg-mcp postgresql://sam:${DB}@db.acme.example/app`,
  `sh -c "ACME_TOKEN=${K} acme-mcp"`,
  `export ACME_TOKEN="${H}"`,
  `${A}?api_key=${K}`,
  `${A}?token=${H}&team=acme`,
  `${A}#key=${H}`,
  `https://sam:${DB}@tools.acme.example/mcp`,
  `https://tools.acme.example/s/${LONG}/mcp`,
  PHRASE,
  WORD,
  `sam@acme.example:${SHORT}`,
  SYMBOLS,
  PASSWORD,
  `${H}.app`,
  `${A}\nUsername: sam\nPassword: ${PASSWORD}`,
  `curl -u sam:${PLAIN} ${A}`,
  `curl --request POST --url ${A} --header='X-API-Key: ${K}'`,
  `${A}\nClient ID: acme-client-4471\nClient secret: ${H}`,
  `${A}\nThe old key ${TEST} no longer works. Use ${LIVE} instead.`,
  `${A}\nAPI key: ${SPLIT.join("\n")}`,
  `Docs: https://docs.acme.example/getting-started\nAPI key: ${K}`,
  `x-api-key: ${H}`,
  `ACME_API_KEY=${H}`,
  `{'acme':{'url':'${A}','headers':{'X-API-Key':'${K}'}}}`,
  `{"acme":{"command":{"path":"npx","args":["-y","acme-mcp"],"env":{"ACME_TOKEN":"${K}"}}}}`,
  `claude mcp add-json acme '{"url":"${A}"}'`,
  "docker run -i --rm -e ACME_TOKEN ghcr.io/acme/mcp",
  "npm install -g @acme/mcp",
  "$ npx -y acme-mcp",
  `-----BEGIN ${["PRIVATE", "KEY"].join(" ")}-----\nMIIabc${H}\n-----END ${["PRIVATE", "KEY"].join(" ")}-----`,
  "Please connect our Linear",
  "https://one.acme.example/mcp and https://docs.two.example/mcp",
  `claude mcp add pw -e TOKEN=${K} -- npx -y @playwright/mcp`,
];

/** What a person can read: the text, and each field that hides nothing. */
function readable(dialog: HTMLElement): string {
  const fields = dialog.querySelectorAll<
    HTMLInputElement | HTMLTextAreaElement
  >("input:not([type=password]), textarea");
  return [
    dialog.textContent,
    ...Array.from(fields, (input) => input.value),
  ].join("\n");
}

describe("A secret pasted into the custom connector form", () => {
  it("is readable nowhere in the dialog, after the paste or after the press", async () => {
    const fake = mountFormAuthn({ servers: [], secrets: [], host: {} });
    // Nothing is ever saved, so one form takes every paste.
    fake.check = (body) =>
      "url" in body && Object.keys(body).length === 1
        ? checked({ signIn: "none" })
        : checked({ accepted: false });
    fake.create = () => json(403, {});
    fake.render();
    await openForm();
    const leaks: string[] = [];
    const idle = (): Promise<void> =>
      waitFor(() => expect(fake.harness.queryClient.isMutating()).toBe(0));
    const read = (index: number, when: string): void => {
      const text = readable(screen.getByRole("dialog"));
      for (const secret of SECRETS)
        if (text.includes(secret))
          leaks.push(`paste ${index} ${when}: ${secret.slice(0, 4)}…`);
    };

    for (const [index, text] of PASTES.entries()) {
      // A paste is taken whole only over a box whose whole text it replaces.
      paste(text);
      read(index, "pasted");
      await idle();
      read(index, "checked");
      const submit = screen
        .getByRole("dialog")
        .querySelector("button[type=submit]");
      if (submit === null) throw new Error("the form has no submit button");
      fireEvent.click(submit);
      await idle();
      read(index, "pressed");
      expect(addressBox()).toBeTruthy();
      expect(
        within(screen.getByRole("dialog")).queryByRole("button", {
          name: "Done",
        }),
      ).toBeNull();
    }

    expect(leaks).toEqual([]);
    expect(fake.checks().length).toBeGreaterThan(10);
  });
});
