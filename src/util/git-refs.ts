import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorMessage } from "./fs.js";
import { resolveCommit, runGit } from "./git.js";

export interface MaterializedRef {
  rootDir: string;
  commitSha: string;
  cleanup(): Promise<void>;
}

/**
 * Materialize a git ref in a temporary worktree. Used by `diff --base` so the
 * base schema is parsed with the same source paths as the working tree without
 * touching the user's checkout.
 */
export async function materializeGitRef(rootDir: string, ref: string): Promise<MaterializedRef> {
  let commitSha: string;
  try {
    commitSha = await resolveCommit(rootDir, ref);
  } catch {
    throw new Error(
      `Could not resolve git ref "${ref}". Fetch it first (for GitHub Actions, use actions/checkout with fetch-depth: 0).`,
    );
  }

  const parent = await mkdtemp(join(tmpdir(), "withaside-ref-"));
  const worktree = join(parent, "repo");
  try {
    await runGit(rootDir, ["worktree", "add", "--detach", "--quiet", worktree, commitSha]);
  } catch (error) {
    await rm(parent, { recursive: true, force: true });
    throw new Error(`Could not create a temporary worktree for "${ref}": ${errorMessage(error)}`);
  }

  let cleanedUp = false;
  return {
    rootDir: worktree,
    commitSha,
    async cleanup() {
      if (cleanedUp) return;
      cleanedUp = true;
      try {
        await runGit(rootDir, ["worktree", "remove", "--force", "--quiet", worktree], {
          allowFailure: true,
        });
      } finally {
        await rm(parent, { recursive: true, force: true });
      }
    },
  };
}
