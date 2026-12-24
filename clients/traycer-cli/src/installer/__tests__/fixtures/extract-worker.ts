import { extractHostSource } from "../../extract";

// Runs the real extraction in a process of its own, inside the namespace
// where the test mounted its small disk, and prints how it ended.
const [source, targetDir] = process.argv.slice(2);

extractHostSource({
  source: String(source),
  targetDir: String(targetDir),
  onEntry: () => undefined,
}).then(
  () => process.stdout.write(JSON.stringify({ rejected: false, code: null })),
  (err: NodeJS.ErrnoException) =>
    process.stdout.write(
      JSON.stringify({ rejected: true, code: err.code ?? null }),
    ),
);
