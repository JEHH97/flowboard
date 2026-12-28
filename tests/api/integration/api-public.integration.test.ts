import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "@api/app";
import { assertPublicWebhookUrl } from "@api/modules/webhooks/service";
const suite = process.env.DATABASE_URL ? describe : describe.skip;
suite("public api, webhooks, card buttons", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
  });
  afterAll(async () => app.close());
  it("rejects private webhook urls", async () => {
    await expect(
      assertPublicWebhookUrl("https://127.0.0.1/hook"),
    ).rejects.toThrow();
    await expect(
      assertPublicWebhookUrl("http://example.com/hook"),
    ).rejects.toThrow();
  });
  it("token scopes gate the public API", async () => {
    const register = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: `api-${crypto.randomUUID()}@flowboard.dev`,
        password: "api-password-123",
        displayName: "Api User",
      },
    });
    const cookie = String(register.headers["set-cookie"]).split(
      ";",
    )[0] as string;
    const board = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie },
      payload: {
        name: "API board",
        templateId: "simple-kanban",
        includeSampleCards: false,
      },
    });
    const boardId = board.json().id as string;
    const created = await app.inject({
      method: "POST",
      url: "/api-tokens",
      headers: { cookie },
      payload: { name: "read only", scopes: ["read"] },
    });
    const token = created.json().token as string;
    const list = await app.inject({
      method: "GET",
      url: "/api/v1/boards",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(list.statusCode).toBe(200);
    const loaded = await app.inject({
      method: "GET",
      url: `/api/v1/boards/${boardId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    const columnId = loaded.json().columns[0].id as string;
    const denied = await app.inject({
      method: "POST",
      url: `/api/v1/boards/${boardId}/cards`,
      headers: { authorization: `Bearer ${token}` },
      payload: { columnId, title: "Nope" },
    });
    expect(denied.statusCode).toBe(403);
    const openapi = await app.inject({
      method: "GET",
      url: "/api/v1/openapi.json",
    });
    expect(openapi.json().openapi).toBe("3.1.0");
    const button = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/card-buttons`,
      headers: { cookie },
      payload: {
        name: "Urgent",
        action: { type: "set_priority", priority: "urgent" },
      },
    });
    expect(button.statusCode).toBe(201);
  });
});
