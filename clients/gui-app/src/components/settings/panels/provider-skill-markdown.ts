import { parseDocument } from "yaml";

/** The file a skill directory is defined by, per the Agent Skills layout. */
export const SKILL_ENTRY_FILE = "SKILL.md";

/** Agent Skills name pattern (open standard). Mirrors the host's own copy. */
export const SKILL_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

type SplitSkillMarkdown = {
  /** The front matter as written, its two `---` lines included. */
  readonly frontmatter: string | null;
  readonly body: string;
};

/**
 * A SKILL.md's leading YAML front matter, apart from the Markdown body after
 * it. The body has to go to the renderer without that block: a Markdown
 * renderer with no front matter plugin reads `---` as a thematic break and
 * prints the block as a `<hr>`-delimited paragraph of `key: value` lines.
 *
 * Deliberately narrow: only a block that starts at byte 0, opened by `---`,
 * or `---yaml` / `--- yml` as the store also accepts (not the `+++`/TOML
 * variant, which the skill format does not use). Anything
 * else is body content and is returned untouched - a skill whose body legitimately
 * opens with a horizontal rule must not lose its first section.
 */
export function splitSkillFrontmatter(raw: string): SplitSkillMarkdown {
  // Tolerate a UTF-8 BOM and CRLF; neither is exotic in a file a user may have
  // written on Windows, and both would otherwise defeat the open-fence match.
  const text = raw.replace(/^\uFEFF/, "");
  const opener = /^---[ \t]*(?:ya?ml)?[ \t]*\r?\n/i.exec(text);
  if (opener === null) return { frontmatter: null, body: raw };
  const closer = /^---[ \t]*$/m.exec(text.slice(opener[0].length));
  if (closer === null) return { frontmatter: null, body: raw };
  const frontmatterEnd = opener[0].length + closer.index + closer[0].length;
  return {
    frontmatter: text.slice(0, frontmatterEnd),
    body: text.slice(frontmatterEnd).replace(/^\s*\r?\n/, ""),
  };
}

export type ParsedSkillMarkdown = {
  readonly name: string | null;
  readonly description: string | null;
  readonly body: string;
};

/**
 * Name + description from the leading YAML block, body via
 * {@link splitSkillFrontmatter}.
 */
export function parseSkillMarkdown(raw: string): ParsedSkillMarkdown {
  const split = splitSkillFrontmatter(raw);
  if (split.frontmatter === null) {
    return { name: null, description: null, body: split.body };
  }
  return {
    name: skillName(split.frontmatter),
    description: yamlScalar(split.frontmatter, "description"),
    body: split.body,
  };
}

function skillName(block: string): string | null {
  const header = block.slice(block.indexOf("\n") + 1, block.lastIndexOf("\n"));
  try {
    const document = parseDocument(header, { merge: true });
    if (document.errors.length === 0 && document.warnings.length === 0) {
      const name = document.get("name");
      if (typeof name === "string") {
        const trimmed = name.trim();
        return trimmed.length === 0 ? null : trimmed;
      }
    }
  } catch {
    // The editor also reads incomplete front matter while the person types.
  }
  return yamlScalar(block, "name");
}

function yamlScalar(block: string, key: string): string | null {
  const match = new RegExp(`^${key}:[ \t]*(.*)$`, "m").exec(block);
  if (match === null) return null;
  const raw = match[1].trim();
  if (raw.length === 0) return null;
  // The row already carries the host's parsed description. Falling back to it
  // is safer than treating a YAML block-scalar marker as the description.
  if (raw.startsWith("|") || raw.startsWith(">")) return null;
  if (raw.startsWith('"') && raw.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === "string" ? parsed : raw.slice(1, -1);
    } catch {
      return raw.slice(1, -1);
    }
  }
  if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) {
    return raw.slice(1, -1);
  }
  return raw;
}
