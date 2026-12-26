// Leave a gap for the real caller without merging two adjacent fixture IDs.
export function fixturePid(id: number): number {
  return id < process.pid ? id : id + 1;
}
