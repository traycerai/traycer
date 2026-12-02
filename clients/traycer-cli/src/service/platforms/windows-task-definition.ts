/** A read view of the definition. Keep the source bytes for comparisons. */
export function taskDefinitionWithoutComments(
  definition: string,
): string | null {
  let xml = definition;
  // Stripping one comment can join fragments into another opener.
  for (;;) {
    const stripped = xml.replace(/<!--(?:(?!--)[\s\S])*-->/g, "");
    if (stripped === xml) break;
    xml = stripped;
  }
  return xml.includes("<!--") ? null : xml;
}
