import { act } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  base,
  identity,
  dispatchCaptured,
} from "./mirrored-draft-delivery-test-support";
import { openTab } from "./unsent-browser-test-support";
import { controls, lose } from "./unsent-window-test-support";

// Captured on plain b1098acd9f. Preserve every frame, storage value and
// operation boundary. Only generated UUIDs and wall time vary across runs.
it.each([false, true])(
  "matches main for send, retry, ack and close (receipt support %s)",
  async (supported) => {
    const a = await openTab(identity.userId);
    const { session } = a;
    if (supported) session.enableSendCheck?.();
    vi.spyOn(Date, "now").mockReturnValue(1798300000000);
    const set = vi.spyOn(Storage.prototype, "setItem");
    const remove = vi.spyOn(Storage.prototype, "removeItem");
    const effects: unknown[] = [];
    let since = 0;
    function mark(step: string) {
      const frames = session.sent.slice(since);
      // Only the one read between the missing snapshot and the press may differ.
      expect(frames.filter((frame) => frame.kind === "checkSend")).toHaveLength(
        supported && step === "missing" ? 1 : 0,
      );
      effects.push({
        step,
        frames: frames.filter((frame) => frame.kind !== "checkSend"),
        writes: [...set.mock.calls],
        removes: [...remove.mock.calls],
      });
      since = session.sent.length;
      set.mockClear();
      remove.mockClear();
    }
    const id = dispatchCaptured(a);
    const row = await controls(a, id);
    const send = session.sent.find((f) => f.kind === "send");
    if (!send) throw Error("missing send");
    mark("send");
    act(() => lose(a));
    expect(row.canRetry()).toBe(true);
    mark("missing");
    await act(() => Promise.resolve(row.press("retry")));
    expect(session.sent.filter((f) => f.kind === "send")).toHaveLength(2);
    mark("retry");
    act(() =>
      session.callbacks().onActionAck({
        ...base,
        kind: "actionAck",
        action: "send",
        clientActionId: send.clientActionId,
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      }),
    );
    mark("ack");
    act(() => session.handle.dispose());
    mark("close");
    const ids = new Map<string, string>();
    const normalized = JSON.stringify(effects).replace(
      /[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/gi,
      (id) => {
        const label = ids.get(id) ?? "uuid-" + String(ids.size);
        ids.set(id, label);
        return label;
      },
    );
    expect(JSON.parse(normalized)).toMatchInlineSnapshot(`
    [
      {
        "frames": [
          {
            "accountContext": {
              "type": "PERSONAL",
            },
            "browserAnnotations": [],
            "chatId": "chat",
            "clientActionId": "uuid-0",
            "content": {
              "content": [
                {
                  "content": [
                    {
                      "text": "fix the login bug",
                      "type": "text",
                    },
                  ],
                  "type": "paragraph",
                },
              ],
              "type": "doc",
            },
            "deliveryPolicy": "auto",
            "epicId": "task",
            "hasBinaryPayload": false,
            "kind": "send",
            "messageId": "uuid-1",
            "sender": {
              "type": "user",
              "userId": "account-a",
            },
            "sentFromHostId": null,
            "settings": {
              "agentMode": "regular",
              "harnessId": "codex",
              "model": "gpt-6.1-sol",
              "permissionMode": "supervised",
              "profileId": null,
              "reasoningEffort": "high",
              "serviceTier": null,
              "ultracode": false,
            },
            "worktreeIntent": null,
          },
        ],
        "removes": [],
        "step": "send",
        "writes": [
          [
            "traycer-gui-app:worktree-intent-staging:anon",
            "{"state":{"intentByKey":{},"consumeIdBySlot":{"owner:host-a:task:chat:chat":"uuid-2"}},"version":2}",
          ],
        ],
      },
      {
        "frames": [],
        "removes": [],
        "step": "missing",
        "writes": [
          [
            "traycer-gui-app:unsent-messages:records:uuid-1",
            "{"messageId":"uuid-1","sender":{"type":"user","userId":"account-a"},"settings":{"ultracode":false,"harnessId":"codex","model":"gpt-6.1-sol","permissionMode":"supervised","reasoningEffort":"high","serviceTier":null,"agentMode":"regular","profileId":null},"accountContext":{"type":"PERSONAL"},"sentFromHostId":null,"deliveryPolicy":"auto","unconfirmedActionId":"uuid-0","content":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"fix the login bug"}]}]},"restoreContent":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"fix the login bug"}]}]},"browserAnnotations":[],"worktreeIntent":null,"sentAt":1798300000000,"reason":null,"userId":"account-a","hostId":"host-a","epicId":"task","chatId":"chat"}",
          ],
          [
            "traycer-gui-app:unsent-messages",
            "{"state":{"messages":{}},"version":1,"recordStorage":true}",
          ],
        ],
      },
      {
        "frames": [
          {
            "accountContext": {
              "type": "PERSONAL",
            },
            "browserAnnotations": [],
            "chatId": "chat",
            "clientActionId": "uuid-0",
            "content": {
              "content": [
                {
                  "content": [
                    {
                      "text": "fix the login bug",
                      "type": "text",
                    },
                  ],
                  "type": "paragraph",
                },
              ],
              "type": "doc",
            },
            "deliveryPolicy": "auto",
            "epicId": "task",
            "hasBinaryPayload": false,
            "kind": "send",
            "messageId": "uuid-1",
            "sender": {
              "type": "user",
              "userId": "account-a",
            },
            "sentFromHostId": null,
            "settings": {
              "agentMode": "regular",
              "harnessId": "codex",
              "model": "gpt-6.1-sol",
              "permissionMode": "supervised",
              "profileId": null,
              "reasoningEffort": "high",
              "serviceTier": null,
              "ultracode": false,
            },
            "worktreeIntent": null,
          },
        ],
        "removes": [],
        "step": "retry",
        "writes": [],
      },
      {
        "frames": [],
        "removes": [],
        "step": "ack",
        "writes": [
          [
            "traycer-gui-app:unsent-messages:records:uuid-1",
            "null",
          ],
          [
            "traycer-gui-app:unsent-messages",
            "{"state":{"messages":{}},"version":1,"recordStorage":true}",
          ],
        ],
      },
      {
        "frames": [],
        "removes": [],
        "step": "close",
        "writes": [],
      },
    ]
  `);
  },
);
