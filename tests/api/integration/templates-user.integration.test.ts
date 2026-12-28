import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { BOARD_TEMPLATES } from "@shared/domain/templates";
import { buildApp } from "@api/app";

const suite = process.env.DATABASE_URL ? describe : describe.skip;
suite("user templates", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
  });
  afterAll(async () => app.close());
  it("has thirteen predefined templates and saves a board without people or comments", async () => {
    expect(BOARD_TEMPLATES).toHaveLength(13);
    const register = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: `tpl-${crypto.randomUUID()}@flowboard.dev`,
        password: "template-password",
        displayName: "Template User",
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
        name: "Source",
        templateId: "content-calendar",
        includeSampleCards: true,
      },
    });
    expect(board.statusCode).toBe(201);
    const boardId = board.json().id as string;
    const saved = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/save-as-template`,
      headers: { cookie },
      payload: {
        name: "My content flow",
        scope: "private",
        includeCards: true,
        includeAutomations: true,
        includeChecklists: true,
      },
    });
    expect(saved.statusCode).toBe(201);
    const payload = JSON.stringify(saved.json().payload);
    expect(payload).not.toContain("assignee");
    expect(payload).not.toContain("comment");
    expect(saved.json().payload.board.columns).toHaveLength(5);
    const created = await app.inject({
      method: "POST",
      url: `/templates/${saved.json().id}/create-board`,
      headers: { cookie },
      payload: { name: "Copied flow", includeCards: true },
    });
    expect(created.statusCode).toBe(201);
    const loaded = await app.inject({
      method: "GET",
      url: `/boards/${created.json().id}`,
      headers: { cookie },
    });
    expect(loaded.json().columns).toHaveLength(5);
    expect(
      loaded.json().columns.flatMap((c: { cards: unknown[] }) => c.cards),
    ).toHaveLength(4);
  });
});
