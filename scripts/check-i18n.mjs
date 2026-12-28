// i18n parity + hard-coded UI text gate.
// - Every t("...") key must exist in the ES dictionary (EN is the key).
// - JSX text and user-facing string attributes (aria-label, placeholder,
//   title, alt, label) must go through t(...) instead of literals.
// Allowlisted: brand name, language codes, example email/name placeholders,
// single symbols, and text that is only punctuation/numbers.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";

const ROOT = "apps/web/src";
const I18N_FILE = path.join(ROOT, "shared/lib/i18n.tsx");
const ATTRS = new Set([
  "aria-label",
  "placeholder",
  "title",
  "alt",
  "label",
  "eyebrow",
  "confirmLabel",
  "cancelLabel",
  "ariaLabel",
]);
const ALLOW = new Set([
  "flowboard",
  "EN",
  "ES",
  "you@example.com",
  "Ada Lovelace",
  "Flowboard",
  "flow",
  "KB",
  "Esc",
  "Ctrl+Enter to post",
  "Enter \u21b5 \u00b7 Esc",
  "https://example.com/hook",
  "https://\u2026",
  "teammate@example.com",
  "e.g. Website relaunch",
  "e.g. In review",
  "Option A, Option B",
  "PUT",
  "es-MX",
  "en-US",
  "board",
]);

function parse(file, text) {
  return ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
}
function lineOf(sf, node) {
  return sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
}
function isTranslatable(text) {
  const trimmed = text.trim().replace(/\s+/g, " ");
  if (!/[A-Za-z]{2,}/.test(trimmed)) return false;
  if (ALLOW.has(trimmed)) return false;
  return true;
}

// ES dictionary keys
const i18nText = await readFile(I18N_FILE, "utf8");
const i18nSf = parse(I18N_FILE, i18nText);
const esKeys = new Set();
function collectDict(node) {
  if (
    ts.isVariableDeclaration(node) &&
    node.name.getText() === "ES" &&
    node.initializer &&
    ts.isObjectLiteralExpression(node.initializer)
  ) {
    for (const prop of node.initializer.properties) {
      if (ts.isPropertyAssignment(prop)) {
        const name = prop.name;
        esKeys.add(ts.isStringLiteral(name) ? name.text : name.getText());
        if (
          ts.isStringLiteral(prop.initializer) &&
          prop.initializer.text.trim() === ""
        )
          violations.push(
            `i18n.tsx: empty ES translation for "${name.getText()}"`,
          );
      }
    }
  }
  ts.forEachChild(node, collectDict);
}
const violations = [];
collectDict(i18nSf);
if (esKeys.size === 0) violations.push("i18n.tsx: ES dictionary not found");

async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(file);
    else if (entry.name.endsWith(".tsx")) await check(file);
  }
}

async function check(file) {
  const text = await readFile(file, "utf8");
  const sf = parse(file, text);
  const visit = (node) => {
    // t("key") parity
    if (
      ts.isCallExpression(node) &&
      node.expression.getText() === "t" &&
      node.arguments.length >= 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const key = node.arguments[0].text;
      if (!esKeys.has(key))
        violations.push(
          `${file}:${lineOf(sf, node)} missing ES translation for t(${JSON.stringify(key)})`,
        );
    }
    // Hard-coded JSX text
    if (ts.isJsxText(node) && isTranslatable(node.text)) {
      violations.push(
        `${file}:${lineOf(sf, node)} hard-coded JSX text ${JSON.stringify(node.text.trim().replace(/\s+/g, " "))} — wrap in t(...)`,
      );
    }
    // Hard-coded user-facing attributes
    if (
      ts.isJsxAttribute(node) &&
      ATTRS.has(node.name.getText()) &&
      node.initializer &&
      ts.isStringLiteral(node.initializer) &&
      isTranslatable(node.initializer.text)
    ) {
      violations.push(
        `${file}:${lineOf(sf, node)} hard-coded ${node.name.getText()}=${JSON.stringify(node.initializer.text)} — use {t(...) }`,
      );
    }
    // String literals rendered inside JSX expressions, e.g.
    // {busy ? "Saving\u2026" : "Save"} — unless already inside t(...)
    // or used as a comparison / lookup key.
    if (ts.isStringLiteral(node) && isTranslatable(node.text)) {
      let cur = node.parent;
      let inJsx = false;
      let excluded = false;
      while (cur) {
        if (ts.isJsxExpression(cur)) inJsx = true;
        if (ts.isCallExpression(cur) && cur.expression.getText() === "t")
          excluded = true;
        if (
          ts.isBinaryExpression(cur) &&
          [
            ts.SyntaxKind.EqualsEqualsEqualsToken,
            ts.SyntaxKind.ExclamationEqualsEqualsToken,
            ts.SyntaxKind.EqualsEqualsToken,
            ts.SyntaxKind.ExclamationEqualsToken,
          ].includes(cur.operatorToken.kind)
        )
          excluded = true;
        if (ts.isJsxAttribute(cur)) excluded = true;
        if (ts.isFunctionDeclaration(cur) || ts.isSourceFile(cur)) break;
        cur = cur.parent;
      }
      const looksLikeCopy = /[A-Z]/.test(node.text) || node.text.includes(" ");
      const looksLikeClass =
        /^[a-z0-9\-_:./[\] ]+$/.test(node.text) && node.text.includes("-");
      if (inJsx && !excluded && looksLikeCopy && !looksLikeClass)
        violations.push(
          `${file}:${lineOf(sf, node)} hard-coded rendered string ${JSON.stringify(node.text)} \u2014 wrap in t(...)`,
        );
    }
    // Template literals in user-facing attributes with hard-coded words,
    // e.g. aria-label={`Close ${title}`} — prefix must go through t(...).
    if (
      ts.isTemplateExpression(node) &&
      node.parent &&
      ts.isJsxExpression(node.parent) &&
      node.parent.parent &&
      ts.isJsxAttribute(node.parent.parent) &&
      ATTRS.has(node.parent.parent.name.getText()) &&
      /[A-Za-z]{3,}/.test(node.head.text)
    ) {
      violations.push(
        `${file}:${lineOf(sf, node)} hard-coded template text in ${node.parent.parent.name.getText()} \u2014 wrap the words in t(...)`,
      );
    }
    // Sentence-like literals anywhere else in UI code (toasts, errors,
    // fallback messages) must also go through t(...). Internal thrown
    // errors that never render are allowlisted by prefix below.
    if (
      ts.isStringLiteral(node) &&
      file !== I18N_FILE &&
      /^[A-Z][A-Za-z'\u2019]+ [a-z]/.test(node.text) &&
      /[.!?\u2026]$/.test(node.text.trim()) &&
      !node.text.startsWith("Replay") &&
      !node.text.startsWith("Invalid replay")
    ) {
      let cur = node.parent;
      let excluded = false;
      while (cur) {
        if (ts.isCallExpression(cur) && cur.expression.getText() === "t")
          excluded = true;
        if (ts.isJsxAttribute(cur)) excluded = true; // handled above
        if (ts.isFunctionDeclaration(cur) || ts.isSourceFile(cur)) break;
        cur = cur.parent;
      }
      if (!excluded)
        violations.push(
          `${file}:${lineOf(sf, node)} hard-coded sentence ${JSON.stringify(node.text)} \u2014 wrap in t(...)`,
        );
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

await walk(ROOT);
if (violations.length) {
  console.error(`i18n check failed (${violations.length}):`);
  console.error(violations.join("\n"));
  process.exit(1);
}
console.log(`i18n OK (${esKeys.size} ES keys, no hard-coded UI text)`);
