import { round } from "../geometry/math.js";

export function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}

export function formatAnnotationTiming({ startedAt, endedAt, elapsedMs, running = false }) {
  const durationMs = Math.round(elapsedMs);
  return {
    startedAt,
    endedAt,
    durationMs,
    durationSeconds: round(durationMs / 1000),
    durationDisplay: formatDuration(durationMs),
    running,
  };
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "-";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const rounded = value >= 10 ? value.toFixed(0) : value.toFixed(1);
  return `${rounded} ${units[unitIndex]}`;
}

/** Format an epoch timestamp using the user's browser locale. */
export function formatImageTimestamp(epochMs) {
  if (!Number.isFinite(epochMs)) {
    return "-";
  }
  return new Date(epochMs).toLocaleString();
}
