/**
 * Formats a duration in seconds:
 * - <= 120 seconds -> seconds (e.g. "45.2s", "120s")
 * - > 120 seconds and <= 120 minutes -> minutes (e.g. "2.1m", "95.0m")
 * - > 120 minutes -> hours (e.g. "2.5h")
 */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0s';
  if (seconds > 120) {
    const minutes = seconds / 60;
    if (minutes > 120) {
      const hours = minutes / 60;
      return `${hours.toFixed(1)}h`;
    }
    return `${minutes.toFixed(1)}m`;
  }
  return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`;
}
