import { test, expect } from "@playwright/test";
import type { ChatRequestInput } from "@traycer/protocol/persistence/epic/content-blocks";
import { savedToolCall } from "../src/__tests__/browser/saved-conversation-messages";
import { open, read, push, shows, type Paint } from "./support/record-paint";
import {
  message,
  group,
  snapshot,
  reply,
  whole,
} from "./support/record-stream";
declare global {
  interface Window {
    __paintQuestion: { id: string; blockId: string; payload: ChatRequestInput };
    __editDispatched?: number;
  }
}

test.use({ hasTouch: true, viewport: { width: 720, height: 960 } });
for (const view of ["focused", "detailed"] as const) {
  for (const before of [true, false])
    test(
      view +
        " edits through the menu opened " +
        (before ? "before" : "during") +
        " repair",
      async ({ page }, info) => {
        await open(page, view, false, { edit: true });
        const id = "message-0";
        const user = message(id, "Start here", 100);
        const { entries, tail } = await page.evaluate(
          (user) => window.__recordHost.publication([user], null),
          user,
        );
        const [frame] = await snapshot(page, view, null, { activeId: null });
        const turn = {
          turnId: "m/" + id,
          state: "present",
          terminal: true,
          order: [{ kind: "message", id, tag: "10" }],
          placement: {
            epoch: 1,
            indexRevision: 1,
            afterRowId: null,
            rows: [{ rowId: id, ordinal: 0, hidden: false, context: {} }],
          },
        };
        await push(page, "opening", [
          {
            kind: "snapshot",
            snapshot: {
              ...frame.snapshot,
              rowCount: 1,
              turns: [turn],
              tail: {
                ...tail,
                recordTags: { messages: { [id]: "10" }, events: {} },
              },
            },
          },
          {
            kind: "skeletonChunk",
            chunk: {
              epoch: 1,
              recordIndexRevision: 1,
              fromOrdinal: 0,
              entries,
              isFinal: true,
            },
          },
        ]);
        const menu = page.getByRole("button", { name: "Message actions" });
        const edit = page.getByRole("menuitem", { name: "Edit" });
        async function showActions() {
          if (view === "focused") await menu.press("Enter");
          else await menu.tap();
          await expect(edit).toBeVisible();
          await expect(
            page.getByRole("menuitem", { name: /^Copy/ }),
          ).toBeVisible();
          // The menu fades in, and a first frame with no opacity already counts
          // as visible above. The recorder reads it as an action once painted.
          await page.waitForFunction(() =>
            window.__recordPaint.frames.at(-1)?.actions.includes("Edit"),
          );
        }
        if (before) await showActions();
        await push(page, "open", []);
        await push(page, "freeze", [
          {
            kind: "record",
            turnId: turn.turnId,
            recordKind: "message",
            id,
            from: "11",
            to: "12",
            change: { op: "notice" },
          },
        ]);
        if (!before) await showActions();
        await push(page, "during", []);
        await page.evaluate(() => {
          addEventListener(
            "keydown",
            () => {
              window.__recordPaint.phase = "edit";
            },
            { capture: true, once: true },
          );
        });
        await edit.press("Enter");
        const valid = (f: Paint) => shows(f, "Start here");
        const frames = await read(page, info, valid, "");
        const checking = frames.filter((f) =>
          ["open", "freeze", "during", "edit"].includes(f.phase),
        );
        expect(checking.find((f) => !valid(f))).toBeUndefined();
        // Once painted, Edit stays until the key that chooses it.
        const offersEdit = (f: Paint) => f.actions.includes("Edit");
        const painted = frames.findIndex(offersEdit);
        const pressed = frames.findIndex((f) => f.phase === "edit");
        expect(painted).toBeGreaterThanOrEqual(0);
        expect(pressed).toBeGreaterThan(painted);
        expect(
          frames.slice(painted, pressed).find((f) => !offersEdit(f)),
        ).toBeUndefined();
        expect(
          await page.evaluate(() =>
            window.__recordHost.sent().some((f) => f.kind === "readTurn"),
          ),
        ).toBe(true);
        expect(await page.evaluate(() => window.__editDispatched)).toBe(1);
      },
    );
  test(
    view + " shows an answer while another record is incomplete",
    async ({ page }, info) => {
      await open(page, view, false, {});
      const request = await page.evaluate(() => window.__paintQuestion);
      const question = reply(view, "Question", "Question prompt", {
        turn: "second",
        at: 140,
      });
      const stamped = (done: boolean) => ({
        ...question,
        blocks: [
          ...question.blocks,
          savedToolCall(
            request.blockId,
            "mcp__traycer_a2a__traycer_request_input",
            145,
            {
              detail: "Question",
              stamps: {
                status: done ? "completed" : "streaming",
                request: {
                  requestId: request.id,
                  input: request.payload,
                  secret: null,
                  settlement: done
                    ? {
                        outcome: "answered",
                        by: "owner",
                        at: 150,
                        note: null,
                        answers: [
                          {
                            fieldId: "first",
                            value: { optionIds: [], text: "Delivered" },
                          },
                        ],
                      }
                    : null,
                },
              },
            },
          ),
        ],
      });
      const a = await group(page, [reply(view, "Alpha", "Earlier reply", {})], {
        terminal: true,
      });
      const b = await group(page, [stamped(false)], { start: 1 });
      const [frame, chunk] = await snapshot(page, view, b, {
        prefix: a,
        activeId: "second",
      });
      await push(page, "opening", [
        {
          kind: "snapshot",
          snapshot: {
            ...frame.snapshot,
            turns: [a.manifest, b.manifest],
            tail: {
              fromOrdinal: 0,
              messages: [...a.bodies.messages, ...b.bodies.messages],
              events: [],
              recordTags: {
                messages: { Question: "10", Alpha: "10" },
                events: {},
              },
            },
            pendingRequests: [request],
          },
        },
        chunk,
      ]);
      await expect(
        page.locator('[data-request-card] [role="textbox"]'),
      ).toBeVisible();
      await push(page, "freeze", [
        {
          kind: "record",
          turnId: "t/first",
          recordKind: "message",
          id: "Alpha",
          from: "11",
          to: "12",
          change: { op: "notice" },
        },
      ]);
      await push(page, "answer", [
        { kind: "requestClosed", requestId: "q" },
        whole(stamped(true), "10", "11"),
      ]);
      const valid = (f: Paint) =>
        shows(f, "Earlier reply", "Question prompt", "You answered") &&
        f.rows[2].text.includes("Delivered") &&
        f.actions.length === 0;
      const frames = await read(page, info, valid, "");
      expect(
        frames.some(
          (f) =>
            f.phase === "freeze" &&
            f.actions.includes("Answer") &&
            f.actions.includes("Skip"),
        ),
      ).toBe(true);
      expect(
        frames.filter((f) => f.phase === "answer").find((f) => !valid(f)),
      ).toBeUndefined();
    },
  );
}
