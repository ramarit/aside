import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { enrichGitOwnership, ownerFromAuthor } from "../src/enrich/git-owner.js";
import type { SchemaIR } from "../src/ir/types.js";
import { runGit } from "../src/util/git.js";
import { cleanup, makeTempDir } from "./helpers.js";

describe("git ownership", () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => cleanup(directory)));
  });

  it("formats GitHub noreply and human authors", () => {
    expect(ownerFromAuthor("Alice", "12345+alice@users.noreply.github.com")).toBe("@alice");
    expect(ownerFromAuthor("Alice Smith", "alice@example.com")).toBe("@alice-smith");
    expect(ownerFromAuthor("", "alice@example.com")).toBe("alice@example.com");
  });

  it("infers the owner from recent git history", async () => {
    const rootDir = await makeTempDir("aside-git-");
    directories.push(rootDir);
    await runGit(rootDir, ["init"]);
    await runGit(rootDir, ["config", "user.name", "Alice Smith"]);
    await runGit(rootDir, ["config", "user.email", "12345+alice@users.noreply.github.com"]);
    await writeFile(join(rootDir, "schema.prisma"), "model User {\n  id String @id\n}\n", "utf8");
    await runGit(rootDir, ["add", "."]);
    await runGit(rootDir, ["commit", "-m", "add user model"]);

    const ir: SchemaIR = {
      version: "1.0",
      generatedAt: new Date().toISOString(),
      sources: ["prisma"],
      enums: [],
      tables: [
        {
          name: "users",
          schema: "public",
          kind: "table",
          sourceType: "prisma",
          sourceFile: "schema.prisma",
          columns: [],
          foreignKeys: [],
          indexes: [],
          codeReferences: [],
        },
      ],
    };

    const result = await enrichGitOwnership(ir, { rootDir });
    expect(result.tablesWithOwner).toBe(1);
    expect(ir.tables[0]!.owner).toBe("@alice");
    expect(ir.tables[0]!.lastModifiedAt).toBeTruthy();
    expect(result.commitMessages.get("users")).toBe("add user model");
  });

  it("degrades gracefully outside a git repository", async () => {
    const rootDir = await makeTempDir("aside-nogit-");
    directories.push(rootDir);
    const ir: SchemaIR = {
      version: "1.0",
      generatedAt: new Date().toISOString(),
      sources: ["prisma"],
      enums: [],
      tables: [
        {
          name: "users",
          schema: "public",
          kind: "table",
          sourceType: "prisma",
          sourceFile: "schema.prisma",
          columns: [],
          foreignKeys: [],
          indexes: [],
          codeReferences: [],
        },
      ],
    };
    const result = await enrichGitOwnership(ir, { rootDir });
    expect(result.tablesWithOwner).toBe(0);
    expect(ir.tables[0]!.owner).toBeUndefined();
  });
});
