import fs from "node:fs/promises";
import path from "node:path";

// Platform-specific launch and log parsing for the managed local VoxCPM2 engine, kept out of the
// route file so it can be unit-tested.

export type LaunchPlan =
  | { ok: true; command: string; args: string[]; cwd: string }
  | { ok: false; reason: string };

/**
 * macOS/Linux run the bash launcher, which builds the venv, installs, downloads and starts.
 * Windows has no bash, so it runs an existing venv's python directly; the one-time setup the bash
 * launcher would have done is spelled out instead of failing with a bare spawn error.
 */
export async function planEngineLaunch(projectRoot: string, platform: NodeJS.Platform = process.platform): Promise<LaunchPlan> {
  const serverDir = path.join(projectRoot, "local-server");
  if (platform !== "win32") {
    const launcher = path.join(projectRoot, "scripts", "voxcpm-local.sh");
    try {
      await fs.access(launcher);
    } catch {
      return { ok: false, reason: "The local VoxCPM2 launcher (scripts/voxcpm-local.sh) is missing. Reinstall the app." };
    }
    return { ok: true, command: "bash", args: [launcher], cwd: projectRoot };
  }

  const python = path.join(serverDir, ".voxcpm-venv", "Scripts", "python.exe");
  try {
    await fs.access(python);
  } catch {
    return {
      ok: false,
      reason: [
        "Windows needs a one-time setup before Start can run the engine. In PowerShell, from the app folder:",
        "  py -3.11 -m venv local-server\\.voxcpm-venv",
        "  local-server\\.voxcpm-venv\\Scripts\\python -m pip install -r local-server\\requirements.txt",
        "Then press Start again.",
      ].join("\n"),
    };
  }
  return { ok: true, command: python, args: ["server.py"], cwd: serverDir };
}

// Progress bars from the download and warmup are written with carriage returns, not newlines, so a
// whole bar history lands on one "line". Splitting on both recovers the latest state.
function logLines(content: string) {
  return content.split(/[\r\n]+/).map((line) => line.trimEnd()).filter((line) => line.trim());
}

const PROGRESS_LINE = /(Fetching|Downloading|downloading|\d+%\||loading|warmup|Warm up)/;

/** Most recent human-meaningful lines (errors, phase changes), progress bars removed. */
export function meaningfulLogTail(content: string, lines = 12) {
  return logLines(content)
    .filter((line) => !/^\s*(Fetching|\d+%\|)/.test(line) && !/\d+%\|/.test(line))
    .slice(-lines)
    .join("\n");
}

/** The latest progress indication ("Fetching 9 files: 44%|...", "loading VoxCPM2 ..."). */
export function latestProgressLine(content: string) {
  const line = logLines(content).reverse().find((item) => PROGRESS_LINE.test(item));
  return line ? line.replace(/\s{2,}/g, " ").slice(0, 160) : "";
}

export async function readEngineLog(logPath: string) {
  try {
    const [content, stat] = await Promise.all([fs.readFile(logPath, "utf8"), fs.stat(logPath)]);
    // Only the tail matters, and the launcher log can be megabytes of progress bars.
    const recent = content.slice(-64 * 1024);
    return { recent, ageMs: Date.now() - stat.mtimeMs };
  } catch {
    return { recent: "", ageMs: Number.POSITIVE_INFINITY };
  }
}

/**
 * True when the engine's most recent run ended by idle auto-stop (server.py frees the ~9 GB model
 * after VOXCPM_IDLE_MINUTES without generation). Lets the studio say "stopped to save memory"
 * instead of a bare "stopped" that looks like a crash.
 */
export function stoppedForIdle(content: string) {
  const lines = logLines(content);
  // server.py prints this itself on every start, on every platform (Windows skips the bash launcher).
  const lastStart = lines.map((line) => line.includes("[thalika-local] loading VoxCPM2")).lastIndexOf(true);
  const lastIdle = lines.map((line) => line.includes("[thalika-local] idle shutdown")).lastIndexOf(true);
  return lastIdle >= 0 && lastIdle > lastStart;
}
