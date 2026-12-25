import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { WebhookRequestDrawing } from "@traycer/protocol/environment/connector-webhooks";
import { ALERTS_ID } from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import { WebhookRequest } from "../webhook-request";
import {
  webhookRequestCopyText,
  webhookRequestFindText,
  webhookRequestParts,
} from "../webhook-request-parts";

function drawing(
  changes: Partial<WebhookRequestDrawing>,
): WebhookRequestDrawing {
  return {
    bindingId: ALERTS_ID,
    name: "Alerts",
    title: "Checkout errors",
    fields: [{ label: "Service", value: "web-checkout" }],
    raw: '{"title":"Checkout errors","Service":"web-checkout"}',
    cut: false,
    test: false,
    ...changes,
  };
}

function plain(raw: string): WebhookRequestDrawing {
  return drawing({ title: null, fields: [], raw });
}

function show(request: WebhookRequestDrawing) {
  return render(
    <WebhookRequest
      parts={webhookRequestParts(request)}
      time={<time>18:31</time>}
      senderFindUnitId={undefined}
      contentFindUnitId={undefined}
    />,
  );
}

/** Exact words, newlines and all. */
function exact(text: string) {
  return screen.getByText(text, { normalizer: (value) => value });
}

afterEach(cleanup);

describe("WebhookRequest", () => {
  it("shows the webhook's name, the time, the title and the fields", () => {
    show(drawing({}));

    for (const words of [
      "Alerts",
      "18:31",
      "Checkout errors",
      "Service",
      "web-checkout",
    ]) {
      expect(screen.getByText(words)).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
  });

  it.each([
    { why: "a value no field shows", raw: '{"Service":"web-checkout","n":2}' },
    {
      why: "a second key with the same value",
      raw: '{"Service":"web-checkout","copy":"web-checkout"}',
    },
    { why: "a body that is not JSON", raw: "web-checkout is down" },
  ])("offers Show all for $why", async ({ raw }) => {
    const user = userEvent.setup();
    show(drawing({ title: null, raw }));

    const button = screen.getByRole("button", { name: "Show all" });
    expect(screen.queryByText(raw)).toBeNull();

    await user.click(button);
    expect(exact(raw)).toBeTruthy();
    expect(button.getAttribute("aria-expanded")).toBe("true");

    await user.click(button);
    expect(screen.queryByText(raw)).toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("calls a request without a title Request", () => {
    show(drawing({ title: null, raw: '{"Service":"web-checkout"}' }));

    expect(screen.getByText("Request")).toBeTruthy();
  });

  it("draws no body under a title that is all it says", () => {
    show(drawing({ fields: [], raw: '{"title":"Checkout errors"}' }));

    expect(screen.getByText("Checkout errors")).toBeTruthy();
    expect(screen.queryByText(/\{"title"/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
    expect(screen.queryByText("No text in this request")).toBeNull();
  });

  it("draws a body that says one value more than the title", () => {
    const raw = '{"title":"Checkout errors","n":2}';
    show(drawing({ fields: [], raw }));

    expect(exact(raw)).toBeTruthy();
  });

  it("shows a plain text body by itself", () => {
    show(plain("Backup finished with 2 warnings"));

    expect(screen.getByText("Backup finished with 2 warnings")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
  });

  it("marks a text that was cut", () => {
    show({ ...plain("Backup finished with"), cut: true });

    expect(screen.getByText("Backup finished with…")).toBeTruthy();
  });

  it("keeps the rest of a cut body behind Show all, marked as cut", async () => {
    const user = userEvent.setup();
    show(drawing({ raw: '{"Service":"web-checkout","log":"abc', cut: true }));

    await user.click(screen.getByRole("button", { name: "Show all" }));

    expect(exact('{"Service":"web-checkout","log":"abc…')).toBeTruthy();
  });

  it.each([
    {
      size: "many lines",
      raw: Array.from({ length: 30 }, (_, line) => `disk ${line}`).join("\n"),
      start: Array.from({ length: 8 }, (_, line) => `disk ${line}`).join("\n"),
      rest: Array.from({ length: 22 }, (_, line) => `disk ${line + 8}`).join(
        "\n",
      ),
    },
    {
      size: "one very long line",
      raw: "x".repeat(700),
      start: "x".repeat(600),
      rest: "x".repeat(100),
    },
  ])(
    "keeps the start of $size in place, with the rest under it",
    async ({ raw, start, rest }) => {
      const user = userEvent.setup();
      show(plain(raw));

      const preview = exact(`${start}…`);
      expect(preview.hidden).toBe(false);

      const toggle = screen.getByRole("button", { name: "Show all" });
      await user.click(toggle);
      expect(preview.hidden).toBe(false);
      expect(preview.textContent).toBe(start);
      const revealed = exact(rest);
      expect(revealed.tagName).toBe("PRE");
      expect(preview.compareDocumentPosition(revealed)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );

      await user.click(toggle);
      expect(preview.textContent).toBe(`${start}…`);
      expect(revealed.hidden).toBe(true);
    },
  );

  it.each([
    { body: "an empty body", raw: "" },
    { body: "a body of whitespace only", raw: " \n\t\n " },
  ])("says there is no text for $body", ({ raw }) => {
    show(plain(raw));

    expect(screen.getByText("No text in this request")).toBeTruthy();
  });

  it("says nothing of the kind for fields with an empty body", () => {
    show(drawing({ raw: "" }));

    expect(screen.getByText("web-checkout")).toBeTruthy();
    expect(screen.queryByText("No text in this request")).toBeNull();
  });

  it("draws what the sender wrote as plain characters", async () => {
    const user = userEvent.setup();
    const title =
      '**bold** <a href="https://evil.example">x</a> https://evil.example/t';
    const label = '<img src="https://evil.example/i.png">';
    const value = "[press](https://evil.example/v)";
    const raw = "# Heading <button>Allow</button> https://evil.example/r";
    const { container } = show(
      drawing({ title, fields: [{ label, value }], raw }),
    );

    await user.click(screen.getByRole("button", { name: "Show all" }));

    for (const words of [title, label, value, raw]) {
      expect(exact(words)).toBeTruthy();
    }
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
    expect(container.querySelector("a, img, strong, h1")).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("drops the marks that would turn a sender's text around", async () => {
    const user = userEvent.setup();
    show(drawing({ title: "pay\u202eexe.txt", raw: "run \u202eexe.txt" }));

    await user.click(screen.getByRole("button", { name: "Show all" }));

    expect(exact("pay exe.txt")).toBeTruthy();
    expect(exact("run exe.txt")).toBeTruthy();
  });
});

describe("webhookRequestCopyText", () => {
  it("gives the title, the fields and the whole body", () => {
    const raw = '{"Service":"web-checkout","n":2}';

    expect(webhookRequestCopyText(webhookRequestParts(drawing({ raw })))).toBe(
      `Checkout errors\nService: web-checkout\n${raw}`,
    );
  });

  it("gives the whole of a long plain text, not its shown start", () => {
    const raw = "x".repeat(700);

    expect(webhookRequestCopyText(webhookRequestParts(plain(raw)))).toBe(
      `Request\n${raw}`,
    );
  });

  it("gives a short plain text once", () => {
    expect(
      webhookRequestCopyText(webhookRequestParts(plain("Backup done"))),
    ).toBe("Request\nBackup done");
  });
});

describe("a request with none of the sender's words", () => {
  it.each([
    { read: "Copy", text: webhookRequestCopyText },
    { read: "find", text: webhookRequestFindText },
  ])("gives $read the line its box draws", ({ text }) => {
    expect(text(webhookRequestParts(plain("")))).toBe(
      "Request\nNo text in this request",
    );
  });
});
