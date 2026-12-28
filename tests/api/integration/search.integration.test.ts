import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "@api/app";
const suite = process.env.DATABASE_URL ? describe : describe.skip;
suite("global search", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
  });
  afterAll(async () => app.close());
  it("only searches member boards", async () => {
    const register = async (name: string) => {
      const r = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: {
          email: `search-${crypto.randomUUID()}@flowboard.dev`,
          password: "search-password",
          displayName: name,
        },
      });
      return String(r.headers["set-cookie"]).split(";")[0] as string;
    };
    const owner = await register("Search Owner");
    const outsider = await register("Search Outsider");
    const board = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie: owner },
      payload: {
        name: "Search board",
        templateId: "simple-kanban",
        includeSampleCards: false,
      },
    });
    const loaded = await app.inject({
      method: "GET",
      url: `/boards/${board.json().id}`,
      headers: { cookie: owner },
    });
    await app.inject({
      method: "POST",
      url: `/boards/${board.json().id}/cards`,
      headers: { cookie: owner },
      payload: {
        columnId: loaded.json().columns[0].id,
        title: "Zebra deployment checklist",
      },
    });
    const found = await app.inject({
      method: "GET",
      url: "/search?q=zebra",
      headers: { cookie: owner },
    });
    expect(found.json().items).toHaveLength(1);
    const hidden = await app.inject({
      method: "GET",
      url: "/search?q=zebra",
      headers: { cookie: outsider },
    });
    expect(hidden.json().items).toHaveLength(0);
  });
});
