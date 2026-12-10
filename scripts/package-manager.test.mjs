import assert from "node:assert/strict";
import test from "node:test";
import { shellOptions } from "./package-manager.mjs";

const SQL =
  "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'facility_test' AND pid <> pg_backend_pid()";

test("no shell is needed off Windows", () => {
  assert.deepEqual(shellOptions("pnpm", ["lint"], "linux", {}), {});
  assert.deepEqual(shellOptions("pnpm", ["lint"], "darwin", {}), {});
});

test("pnpm on Windows spawns through a shell when the arguments are plain", () => {
  const args = ["--filter", "@facility/api", "exec", "vitest", "run", "test/workspace-runtime.test.ts"];
  assert.deepEqual(shellOptions("pnpm", args, "win32", {}), { shell: true });
});

test("unsafe arguments are refused rather than passed to a shell", () => {
  assert.throws(() => shellOptions("pnpm", ["test/a b.test.ts"], "win32", {}), /unsafe argument/);
  assert.throws(() => shellOptions("pnpm", ["a&&b"], "win32", {}), /unsafe argument/);
  assert.throws(() => shellOptions("pnpm", ['a"b'], "win32", {}), /unsafe argument/);
});

test("FACILITY_SPAWN_SHELL=0 restores the literal spawn", () => {
  assert.deepEqual(shellOptions("pnpm", ["lint"], "win32", { FACILITY_SPAWN_SHELL: "0" }), {});
});

// verify.mjs stage 5 runs `docker compose exec -T postgres psql -c "SELECT ..."`. docker is a real
// executable, so it must keep the direct spawn: forcing a shell there both mangles the quoted SQL and,
// before this case existed, made the guard throw and stopped the release gate.
test("non-launcher commands keep the direct spawn even with shell-hostile arguments", () => {
  assert.deepEqual(
    shellOptions("docker", ["compose", "-f", "docker-compose.dev.yml", "exec", "-T", "postgres", "psql", "-c", SQL], "win32", {}),
    {},
  );
  assert.deepEqual(shellOptions("git", ["-c", "user.name=ci", "commit", "-m", "a b"], "win32", {}), {});
  assert.deepEqual(shellOptions("node", ["scripts/verify.mjs"], "win32", {}), {});
});
