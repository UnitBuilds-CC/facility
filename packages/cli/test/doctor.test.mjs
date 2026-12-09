import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { checkProjectManifest } from "../src/doctor.mjs";

const dirs = [];
after(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true });
});

function repoWithPrimary(primary) {
  const dir = mkdtempSync(join(tmpdir(), "facility-doctor-"));
  dirs.push(dir);
  writeFileSync(
    join(dir, ".facility.yml"),
    `version: 1\nrepositories:\n  primary: ${primary}\nenvironment:\n  start: 'true'\n  services:\n    web:\n      port: 3000\n`,
    "utf8",
  );
  return dir;
}

test("doctor accepts a repository shorthand the server also accepts", () => {
  assert.equal(checkProjectManifest(repoWithPrimary("github.com/acme/app")).ok, true);
});

test("doctor rejects dot-only repository segments, as the server manifest parser does", () => {
  const accepted = [];
  for (const primary of ["github.com/../..", "github.com/acme/..", "github.com/../app"]) {
    if (checkProjectManifest(repoWithPrimary(primary)).ok) accepted.push(primary);
  }
  assert.equal(accepted.join(", "), "");
});
