/** Masks an email for account display by retaining the first character of each part. */
export function redactEmail(email: string): string {
  const atIndex = email.indexOf("@");
  if (atIndex <= 0) return "•••";
  const domain = email.slice(atIndex + 1);
  const domainFirstChar = domain.slice(0, 1);
  return `${email.slice(0, 1)}•••@${domainFirstChar}…`;
}
