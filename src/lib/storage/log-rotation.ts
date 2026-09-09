import fs from "node:fs/promises";

// Both local logs are append-only and were never trimmed: generation.log grows with every chunk of
// every job, and voxcpm-local.log collects the launcher's model-download progress bars. On a
// long-running install they become the largest thing in data/ for no benefit.
const MAX_LOG_BYTES = 5 * 1024 * 1024;

/**
 * Rotates `filePath` to `filePath.1` once it passes the size cap, keeping exactly one previous
 * generation. Cheap enough to call before every append: it stats, and almost always returns.
 */
export async function rotateIfLarge(filePath: string, maxBytes = MAX_LOG_BYTES) {
  try {
    const { size } = await fs.stat(filePath);
    if (size < maxBytes) return false;
    await fs.rm(`${filePath}.1`, { force: true });
    await fs.rename(filePath, `${filePath}.1`);
    return true;
  } catch {
    // Missing file, or a concurrent rotation won the race — either way there is nothing to do.
    return false;
  }
}
