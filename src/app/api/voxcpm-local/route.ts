import { NextResponse } from "next/server";
import { spawn } from "node:child_process";
import { openSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { dataDir, ensureDataDirs, logsDir } from "@/lib/file-utils";
import { rotateIfLarge } from "@/lib/storage/log-rotation";
import { latestProgressLine, meaningfulLogTail, planEngineLaunch, readEngineLog, stoppedForIdle } from "@/lib/local-engine";

export const runtime = "nodejs";

const LOCAL_URL = "http://localhost:7860";
const pidFile = path.join(dataDir, "voxcpm-local.pid");
const projectRoot = process.cwd();
const logPath = path.join(logsDir, "voxcpm-local.log");

/** Last few meaningful lines of the launcher log, for surfacing a startup failure in the UI. */
async function readLogTail(lines = 12) {
  return meaningfulLogTail((await readEngineLog(logPath)).recent, lines);
}

async function readPid() {
  try {
    const pid = Number(await fs.readFile(pidFile, "utf8"));
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Confirms the recorded PID is still OUR launcher before we signal it (pidfiles outlive PIDs). */
async function ownsLauncher(pid: number) {
  try {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    // Windows has no ps; ask CIM for the command line instead.
    const { stdout } = process.platform === "win32"
      ? await promisify(execFile)("powershell", [
          "-NoProfile",
          "-Command",
          `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`
        ])
      : await promisify(execFile)("ps", ["-o", "command=", "-p", String(pid)]);
    return stdout.includes("voxcpm-local.sh") || stdout.includes("server.py");
  } catch {
    return false;
  }
}

async function reachable() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1500);
  try {
    const response = await fetch(`${LOCAL_URL}/gradio_api/info`, { signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

export async function GET() {
  const pid = await readPid();
  const plan = await planEngineLaunch(projectRoot);
  const running = pid ? isAlive(pid) : false;
  const isReachable = await reachable();
  const log = await readEngineLog(logPath);
  return NextResponse.json({
    configured: plan.ok,
    setupHint: plan.ok ? "" : plan.reason,
    running,
    reachable: isReachable,
    // While starting, the UI shows the latest progress line (a first run downloads ~5GB of weights)
    // and only gives up when the log has gone quiet - a stall - not after a fixed timer.
    progress: running && !isReachable ? latestProgressLine(log.recent) : "",
    logAgeMs: Number.isFinite(log.ageMs) ? Math.round(log.ageMs) : null,
    // The engine stops itself after a quiet period to free the model's memory; say so.
    stoppedForIdle: !running && !isReachable && stoppedForIdle(log.recent),
    // Surfaced by the UI when a start attempt never becomes reachable, so a failing launcher
    // explains itself instead of pulsing "starting..." forever.
    logTail: running || isReachable ? "" : meaningfulLogTail(log.recent, 8)
  });
}

// Serializes Start. The model takes 20-60s to load, and during that window the engine is not yet
// reachable - so a second Start (double-click, another tab) used to spawn a second launcher and
// overwrite the pidfile, leaving the first engine holding the port as an orphan Stop could never
// reach. On globalThis so a dev hot reload cannot drop it.
type StartResult = { body: Record<string, unknown>; status: number };
const startLock = globalThis as typeof globalThis & { __thalikaEngineStart?: Promise<StartResult> };

export async function POST() {
  // Concurrent callers share one start attempt, but each gets its own Response - a body can only
  // be read once, so handing the same Response to two requests would break the second.
  startLock.__thalikaEngineStart ??= startEngine().finally(() => {
    startLock.__thalikaEngineStart = undefined;
  });
  const { body, status } = await startLock.__thalikaEngineStart;
  return NextResponse.json(body, { status });
}

async function startEngine(): Promise<StartResult> {
  if (await reachable()) return { body: { started: true, alreadyRunning: true }, status: 200 };
  // Still loading from an earlier Start: report that launch instead of racing it with another.
  const existing = await readPid();
  if (existing && isAlive(existing) && (await ownsLauncher(existing))) {
    return { body: { started: true, alreadyStarting: true, pid: existing }, status: 200 };
  }

  const plan = await planEngineLaunch(projectRoot);
  if (!plan.ok) {
    return { body: { ok: false, error: "The local VoxCPM2 engine cannot start yet.", detail: plan.reason }, status: 500 };
  }

  await ensureDataDirs();
  // The launcher streams model-download progress into this file on every start; rotate before
  // appending so it cannot grow without bound across restarts.
  await rotateIfLarge(logPath);
  const logFd = openSync(logPath, "a");
  // detached + own process group so Stop can kill the whole tree (sh -> python). Survives app
  // restarts; the pidfile is the only handle. Trusts the pidfile — a PID reused after a crash
  // could mistarget the kill; fine for a single local box, add a cmdline check if it bites.
  const child = spawn(plan.command, plan.args, {
    cwd: plan.cwd,
    detached: true,
    stdio: ["ignore", logFd, logFd]
  });
  // A spawn failure (missing interpreter) is delivered as an "error" event; with no listener Node
  // re-throws it and takes the whole app server down. The alive-check below reports it instead.
  let spawnError = "";
  child.on("error", (error) => {
    spawnError = error.message;
  });
  child.unref();
  if (!child.pid) {
    await new Promise((resolve) => setImmediate(resolve));
    return { body: { ok: false, error: "Could not spawn the local VoxCPM2 launcher.", detail: spawnError || `${plan.command} was not found.` }, status: 500 };
  }
  await fs.writeFile(pidFile, String(child.pid), "utf8");

  // The launcher can die within a second (missing interpreter, bad venv, unreadable requirements)
  // and this route used to report started:true regardless, leaving the UI stuck on "starting..."
  // with the real reason sitting unread in the log. Give it a moment, then check it is still alive.
  await new Promise((resolve) => setTimeout(resolve, 1200));
  if (!isAlive(child.pid)) {
    await fs.rm(pidFile, { force: true });
    const detail = await readLogTail();
    return {
      body: {
        ok: false,
        error: "The local VoxCPM2 server exited immediately after starting.",
        detail: detail || "No output was written to data/logs/voxcpm-local.log."
      },
      status: 500
    };
  }
  return { body: { started: true, pid: child.pid }, status: 200 };
}

export async function DELETE() {
  const pid = await readPid();
  if (!pid && (await reachable())) {
    // Someone started the engine outside the app (a terminal, or a previous install). We have no
    // handle on it, so say that plainly instead of reporting a stop that never happened.
    return NextResponse.json(
      { stopped: false, error: "This VoxCPM2 server was not started by Thalika. Stop it where you started it." },
      { status: 409 }
    );
  }
  if (pid && isAlive(pid)) {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(pid), "/t", "/f"]);
    } else if (!(await ownsLauncher(pid))) {
      // The pidfile survives crashes and PIDs get recycled. Never signal a process that is not
      // ours - killing an unrelated app because of a stale pidfile is worse than not stopping.
      await fs.rm(pidFile, { force: true });
      return NextResponse.json(
        { stopped: false, error: "The recorded process is no longer the VoxCPM2 server. Cleared the stale record." },
        { status: 409 }
      );
    } else {
      try {
        process.kill(-pid, "SIGTERM"); // kill the process group
      } catch {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          /* already gone */
        }
      }
    }
  }
  await fs.rm(pidFile, { force: true });
  return NextResponse.json({ stopped: true });
}
