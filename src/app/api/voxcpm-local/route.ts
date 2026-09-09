import { NextResponse } from "next/server";
import { spawn } from "node:child_process";
import { openSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { dataDir, ensureDataDirs, logsDir } from "@/lib/file-utils";
import { rotateIfLarge } from "@/lib/storage/log-rotation";

export const runtime = "nodejs";

const LOCAL_URL = "http://localhost:7860";
const pidFile = path.join(dataDir, "voxcpm-local.pid");
const projectRoot = process.cwd();
const launcherPath = path.join(projectRoot, "scripts", "voxcpm-local.sh");
const logPath = path.join(logsDir, "voxcpm-local.log");

/** Last few meaningful lines of the launcher log, for surfacing a startup failure in the UI. */
async function readLogTail(lines = 12) {
  try {
    const content = await fs.readFile(logPath, "utf8");
    return content
      .split(/\r?\n/)
      .filter((line) => line.trim() && !/^\s*(Fetching|\d+%\|)/.test(line))
      .slice(-lines)
      .join("\n");
  } catch {
    return "";
  }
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
    const { stdout } = await promisify(execFile)("ps", ["-o", "command=", "-p", String(pid)]);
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
  const configured = await fs.access(launcherPath).then(() => true).catch(() => false);
  const running = pid ? isAlive(pid) : false;
  const isReachable = await reachable();
  return NextResponse.json({
    configured,
    running,
    reachable: isReachable,
    // Surfaced by the UI when a start attempt never becomes reachable, so a failing launcher
    // explains itself instead of pulsing "starting..." forever.
    logTail: running || isReachable ? "" : await readLogTail(8)
  });
}

export async function POST() {
  if (await reachable()) return NextResponse.json({ started: true, alreadyRunning: true });

  try {
    await fs.access(launcherPath);
  } catch {
    return NextResponse.json(
      { ok: false, error: "The tracked local VoxCPM2 launcher is missing. Reinstall the app." },
      { status: 500 }
    );
  }

  await ensureDataDirs();
  // The launcher streams model-download progress into this file on every start; rotate before
  // appending so it cannot grow without bound across restarts.
  await rotateIfLarge(logPath);
  const logFd = openSync(logPath, "a");
  // detached + own process group so Stop can kill the whole tree (sh -> python). Survives app
  // restarts; the pidfile is the only handle. Trusts the pidfile — a PID reused after a crash
  // could mistarget the kill; fine for a single local box, add a cmdline check if it bites.
  const child = spawn("bash", [launcherPath], {
    cwd: projectRoot,
    detached: true,
    stdio: ["ignore", logFd, logFd]
  });
  child.unref();
  if (!child.pid) {
    return NextResponse.json({ ok: false, error: "Could not spawn the local VoxCPM2 launcher." }, { status: 500 });
  }
  await fs.writeFile(pidFile, String(child.pid), "utf8");

  // The launcher can die within a second (missing interpreter, bad venv, unreadable requirements)
  // and this route used to report started:true regardless, leaving the UI stuck on "starting..."
  // with the real reason sitting unread in the log. Give it a moment, then check it is still alive.
  await new Promise((resolve) => setTimeout(resolve, 1200));
  if (!isAlive(child.pid)) {
    await fs.rm(pidFile, { force: true });
    const detail = await readLogTail();
    return NextResponse.json(
      {
        ok: false,
        error: "The local VoxCPM2 server exited immediately after starting.",
        detail: detail || "No output was written to data/logs/voxcpm-local.log."
      },
      { status: 500 }
    );
  }
  return NextResponse.json({ started: true, pid: child.pid });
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
