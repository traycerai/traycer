/** The first DNS label, or the original name when there is no first label. */
export function shortMachineName(name: string): string {
  return name.split(".")[0] || name;
}
