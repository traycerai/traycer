import {
  ADDRESS,
  BASE,
  checked,
  json,
  mountFormAuthn,
  openForm,
  paste,
  press,
  pressRowMenu,
  SAVED_ID,
  type FormAuthn,
} from "./custom-connector-form-test-support";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { declaredServer } from "./mcp-skills-test-support";

const RESERVED = "Connect GitHub in Connectors.";
const GITHUB_SPELLINGS = [
  "https://api.githubcopilot.com/mcp",
  "https://api.githubcopilot.com/mcp/",
  "https://api.githubcopilot.com/mcp/readonly",
  "https://API.GITHUBCOPILOT.COM./mcp",
  "https://api.githubcopilot.com//mcp",
  "https://api.githubcopilot.com/%6dcp/x",
  "https://api.githubcopilot.com/%256dcp",
  "https://api.githubcopilot.com:443/mcp?tools=all#top",
  "https://user:secret@api.githubcopilot.com/mcp",
  "http://api.githubcopilot.com/mcp",
];
const LOOK_ALIKES = [
  "https://api.githubcopilot.com/other",
  "https://api.githubcopilot.com.example.test/mcp",
  "https://api.githubcopilot.example.test/mcp",
];

function idle(fake: FormAuthn): Promise<void> {
  return waitFor(() => expect(fake.harness.queryClient.isMutating()).toBe(0));
}

function lines(text: string): number {
  return within(screen.getByRole("dialog")).queryAllByText(text).length;
}

describe("GitHub's own address", () => {
  it("never becomes a new custom connector, while its look-alikes do", async () => {
    const fake = mountFormAuthn({ servers: [], secrets: [], host: {} });
    fake.check = () => checked({ signIn: "none" });
    // Nothing is ever saved, so one form takes every address.
    fake.create = () => json(403, {});
    fake.render();
    await openForm();
    for (const address of GITHUB_SPELLINGS) {
      paste(address);
      await idle(fake);
      press("Add");
      await idle(fake);
      expect([address, lines(RESERVED)]).toEqual([address, 1]);
    }
    expect(fake.saves()).toEqual([]);

    for (const address of LOOK_ALIKES) {
      paste(address);
      await idle(fake);
      press("Add");
      await idle(fake);
      expect(fake.saves().at(-1)).toMatchObject({
        method: "POST",
        path: `${BASE}/mcp-servers`,
        body: { url: address },
      });
    }
    expect(fake.saves()).toHaveLength(LOOK_ALIKES.length);
  });

  it("never becomes a saved connector's address", async () => {
    const fake = mountFormAuthn({
      servers: [
        declaredServer({ serverId: SAVED_ID, name: "Acme", url: ADDRESS }),
      ],
      secrets: [],
      host: {},
    });
    fake.check = () => checked({ signIn: "none" });
    fake.render();
    await pressRowMenu("Acme", "Edit");
    await screen.findByRole("textbox", { name: "Name" });
    for (const address of GITHUB_SPELLINGS) {
      paste(address);
      await idle(fake);
      press("Save");
      await idle(fake);
      expect([address, lines(RESERVED)]).toEqual([address, 1]);
    }
    expect(fake.saves()).toEqual([]);
  });
});
