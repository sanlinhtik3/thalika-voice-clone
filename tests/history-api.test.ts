import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { DELETE, GET } from "../src/app/api/history/route";
import { outputsDir } from "../src/lib/file-utils";
import { jobStorageBytes, saveJob } from "../src/lib/storage/job-store";

async function makeJob(id: string, audioBytes: number, sidecarBytes: number) {
  const audioFile = `voice_${id.replace(/^job_/, "")}.wav`;
  await fs.writeFile(path.join(outputsDir, audioFile), Buffer.alloc(audioBytes));
  const sidecar = path.join(outputsDir, `voice_${id.replace(/^job_/, "")}.segments`);
  await fs.mkdir(sidecar, { recursive: true });
  await fs.writeFile(path.join(sidecar, "raw-000.wav"), Buffer.alloc(sidecarBytes));
  await saveJob({
    id, scriptId: "script_test", title: "history api test", provider: "voxcpm2", format: "wav",
    speed: 1, emotion: "neutral", status: "completed", audioFile, createdAt: "2000-01-01T00:00:00+00:00", content: "",
  });
  return { audioFile, sidecar };
}

test("history pages past the first 20 and reports the total count and disk use", async () => {
  const first = await (await GET(new Request("http://localhost/api/history"))).json();
  assert.ok(first.jobs.length <= 20);
  assert.equal(typeof first.total, "number");
  assert.equal(typeof first.totalBytes, "number");
  const everything = await (await GET(new Request(`http://localhost/api/history?limit=${first.total || 1}`))).json();
  assert.equal(everything.jobs.length, everything.total, "asking for the total returns every job");
  const bogus = await (await GET(new Request("http://localhost/api/history?limit=abc"))).json();
  assert.equal(bogus.jobs.length, first.jobs.length, "an invalid limit falls back to the default page");
});

test("a job's size is exactly what deleting it gives back: master + sidecar", async () => {
  const id = "job_test_history_size";
  const { audioFile } = await makeJob(id, 3000, 5000);
  try {
    assert.equal(await jobStorageBytes({ id, audioFile }), 8000);
  } finally {
    await DELETE(new Request("http://localhost/api/history", { method: "DELETE", body: JSON.stringify({ jobIds: [id] }) }));
  }
});

test("bulk delete removes every selected job with all of its files", async () => {
  const ids = ["job_test_history_bulk_a", "job_test_history_bulk_b"];
  const made = await Promise.all(ids.map((id) => makeJob(id, 1000, 1000)));
  const response = await DELETE(new Request("http://localhost/api/history", { method: "DELETE", body: JSON.stringify({ jobIds: ids }) }));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.deleted, 2);
  for (const [index, id] of ids.entries()) {
    await assert.rejects(fs.access(path.join("data", "jobs", `${id}.md`)), "record gone");
    await assert.rejects(fs.access(path.join(outputsDir, made[index].audioFile)), "audio gone");
    await assert.rejects(fs.access(made[index].sidecar), "sidecar gone");
  }
});

test("bulk delete rejects a malformed request without touching anything", async () => {
  for (const body of [{}, { jobIds: [] }, { jobIds: ["../../etc/passwd"] }]) {
    const response = await DELETE(new Request("http://localhost/api/history", { method: "DELETE", body: JSON.stringify(body) }));
    assert.equal(response.status, 400, JSON.stringify(body));
  }
});
