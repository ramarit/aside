import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));

export function fixturePath(name: string): string {
  return join(here, "fixtures", name);
}

export async function makeTempDir(prefix = "aside-test-"): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

export async function copyFixture(name: string): Promise<string> {
  const directory = await makeTempDir();
  await cp(fixturePath(name), directory, { recursive: true });
  return directory;
}

export async function cleanup(directory: string): Promise<void> {
  await rm(directory, { recursive: true, force: true });
}
