import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

function extractStringRecord(
  sourceFile: ts.SourceFile,
  varName: string,
): Record<string, string> {
  const result: Record<string, string> = {};

  function visit(node: ts.Node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === varName &&
      node.initializer
    ) {
      let init: ts.Expression = node.initializer;
      while (ts.isAsExpression(init) || ts.isSatisfiesExpression(init)) {
        init = init.expression;
      }
      if (ts.isObjectLiteralExpression(init)) {
        for (const prop of init.properties) {
          if (ts.isPropertyAssignment(prop) && ts.isStringLiteral(prop.initializer)) {
            const key =
              ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)
                ? prop.name.text
                : prop.name.getText(sourceFile);
            result[key] = prop.initializer.text;
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return result;
}

function extractPlaceholders(template: string): string[] {
  return [
    ...new Set(
      [...template.matchAll(/{{-?\s*([^},\s]+)(?:[^}]*)}}/g)].map((m) => m[1]),
    ),
  ].sort();
}

test("i18n resources have matching keys and placeholders across en and zh-CN", async () => {
  const i18nPath = path.resolve(import.meta.dirname, "../client/i18n.ts");
  const source = await readFile(i18nPath, "utf8");
  const sf = ts.createSourceFile("i18n.ts", source, ts.ScriptTarget.Latest, true);

  const en = extractStringRecord(sf, "EN_MESSAGES");
  const zh = extractStringRecord(sf, "ZH_CN_MESSAGES");

  const enKeys = Object.keys(en).sort();
  const zhKeys = Object.keys(zh).sort();
  assert.ok(enKeys.length > 0, "EN_MESSAGES should not be empty");
  assert.deepEqual(zhKeys, enKeys, "EN_MESSAGES and ZH_CN_MESSAGES keys must match");

  for (const key of enKeys) {
    assert.deepEqual(
      extractPlaceholders(zh[key]),
      extractPlaceholders(en[key]),
      `Placeholders differ for translation key: ${key}`,
    );
  }
});
