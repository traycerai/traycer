import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  readSkillDrop,
  type DroppedEntry,
  type DroppedSkill,
  type SkillDrop,
  type SkillFolderFile,
} from "../skill-drop";

const encoder = new TextEncoder();

function bytes(text: string): Uint8Array {
  return encoder.encode(text);
}

function validSkillMarkdown(name: string, description: string): Uint8Array {
  return bytes(
    `---\nname: ${name}\ndescription: ${description}\n---\nFollow these steps.\n`,
  );
}

function zipFile(
  name: string,
  entries: Readonly<Record<string, Uint8Array>>,
): DroppedEntry {
  return { kind: "file", name, bytes: zipSync({ ...entries }) };
}

function folder(
  name: string,
  files: readonly { readonly path: string; readonly bytes: Uint8Array }[],
): DroppedEntry {
  return { kind: "folder", name, files };
}

function filePaths(files: readonly SkillFolderFile[]): string[] {
  return files.map((file) => file.path);
}

function expectSkill(result: SkillDrop): DroppedSkill {
  expect(result.kind).toBe("skill");
  if (result.kind !== "skill") {
    throw new Error(`Expected skill drop, got ${result.kind}`);
  }
  return result;
}

describe("accepted skill drops", () => {
  const skillMd = validSkillMarkdown(
    "deploy-notes",
    "Checklist before shipping.",
  );

  it("accepts a folder with SKILL.md at its root", () => {
    const result = expectSkill(
      readSkillDrop([
        folder("deploy-notes", [
          { path: "SKILL.md", bytes: skillMd },
          { path: "references/checklist.md", bytes: bytes("Item 1\n") },
        ]),
      ]),
    );

    expect(result.label).toBe("deploy-notes");
    expect(result.name).toBe("deploy-notes");
    expect(result.description).toBe("Checklist before shipping.");
    expect(filePaths(result.files)).toEqual([
      "SKILL.md",
      "references/checklist.md",
    ]);
  });

  it("accepts a zip with SKILL.md at its root", () => {
    const result = expectSkill(
      readSkillDrop([
        zipFile("deploy-notes.zip", {
          "SKILL.md": skillMd,
          "guide.md": bytes("Guide\n"),
        }),
      ]),
    );

    expect(result.name).toBe("deploy-notes");
    expect(filePaths(result.files)).toEqual(["SKILL.md", "guide.md"]);
  });

  it("accepts a zip with one top folder holding SKILL.md and strips that folder", () => {
    const result = expectSkill(
      readSkillDrop([
        zipFile("deploy-notes.zip", {
          "deploy-notes/SKILL.md": skillMd,
          "deploy-notes/notes/extra.md": bytes("Extra\n"),
        }),
      ]),
    );

    expect(result.name).toBe("deploy-notes");
    expect(filePaths(result.files)).toEqual(["SKILL.md", "notes/extra.md"]);
  });

  it("accepts a zip with backslash separators or leading ./", () => {
    const backslash = expectSkill(
      readSkillDrop([
        zipFile("windows.zip", {
          "deploy-notes\\SKILL.md": skillMd,
          "deploy-notes\\notes\\extra.md": bytes("Extra\n"),
        }),
      ]),
    );
    expect(filePaths(backslash.files)).toEqual(["SKILL.md", "notes/extra.md"]);

    const dotSlash = expectSkill(
      readSkillDrop([
        zipFile("dotslash.zip", {
          "./SKILL.md": skillMd,
          "./guide.md": bytes("Guide\n"),
        }),
      ]),
    );
    expect(filePaths(dotSlash.files)).toEqual(["SKILL.md", "guide.md"]);
  });

  it("accepts a zip containing a root ./ or .\\ directory entry alongside SKILL.md", () => {
    const withDotSlash = expectSkill(
      readSkillDrop([
        zipFile("root-dot-slash.zip", {
          "./": new Uint8Array(0),
          "./SKILL.md": skillMd,
        }),
      ]),
    );
    expect(filePaths(withDotSlash.files)).toEqual(["SKILL.md"]);

    const withDotBackslash = expectSkill(
      readSkillDrop([
        zipFile("root-dot-backslash.zip", {
          ".\\": new Uint8Array(0),
          ".\\SKILL.md": skillMd,
        }),
      ]),
    );
    expect(filePaths(withDotBackslash.files)).toEqual(["SKILL.md"]);
  });

  it("accepts a single SKILL.md", () => {
    const result = expectSkill(
      readSkillDrop([{ kind: "file", name: "SKILL.md", bytes: skillMd }]),
    );

    expect(result.label).toBe("SKILL.md");
    expect(result.name).toBe("deploy-notes");
    expect(filePaths(result.files)).toEqual(["SKILL.md"]);
  });
});

describe("a SKILL.md whose plain name or description YAML cannot read", () => {
  const decoder = new TextDecoder();

  it("quotes the name and description lines, leaves every other byte as given, and reads the stored file strictly", () => {
    const original =
      "---\nname: deploy-steps\ndescription: Use when: shipping a release\nlicense: MIT\n---\nNote: keep this line as is.\n";
    const guide = bytes("Guide: untouched\n");
    const result = expectSkill(
      readSkillDrop([
        folder("deploy-steps", [
          { path: "SKILL.md", bytes: bytes(original) },
          { path: "references/guide.md", bytes: guide },
        ]),
      ]),
    );

    expect(result.name).toBe("deploy-steps");
    expect(result.description).toBe("Use when: shipping a release");
    expect(filePaths(result.files)).toEqual([
      "SKILL.md",
      "references/guide.md",
    ]);
    const stored = result.files[0].bytes;
    expect(decoder.decode(stored)).toBe(
      '---\nname: "deploy-steps"\ndescription: "Use when: shipping a release"\nlicense: MIT\n---\nNote: keep this line as is.\n',
    );
    expect(result.files[1].bytes).toEqual(guide);

    const reread = expectSkill(
      readSkillDrop([folder("deploy-steps", [...result.files])]),
    );
    expect(reread.name).toBe("deploy-steps");
    expect(reread.description).toBe("Use when: shipping a release");
    expect(reread.files[0].bytes).toEqual(stored);
  });

  it("keeps the carriage return of each quoted line", () => {
    const result = expectSkill(
      readSkillDrop([
        {
          kind: "file",
          name: "SKILL.md",
          bytes: bytes(
            "---\r\nname: deploy-steps\r\ndescription: Use when: shipping\r\n---\r\nBody\r\n",
          ),
        },
      ]),
    );

    expect(result.description).toBe("Use when: shipping");
    expect(decoder.decode(result.files[0].bytes)).toBe(
      '---\r\nname: "deploy-steps"\r\ndescription: "Use when: shipping"\r\n---\r\nBody\r\n',
    );
  });

  it("refuses a name holding a colon and a space, which no skill name can hold", () => {
    expect(
      readSkillDrop([
        {
          kind: "file",
          name: "SKILL.md",
          bytes: bytes(
            "---\nname: deploy: steps\ndescription: Ships a release.\n---\nBody\n",
          ),
        },
      ]),
    ).toEqual({ kind: "not-a-skill", label: "SKILL.md" });
  });

  it("refuses front matter that quoting the name and description cannot fix", () => {
    const unclosedList = bytes(
      "---\nname: deploy-steps\ndescription: Use when: shipping\ntags: [a, b\n---\nBody\n",
    );
    const badIndentation = bytes(
      "---\nname: deploy-steps\ndescription: Use when: shipping\nmetadata:\n  owner: me\n stray: line\n---\nBody\n",
    );

    expect(
      readSkillDrop([{ kind: "file", name: "SKILL.md", bytes: unclosedList }]),
    ).toEqual({ kind: "not-a-skill", label: "SKILL.md" });
    expect(
      readSkillDrop([
        { kind: "file", name: "SKILL.md", bytes: badIndentation },
      ]),
    ).toEqual({ kind: "not-a-skill", label: "SKILL.md" });
  });

  it.each([
    ["description: ~", "name: deploy-steps\ndescription: ~"],
    ["description: null", "name: deploy-steps\ndescription: null"],
    ["description: true", "name: deploy-steps\ndescription: true"],
    [
      "a description that is only a comment",
      "name: deploy-steps\ndescription: # TODO fill in",
    ],
    ["name: 123", "name: 123\ndescription: Ships a release."],
  ])(
    "refuses front matter YAML reads but the store refuses, rather than quoting it into a string: %s",
    (_label, frontMatterLines) => {
      expect(
        readSkillDrop([
          {
            kind: "file",
            name: "SKILL.md",
            bytes: bytes(`---\n${frontMatterLines}\n---\nBody\n`),
          },
        ]),
      ).toEqual({ kind: "not-a-skill", label: "SKILL.md" });
    },
  );

  it("refuses a description line followed by a comment, and a name key with no space after the colon", () => {
    const descriptionWithComment = bytes(
      "---\nname: deploy-steps\ndescription: Use when: shipping # internal note\n---\nBody\n",
    );
    const nameWithoutSpace = bytes(
      "---\nname:deploy-steps\ndescription: Use when: shipping\n---\nBody\n",
    );

    expect(
      readSkillDrop([
        { kind: "file", name: "SKILL.md", bytes: descriptionWithComment },
      ]),
    ).toEqual({ kind: "not-a-skill", label: "SKILL.md" });
    expect(
      readSkillDrop([
        { kind: "file", name: "SKILL.md", bytes: nameWithoutSpace },
      ]),
    ).toEqual({ kind: "not-a-skill", label: "SKILL.md" });
  });

  it("keeps a leading byte-order mark in the stored file", () => {
    const byteOrderMark = Uint8Array.of(0xef, 0xbb, 0xbf);
    const stored = (text: string): Uint8Array =>
      Uint8Array.of(...byteOrderMark, ...bytes(text));

    const result = expectSkill(
      readSkillDrop([
        {
          kind: "file",
          name: "SKILL.md",
          bytes: stored(
            "---\nname: deploy-steps\ndescription: Use when: shipping\n---\nBody\n",
          ),
        },
      ]),
    );

    expect(result.description).toBe("Use when: shipping");
    expect(result.files[0].bytes).toEqual(
      stored(
        '---\nname: "deploy-steps"\ndescription: "Use when: shipping"\n---\nBody\n',
      ),
    );
  });
});

describe("refused drops", () => {
  const skillMd = validSkillMarkdown(
    "deploy-notes",
    "Checklist before shipping.",
  );

  it("refuses a .txt file", () => {
    expect(
      readSkillDrop([
        { kind: "file", name: "notes.txt", bytes: bytes("hello") },
      ]),
    ).toEqual({ kind: "not-a-skill", label: "notes.txt" });
  });

  it("refuses SKILL.md with no name, an invalid name, or no description", () => {
    const missingName = bytes(
      "---\ndescription: Has description.\n---\nBody\n",
    );
    const invalidName = bytes(
      "---\nname: Bad_Name\ndescription: Has description.\n---\nBody\n",
    );
    const missingDescription = bytes("---\nname: valid-name\n---\nBody\n");

    expect(
      readSkillDrop([{ kind: "file", name: "SKILL.md", bytes: missingName }]),
    ).toEqual({ kind: "not-a-skill", label: "SKILL.md" });
    expect(
      readSkillDrop([{ kind: "file", name: "SKILL.md", bytes: invalidName }]),
    ).toEqual({ kind: "not-a-skill", label: "SKILL.md" });
    expect(
      readSkillDrop([
        { kind: "file", name: "SKILL.md", bytes: missingDescription },
      ]),
    ).toEqual({ kind: "not-a-skill", label: "SKILL.md" });
  });

  it("refuses a zip with two skills", () => {
    const second = validSkillMarkdown("other-skill", "Second skill.");
    expect(
      readSkillDrop([
        zipFile("two-skills.zip", {
          "first/SKILL.md": skillMd,
          "second/SKILL.md": second,
        }),
      ]),
    ).toEqual({ kind: "not-a-skill", label: "two-skills.zip" });

    expect(
      readSkillDrop([
        zipFile("nested-skill.zip", {
          "SKILL.md": skillMd,
          "sub/SKILL.md": second,
        }),
      ]),
    ).toEqual({ kind: "not-a-skill", label: "nested-skill.zip" });
  });

  it("refuses two dropped items", () => {
    expect(
      readSkillDrop([
        { kind: "file", name: "SKILL.md", bytes: skillMd },
        folder("extra", [{ path: "SKILL.md", bytes: skillMd }]),
      ]),
    ).toEqual({ kind: "not-a-skill", label: "SKILL.md, extra" });
  });

  it("refuses paths the store cannot hold: case-only duplicates and a file that is also a folder", () => {
    expect(
      readSkillDrop([
        folder("case-dup", [
          { path: "SKILL.md", bytes: skillMd },
          { path: "Notes.md", bytes: bytes("A") },
          { path: "notes.md", bytes: bytes("B") },
        ]),
      ]),
    ).toEqual({ kind: "not-a-skill", label: "case-dup" });

    expect(
      readSkillDrop([
        folder("file-and-folder", [
          { path: "SKILL.md", bytes: skillMd },
          { path: "docs", bytes: bytes("file") },
          { path: "docs/guide.md", bytes: bytes("nested") },
        ]),
      ]),
    ).toEqual({ kind: "not-a-skill", label: "file-and-folder" });
  });
});

describe("left-out files", () => {
  const skillMd = validSkillMarkdown(
    "deploy-notes",
    "Checklist before shipping.",
  );

  it("omits dot files, __MACOSX, node_modules and editor temporaries so the file count reflects what is sent", () => {
    const result = expectSkill(
      readSkillDrop([
        zipFile("deploy-notes.zip", {
          "deploy-notes/SKILL.md": skillMd,
          "deploy-notes/guide.md": bytes("Keep me\n"),
          "deploy-notes/.DS_Store": bytes("junk"),
          "deploy-notes/.git/HEAD": bytes("ref: refs/heads/main"),
          "__MACOSX/deploy-notes/._SKILL.md": bytes("mac"),
          "deploy-notes/node_modules/pkg/index.js": bytes(
            "module.exports = {}",
          ),
          "deploy-notes/.SKILL.md.swp": bytes("swap"),
          "deploy-notes/guide.md~": bytes("backup"),
          "deploy-notes/.subl42.tmp": bytes("tmp"),
        }),
      ]),
    );

    expect(filePaths(result.files)).toEqual(["SKILL.md", "guide.md"]);
  });
});
