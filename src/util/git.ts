import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface GitResult {
  stdout: string;
  stderr: string;
}

export async function runGit(
  rootDir: string,
  args: string[],
  options: { allowFailure?: boolean; maxBuffer?: number } = {},
): Promise<GitResult> {
  try {
    const result = await execFileAsync("git", ["-C", rootDir, ...args], {
      encoding: "utf8",
      maxBuffer: options.maxBuffer ?? 10 * 1024 * 1024,
      windowsHide: true,
    });
    return { stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    if (options.allowFailure) return { stdout: "", stderr: "" };
    throw error;
  }
}

export async function isGitRepository(rootDir: string): Promise<boolean> {
  try {
    const { stdout } = await runGit(rootDir, ["rev-parse", "--is-inside-work-tree"]);
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}

export async function getHeadSha(rootDir: string): Promise<string | undefined> {
  try {
    const { stdout } = await runGit(rootDir, ["rev-parse", "HEAD"]);
    const sha = stdout.trim();
    return sha.length > 0 ? sha : undefined;
  } catch {
    return undefined;
  }
}

export async function resolveCommit(rootDir: string, ref: string): Promise<string> {
  const { stdout } = await runGit(rootDir, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
  return stdout.trim();
}

export interface GitFileCommit {
  authorName: string;
  authorEmail: string;
  authoredAt: string;
  subject: string;
}

export async function getFileHistory(
  rootDir: string,
  file: string,
  limit = 5,
): Promise<GitFileCommit[]> {
  try {
    const { stdout } = await runGit(rootDir, [
      "log",
      `-n${limit}`,
      "--format=%an%x00%ae%x00%aI%x00%s",
      "--",
      file,
    ]);
    return stdout
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => {
        const [authorName = "", authorEmail = "", authoredAt = "", subject = ""] = line.split("\0");
        return { authorName, authorEmail, authoredAt, subject };
      });
  } catch {
    return [];
  }
}
