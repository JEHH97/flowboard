const counters = new Map<string, number>();
const durations: number[] = [];
export function recordRequest(status: number, durationMs: number) {
  const key = `flowboard_http_requests_total{status="${status}"}`;
  counters.set(key, (counters.get(key) ?? 0) + 1);
  durations.push(durationMs);
  if (durations.length > 1000) durations.shift();
}
export function renderMetrics(extra: Record<string, number> = {}) {
  const sorted = [...durations].sort((a, b) => a - b);
  const p95 = sorted.length
    ? (sorted[Math.floor(sorted.length * 0.95)] ?? 0)
    : 0;
  const lines = [
    "# HELP flowboard_http_requests_total HTTP requests by status",
    "# TYPE flowboard_http_requests_total counter",
    ...[...counters.entries()].map(([k, v]) => `${k} ${v}`),
    "# HELP flowboard_http_request_duration_p95_ms Rolling p95 request duration",
    "# TYPE flowboard_http_request_duration_p95_ms gauge",
    `flowboard_http_request_duration_p95_ms ${p95.toFixed(2)}`,
  ];
  for (const [name, value] of Object.entries(extra))
    lines.push(`flowboard_${name} ${value}`);
  return `${lines.join("\n")}\n`;
}
