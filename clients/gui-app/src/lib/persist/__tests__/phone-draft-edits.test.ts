import { describe, expect, it } from "vitest";
import type { PreferenceFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { rebasePhoneDraft } from "@/lib/persist/phone-draft-edits";

const OWNER = "account-1";
const BASE = { content: null, generation: 1, revision: 1, lastTouchedAt: 1 };

describe("rebasePhoneDraft on the New bot dialog draft's host", () => {
  it("keeps the host a phone edit chose when the saved draft has none", () => {
    const merged = rebasePhoneDraft(
      BASE,
      { ...BASE, placedHost: { hostId: "host-1", chosenBy: "person" } },
      BASE,
      OWNER,
    );

    expect(merged).toMatchObject({
      placedHost: { hostId: "host-1", chosenBy: "person" },
    });
  });

  it("keeps a host the saved draft gained when the edit never touched it", () => {
    const latest = {
      ...BASE,
      placedHost: { hostId: "host-1", chosenBy: "hold" },
    };

    const merged = rebasePhoneDraft(
      BASE,
      { ...BASE, content: { type: "doc" } },
      latest,
      OWNER,
    );

    expect(merged).toMatchObject({
      content: { type: "doc" },
      placedHost: { hostId: "host-1", chosenBy: "hold" },
    });
  });

  it("keeps the folders set aside the same way", () => {
    const kept = { folders: ["/repo"], primaryPath: "/repo" };

    const merged = rebasePhoneDraft(
      BASE,
      { ...BASE, keptWorkspace: kept },
      BASE,
      OWNER,
    );

    expect(merged).toMatchObject({ keptWorkspace: kept });
  });

  it("keeps the two documents apart when both sides chose a different host", () => {
    const merged = rebasePhoneDraft(
      BASE,
      { ...BASE, placedHost: { hostId: "host-1", chosenBy: "person" } },
      { ...BASE, placedHost: { hostId: "host-2", chosenBy: "person" } },
      OWNER,
    );

    expect(merged).toBeNull();
  });
});

describe("rebasePhoneDraft on a file's upload that ended", () => {
  const chip = (
    id: string,
    uploadState: string | null,
  ): PreferenceFieldRecord => ({
    type: "fileAttachment",
    attrs: { id, uploadState },
  });
  const line = (nodes: PreferenceFieldRecord[]) => ({
    ...BASE,
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: nodes }],
    },
  });
  const row = (text: string, chips: PreferenceFieldRecord[]) =>
    line([{ type: "text", text }, ...chips]);
  const base = row("one", [chip("f1", "pending"), chip("f2", "pending")]);
  const latest = row("one two", [
    chip("f1", "pending"),
    chip("f2", null),
    chip("f3", "pending"),
  ]);
  const settled = [chip("f1", null), chip("f2", "pending")];

  it("changes only that file in the later text", () => {
    const merged = rebasePhoneDraft(
      base,
      { ...row("one", settled), editedBy: "tab-b" },
      latest,
      OWNER,
    );

    expect(merged?.content).toEqual(
      row("one two", [
        chip("f1", null),
        chip("f2", null),
        chip("f3", "pending"),
      ]).content,
    );
  });

  it.each([
    {
      when: "a letter was typed with it",
      edit: { ...row("ones", settled), editedBy: "tab-b" },
    },
    { when: "no browser tab is named", edit: row("one", settled) },
  ])("keeps the two documents apart when $when", ({ edit }) => {
    expect(rebasePhoneDraft(base, edit, latest, OWNER)).toBeNull();
  });

  const bold = { type: "text", text: "a ", marks: [{ type: "bold" }] };
  const plain = { type: "text", text: "a " };

  it.each([
    {
      texts: "joins the texts",
      before: plain,
      left: [{ type: "text", text: "a  b" }],
      merged: [{ type: "text", text: "a  b and more" }],
    },
    {
      texts: "keeps texts with different marks apart",
      before: bold,
      left: [bold, { type: "text", text: " b" }],
      merged: [bold, { type: "text", text: " b and more" }],
    },
  ])(
    "$texts around a failed upload that stood between them",
    ({ before, left, merged }) => {
      const between = (after: string) =>
        line([before, chip("f1", "pending"), { type: "text", text: after }]);

      const result = rebasePhoneDraft(
        between(" b"),
        { ...line(left), editedBy: "tab-b" },
        between(" b and more"),
        OWNER,
      );

      expect(result?.content).toEqual(line(merged).content);
    },
  );
});
