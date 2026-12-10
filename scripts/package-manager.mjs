import process from "node:process";

/**
 * On Windows Node cannot spawn pnpm the obvious way: the extensionless shim is not found because spawn does
 * not apply PATHEXT (`ENOENT`), and naming `pnpm.cmd` directly is refused since CVE-2024-27980 (`EINVAL`).
 * The supported route is `shell: true`, which requires every argument to be shell-safe, so the arguments are
 * validated here rather than passed through. Only the launcher names in {@link LauncherCommands} need that: a
 * real executable such as `docker` spawns correctly without a shell, and forcing one on it would both mangle
 * quoted arguments like `psql -c "SELECT ..."` and widen the injection surface.
 */
const ShellSafeArgument = /^[A-Za-z0-9._/@:=,-]+$/;

const LauncherCommands = new Set(["pnpm", "npx"]);

export function shellOptions(command, args, platform = process.platform, values = process.env) {
  if (platform !== "win32" || values.FACILITY_SPAWN_SHELL === "0") return {};
  if (!LauncherCommands.has(command)) return {};
  for (const argument of args ?? []) {
    if (!ShellSafeArgument.test(String(argument))) {
      throw new Error(`refusing to run ${command} through a shell with an unsafe argument: ${argument}`);
    }
  }
  return { shell: true };
}
