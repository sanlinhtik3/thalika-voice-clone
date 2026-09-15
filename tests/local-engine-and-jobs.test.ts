import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { latestProgressLine, meaningfulLogTail, planEngineLaunch, stoppedForIdle } from "../src/lib/local-engine";
import { registerGeneration, releaseGeneration } from "../src/lib/services/generation-control";
import { reconcileJob } from "../src/lib/services/generation-service";
import { getJob, saveJob } from "../src/lib/storage/job-store";

test("macOS/Linux launch the bash launcher; Windows runs the venv python or explains the setup", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "thalika-launch-"));
  try {
    await fs.mkdir(path.join(root, "scripts"), { recursive: true });
    await fs.writeFile(path.join(root, "scripts", "voxcpm-local.sh"), "#!/bin/bash\n");
    const mac = await planEngineLaunch(root, "darwin");
    assert.ok(mac.ok && mac.command === "bash");

    // Windows without a venv: no spawn of a missing "bash" (which crashed the server) - a setup hint.
    const unready = await planEngineLaunch(root, "win32");
    assert.equal(unready.ok, false);
    assert.match(!unready.ok ? unready.reason : "", /py -3\.11 -m venv/);

    const python = path.join(root, "local-server", ".voxcpm-venv", "Scripts", "python.exe");
    await fs.mkdir(path.dirname(python), { recursive: true });
    await fs.writeFile(python, "");
    const ready = await planEngineLaunch(root, "win32");
    assert.ok(ready.ok);
    assert.equal(ready.ok && ready.command, python);
    assert.deepEqual(ready.ok && ready.args, ["server.py"]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("carriage-return progress bars yield the latest state; the error tail drops them", () => {
  const log = [
    "[thalika-local] using existing venv (3.11)",
    "[thalika-local] downloading weights from Hugging Face (resumable; ~8GB first time)...",
    "Fetching 9 files:   0%|          | 0/9\rFetching 9 files:  44%|####      | 4/9\rFetching 9 files:  67%|######    | 6/9",
    "Traceback (most recent call last):",
    "OSError: [Errno 28] No space left on device",
  ].join("\n");
  assert.match(latestProgressLine(log), /67%/);
  const tail = meaningfulLogTail(log);
  assert.ok(!tail.includes("%|"), "progress bars must not bury the error");
  assert.match(tail, /No space left on device/);
});

test("an orphaned 'generating' record settles to failed; a live one is left alone", async () => {
  const base = {
    scriptId: "script_test", title: "Reconcile probe", provider: "voxcpm2", format: "wav" as const,
    speed: 1, emotion: "neutral" as const, createdAt: "2026-09-14T00:00:00+06:30", content: "",
  };
  const orphanId = "job_test_reconcile_orphan";
  const liveId = "job_test_reconcile_live";
  try {
    await saveJob({ ...base, id: orphanId, status: "generating" });
    const settled = await reconcileJob((await getJob(orphanId))!);
    assert.equal(settled.status, "failed");
    assert.match(settled.error || "", /Interrupted/);
    assert.equal((await getJob(orphanId))?.status, "failed", "the settlement must persist");

    registerGeneration(liveId);
    await saveJob({ ...base, id: liveId, status: "generating" });
    assert.equal((await reconcileJob((await getJob(liveId))!)).status, "generating");
  } finally {
    releaseGeneration(liveId);
    for (const id of [orphanId, liveId]) await fs.rm(path.join("data", "jobs", `${id}.md`), { force: true });
  }
});

test("the studio can tell an idle auto-stop from a crash", () => {
  const started = "[thalika-local] loading VoxCPM2 from 'openbmb/VoxCPM2' (device=auto, denoiser=False) ...\n[thalika-local] idle auto-stop after 30 min without generation.";
  const idle = `${started}\n[thalika-local] generate seed=1 cfg=2.00 steps=10\n[thalika-local] idle shutdown: no generation for 30 min; stopping to free the model memory.`;
  assert.equal(stoppedForIdle(idle), true);
  assert.equal(stoppedForIdle(`${idle}\n${started}`), false, "a later restart supersedes the old idle stop");
  assert.equal(stoppedForIdle(`${started}\nTraceback (most recent call last):\nRuntimeError: MPS backend out of memory`), false, "a crash is not an idle stop");
});
