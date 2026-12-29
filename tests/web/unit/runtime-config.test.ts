import { describe, expect, it, vi } from "vitest";
import {
  getApiProxyUrl,
  getWebSocketBaseUrl,
  resolveWebSocketBaseUrl,
  proxyApiRequest,
} from "@web/shared/lib/runtime-config";

describe("runtime deployment configuration", () => {
  it("reads the WebSocket override from runtime environment values", () => {
    expect(
      getWebSocketBaseUrl({ WS_PUBLIC_URL: "https://live.example.test/" }),
    ).toBe("https://live.example.test");
    // No override: the browser derives it from the page host.
    expect(getWebSocketBaseUrl({})).toBeNull();
  });

  it("derives the realtime host from the page on LAN/Tailscale", () => {
    expect(resolveWebSocketBaseUrl(null, "http://192.168.1.50:3001/")).toBe(
      "http://192.168.1.50:4000",
    );
    expect(resolveWebSocketBaseUrl(null, "http://100.64.1.2:3001/")).toBe(
      "http://100.64.1.2:4000",
    );
    expect(resolveWebSocketBaseUrl(null, "http://localhost:3001/")).toBe(
      "http://localhost:4000",
    );
    expect(
      resolveWebSocketBaseUrl(null, "https://flowboard.example.com/"),
    ).toBe("https://flowboard.example.com");
    expect(
      resolveWebSocketBaseUrl(
        "https://api.example.com",
        "http://192.168.1.50:3001/",
      ),
    ).toBe("https://api.example.com");
  });

  it("proxies the same API path and query to the runtime API origin", () => {
    expect(
      getApiProxyUrl(
        "https://board.example.test/api/boards?active=true",
        "http://api:4000/",
      ),
    ).toBe("http://api:4000/boards?active=true");
  });

  it("forwards cookies and preserves separate first-party Set-Cookie headers", async () => {
    const fetcher = vi.fn<typeof fetch>(async (_input, init) => {
      expect(init?.headers).toBeInstanceOf(Headers);
      expect(new Headers(init?.headers).get("cookie")).toBe("session=value");
      const response = new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
      Object.defineProperty(response.headers, "getSetCookie", {
        value: () => [
          "access_token=access; Path=/",
          "refresh_token=refresh; Path=/",
        ],
      });
      return response;
    });
    const request = new Request("https://board.example.test/api/auth/login", {
      method: "POST",
      headers: { cookie: "session=value", "content-type": "application/json" },
      body: "{}",
    });
    const response = await proxyApiRequest(request, fetcher, {
      API_ORIGIN: "http://api:4000",
    });
    expect(fetcher).toHaveBeenCalledWith(
      "http://api:4000/auth/login",
      expect.objectContaining({ method: "POST" }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([
      "access_token=access; Path=/",
      "refresh_token=refresh; Path=/",
    ]);
  });

  it("never lets a double-slash path escape the API origin", () => {
    expect(
      getApiProxyUrl(
        "https://board.example.test/api//evil.example/steal",
        "http://api:4000",
      ),
    ).toBe("http://api:4000/evil.example/steal");
  });

  it("drops client-supplied forwarding headers", async () => {
    const fetcher = vi.fn<typeof fetch>(async (_input, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("x-forwarded-for")).toBeNull();
      expect(headers.get("x-forwarded-host")).toBeNull();
      expect(headers.get("forwarded")).toBeNull();
      return new Response("{}", { status: 200 });
    });
    const request = new Request("https://board.example.test/api/boards", {
      headers: {
        "x-forwarded-for": "1.2.3.4",
        "x-forwarded-host": "evil.example",
        forwarded: "for=1.2.3.4",
      },
    });
    const response = await proxyApiRequest(request, fetcher, {
      API_ORIGIN: "http://api:4000",
    });
    expect(response.status).toBe(200);
  });

  it("fails closed when the API origin is missing", async () => {
    const response = await proxyApiRequest(
      new Request("https://board.example.test/api/health"),
      fetch,
      {},
    );
    expect(response.status).toBe(503);
  });
});
