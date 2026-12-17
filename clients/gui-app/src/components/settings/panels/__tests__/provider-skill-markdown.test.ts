import { describe, expect, it } from "vitest";
import {
  parseSkillMarkdown,
  splitSkillFrontmatter,
} from "@/components/settings/panels/provider-skill-markdown";

describe("splitSkillFrontmatter", () => {
  it("keeps the leading frontmatter block as written, apart from the body", () => {
    const raw = '---\nname: find-skills\ndescription: "Finds"\n---\n\n# Body\n';
    expect(splitSkillFrontmatter(raw)).toEqual({
      frontmatter: '---\nname: find-skills\ndescription: "Finds"\n---',
      body: "# Body\n",
    });
  });

  it("keeps a body that merely opens with a horizontal rule", () => {
    // `---` followed by prose is a thematic break, not an unterminated
    // frontmatter block. Losing it would delete the skill's first section.
    const raw = "---\n\nSome instructions.\n";
    expect(splitSkillFrontmatter(raw).body).toBe(raw);
  });

  it("returns the input untouched when there is no frontmatter at all", () => {
    const raw = "# Just a heading\n\nBody text.\n";
    expect(splitSkillFrontmatter(raw).body).toBe(raw);
  });

  it("returns the input untouched when the block is never closed", () => {
    const raw = "---\nname: broken\ndescription: no terminator\n";
    expect(splitSkillFrontmatter(raw).body).toBe(raw);
  });

  it("handles CRLF and a UTF-8 BOM", () => {
    const raw = "﻿---\r\nname: x\r\n---\r\n\r\nBody\r\n";
    expect(splitSkillFrontmatter(raw).body).toBe("Body\r\n");
  });

  it("does not treat a `---` inside the body as a second opener", () => {
    const raw = "---\nname: x\n---\n\nOne\n\n---\n\nTwo\n";
    expect(splitSkillFrontmatter(raw).body).toBe("One\n\n---\n\nTwo\n");
  });

  it("yields an empty body for a skill that is frontmatter only", () => {
    expect(splitSkillFrontmatter("---\nname: x\n---\n").body).toBe("");
  });
});

describe("parseSkillMarkdown", () => {
  it("unquotes a JSON-quoted description", () => {
    const raw =
      '---\nname: find-skills\ndescription: "Helps users \\"discover\\" skills."\n---\n\n# Body\n';
    expect(parseSkillMarkdown(raw)).toEqual({
      name: "find-skills",
      description: 'Helps users "discover" skills.',
      body: "# Body\n",
    });
  });

  it("returns null name/description and the raw body when frontmatter is missing", () => {
    const raw = "# Just a heading\n\nBody text.\n";
    expect(parseSkillMarkdown(raw)).toEqual({
      name: null,
      description: null,
      body: raw,
    });
  });

  it("returns the body after the frontmatter", () => {
    const raw =
      '---\nname: find-skills\ndescription: "Helps"\n---\n\n# When to use\n';
    const parsed = parseSkillMarkdown(raw);
    expect(parsed.body).toBe("# When to use\n");
    expect(parsed.body).not.toContain("description:");
  });

  it("returns a null description for YAML block-scalar markers", () => {
    expect(
      parseSkillMarkdown(
        "---\nname: find-skills\ndescription: |\n  Multi\n  line\n---\n\n# Body\n",
      ),
    ).toEqual({
      name: "find-skills",
      description: null,
      body: "# Body\n",
    });
    expect(
      parseSkillMarkdown(
        "---\nname: find-skills\ndescription: >\n  Folded\n  text\n---\n\n# Body\n",
      ),
    ).toEqual({
      name: "find-skills",
      description: null,
      body: "# Body\n",
    });
  });
});
