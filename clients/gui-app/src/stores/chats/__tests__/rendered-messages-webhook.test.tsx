import { PLAIN_FIND_RENDERING } from "@/components/chat/__tests__/chat-find-rendering-fixture";
import { describe, expect, it } from "vitest";
import { buildChatActivityTimeline } from "@/components/chat/chat-activity-groups";
import { buildChatFindRows } from "@/components/chat/chat-find";
import {
  WEBHOOK_STAMP,
  webhookCall,
} from "@/components/chat/__tests__/webhook-chat-fixtures";
import {
  renderCompactionBlock,
  renderedCompactionMessages as renderedBlockMessages,
} from "@/stores/chats/__tests__/rendered-compaction-fixture";

const SET_WEBHOOK = "mcp__traycer_a2a__traycer_set_webhook";

describe("a tool call that left a webhook's card, projected from its block", () => {
  it("carries the stamp", () => {
    const messages = renderedBlockMessages(
      webhookCall(SET_WEBHOOK, WEBHOOK_STAMP),
    );

    expect(messages[0].segments).toMatchObject([
      { kind: "tool", webhook: WEBHOOK_STAMP },
    ]);
  });

  it("keeps the card a trigger proposal's call left", () => {
    const messages = renderedBlockMessages(
      webhookCall("traycer_propose_trigger", WEBHOOK_STAMP),
    );

    expect(messages[0].segments).toMatchObject([{ webhook: WEBHOOK_STAMP }]);
  });

  it("redraws the row when only the stamp changes", () => {
    const hook = renderCompactionBlock(webhookCall(SET_WEBHOOK, WEBHOOK_STAMP));
    const added = { ...WEBHOOK_STAMP, state: "done" as const };

    hook.rerender(webhookCall(SET_WEBHOOK, added));

    expect(hook.result.current[0].segments).toMatchObject([{ webhook: added }]);
  });

  it("stands out of the folded group, unlike the same call without a card", () => {
    const kinds = (webhook: typeof WEBHOOK_STAMP | undefined) =>
      buildChatActivityTimeline(
        renderedBlockMessages(webhookCall(SET_WEBHOOK, webhook))[0].segments,
        {
          turnState: "complete",
          promotedToolBlockIds: new Set(),
          hideReasoning: false,
        },
      ).map((item) => item.kind);

    expect(kinds(WEBHOOK_STAMP)).toEqual(["segment"]);
    expect(kinds(undefined)).toEqual(["activity_group"]);
  });

  it("is found by the card's name and instruction", () => {
    const found = buildChatFindRows(
      renderedBlockMessages(webhookCall(SET_WEBHOOK, WEBHOOK_STAMP)),
      "webhook-find-tile",
      new Set(),
      PLAIN_FIND_RENDERING,
    ).flatMap((row) => row.units.map((unit) => unit.text));

    expect(found).toEqual(["Alerts\nInvestigate each alert."]);
  });
});
