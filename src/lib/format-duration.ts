/** "40 sec", "12 min", "1 h 20 min" - rounded, because an estimate should not look precise. */
export function formatDurationEstimate(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "a moment";
  if (seconds < 60) return `${Math.max(5, Math.round(seconds / 5) * 5)} sec`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = Math.round((minutes % 60) / 5) * 5;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}
