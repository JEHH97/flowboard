import { getWebSocketBaseUrl } from "../../../shared/lib/runtime-config";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET() {
  return Response.json(
    {
      // Null means: derive from window.location in the browser, so
      // LAN/Tailscale hosts reach the API on their own host.
      webSocketUrl: getWebSocketBaseUrl(process.env),
    },
    { headers: { "cache-control": "no-store" } },
  );
}
