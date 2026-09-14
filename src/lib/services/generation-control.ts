// Cancellation registry for in-flight generations.
//
// A generation is a fire-and-forget background loop inside THIS Next.js process, so the controller
// only has to be reachable from the same process the loop runs in — an in-memory map is enough.
// (If the process dies the loop dies with it, which the stale-job sweep in the job store handles.)
//
// The controller's signal is threaded all the way down into the provider's fetches, so cancelling
// aborts the in-flight HTTP request instead of waiting out a multi-minute inference.
//
// Held on globalThis, not module scope: a dev-server hot reload re-evaluates this module, and a fresh
// module-level Map would forget every running job - cancel would then treat a live job as stale,
// and the still-running loop would later overwrite the "cancelled" record with "completed".
const registry = globalThis as typeof globalThis & { __thalikaGenerations?: Map<string, AbortController> };
const inFlight = (registry.__thalikaGenerations ??= new Map<string, AbortController>());

export class GenerationCancelledError extends Error {
  constructor() {
    super("Generation was cancelled.");
    this.name = "GenerationCancelledError";
  }
}

export function registerGeneration(jobId: string) {
  const controller = new AbortController();
  inFlight.set(jobId, controller);
  return controller;
}

export function releaseGeneration(jobId: string) {
  inFlight.delete(jobId);
}

/** True when a live generation was found and aborted; false when nothing was running. */
export function cancelGeneration(jobId: string) {
  const controller = inFlight.get(jobId);
  if (!controller) return false;
  controller.abort(new GenerationCancelledError());
  inFlight.delete(jobId);
  return true;
}

export function isGenerationRunning(jobId: string) {
  return inFlight.has(jobId);
}

/** An abort raised by cancelGeneration, however deep in the fetch stack it surfaced. */
export function isCancellation(error: unknown) {
  if (error instanceof GenerationCancelledError) return true;
  return error instanceof Error && error.name === "AbortError";
}
