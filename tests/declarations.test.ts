import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import * as ts from "typescript";
import { expect } from "./helpers/expect";

describe("published type declarations", () => {
  // https://github.com/openfga/js-sdk/issues/194
  test("should compile for consumers using exactOptionalPropertyTypes", () => {
    const root = process.cwd();
    // Inside the repo, so the declarations can resolve packages from node_modules
    const outDir = mkdtempSync(join(root, ".test-dist", "declarations-"));

    try {
      const options: ts.CompilerOptions = {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.CommonJS,
        strict: true,
        types: ["node"],
      };

      ts.createProgram([join(root, "index.ts")], {
        ...options,
        rootDir: root,
        outDir,
        declaration: true,
        emitDeclarationOnly: true,
      }).emit();

      const consumer = ts.createProgram([join(outDir, "index.d.ts")], {
        ...options,
        noEmit: true,
        exactOptionalPropertyTypes: true,
        skipLibCheck: false,
      });
      // Only report problems in our own declarations, not in those of dependencies
      const errors = ts.getPreEmitDiagnostics(consumer)
        .filter(({ file }) => !file?.fileName.includes("/node_modules/"))
        .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, "\n"));

      expect(consumer.getSourceFile(join(outDir, "index.d.ts")) !== undefined).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
