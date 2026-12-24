export const encoder = new TextEncoder();

export function skillMarkdown(name: string, description: string): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\nSteps.\n`;
}

export function makeFile(name: string, bytes: Uint8Array): File {
  return new File([new Uint8Array(bytes)], name);
}
