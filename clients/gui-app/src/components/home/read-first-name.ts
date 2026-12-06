/** The first word of a person's name, capitalised; `null` for an email or an empty name. */
export function readFirstName(userName: string): string | null {
  if (userName.includes("@")) return null;

  const firstName = userName
    .replace(/[._-]+/g, " ")
    .trim()
    .split(/\s+/)[0];

  if (firstName.length === 0) return null;
  return `${firstName[0].toUpperCase()}${firstName.slice(1)}`;
}
