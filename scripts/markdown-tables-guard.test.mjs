import assert from "node:assert/strict";
import { test } from "node:test";

import { findTableViolations } from "../guards/markdown-tables.mjs";

// The positive controls matter as much as the failures: a guard that flags valid
// markup gets `--no-verify`-ed around within a week.
test("a well-formed table reports nothing", () => {
  const text = [
    "| column | meaning |",
    "| --- | --- |",
    "| `a` | first |",
    "| `b` | second |",
  ].join("\n");
  assert.deepEqual(findTableViolations(text), []);
});

test("a pipe inside an inline code span still splits the cell", () => {
  const text = [
    "| run | result |",
    "| --- | --- |",
    "| main | `3 failed | 26 passed (29)` |",
  ].join("\n");
  const violations = findTableViolations(text);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].line, 3);
  assert.match(violations[0].message, /header declares 2/);
});

test("an escaped pipe inside a code span is treated as text", () => {
  const text = [
    "| run | result |",
    "| --- | --- |",
    "| main | `3 failed \\| 26 passed (29)` |",
  ].join("\n");
  assert.deepEqual(findTableViolations(text), []);
});

test("a row that lost a cell is reported on its own line", () => {
  const text = [
    "| a | b | c |",
    "| --- | --- | --- |",
    "| 1 | 2 | 3 |",
    "| 1 | 2 |",
  ].join("\n");
  const violations = findTableViolations(text);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].line, 4);
});

test("a header and delimiter row that disagree are reported", () => {
  const text = ["| a | b | c |", "| --- | --- |", "| 1 | 2 | 3 |"].join("\n");
  const violations = findTableViolations(text);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].line, 2);
  assert.match(violations[0].message, /delimiter row has 2 cells/);
});

test("a missing delimiter row is reported", () => {
  const text = ["| a | b |", "| 1 | 2 |"].join("\n");
  const violations = findTableViolations(text);
  assert.equal(violations.length, 1);
  assert.match(violations[0].message, /delimiter row/);
});

test("a wrapped row silently ends the table and is reported", () => {
  const text = [
    "| requirement | evidence | status |",
    "| --- | --- | --- |",
    "| sized so it reviews cleanly |",
    "commit subjects fix, perf and test; eight branches",
    "| never push upstream | gh pr list | met |",
  ].join("\n");
  const violations = findTableViolations(text);
  // Both halves fire, and they are separate facts: the row is short on its line,
  // and the table has already ended, so the row below it is a paragraph too.
  assert.equal(violations.length, 2);
  assert.equal(violations[0].line, 3);
  assert.match(violations[0].message, /header declares 3/);
  assert.equal(violations[1].line, 5);
  assert.match(violations[1].message, /no longer renders as a table/);
});

test("pipes inside a fenced code block are not a table", () => {
  const text = [
    "The shape is:",
    "",
    "```",
    "| a | b |",
    "| --- |",
    "```",
    "",
    "done",
  ].join("\n");
  assert.deepEqual(findTableViolations(text), []);
});

test("a table indented inside a list item is checked with the same rules", () => {
  const text = [
    "- counts:",
    "",
    "  | a | b |",
    "  | --- | --- |",
    "  | 1 | 2 |",
  ].join("\n");
  assert.deepEqual(findTableViolations(text), []);
});

test("CRLF input reaches the same verdict as LF", () => {
  const lf = ["| a | b |", "| --- | --- |", "| `x | y` | b |"].join("\n");
  const crlf = lf.split("\n").join("\r\n");
  assert.equal(findTableViolations(crlf).length, 1);
  assert.deepEqual(findTableViolations(crlf), findTableViolations(lf));
});
