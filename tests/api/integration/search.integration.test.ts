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

  it("suggestions and scopes only cover member boards", async () => {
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
      return {
        cookie: String(r.headers["set-cookie"]).split(";")[0] as string,
        id: r.json().id as string,
      };
    };
    const owner = await register("Suggestions Owner");
    const outsider = await register("Suggestions Outsider");
    const board = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie: owner.cookie },
      payload: {
        name: "Suggestions board",
        templateId: "simple-kanban",
        includeSampleCards: false,
      },
    });
    const loaded = await app.inject({
      method: "GET",
      url: `/boards/${board.json().id}`,
      headers: { cookie: owner.cookie },
    });
    const overdueTitle = `Overdue probe ${crypto.randomUUID()}`;
    await app.inject({
      method: "POST",
      url: `/boards/${board.json().id}/labels`,
      headers: { cookie: owner.cookie },
      payload: { name: "ProbeLabel", color: "#176c52" },
    });
    const createdCard = await app.inject({
      method: "POST",
      url: `/boards/${board.json().id}/cards`,
      headers: { cookie: owner.cookie },
      payload: {
        columnId: loaded.json().columns[0].id,
        title: overdueTitle,
        assigneeId: owner.id,
        dueDate: new Date(Date.now() - 86400000).toISOString(),
        labels: ["ProbeLabel"],
      },
    });
    expect(createdCard.statusCode).toBe(201);

    const suggestions = await app.inject({
      method: "GET",
      url: "/search/suggestions",
      headers: { cookie: owner.cookie },
    });
    expect(suggestions.statusCode).toBe(200);
    const body = suggestions.json();
    expect(body.recent.map((c: { title: string }) => c.title)).toContain(
      overdueTitle,
    );
    expect(body.assigned.map((c: { title: string }) => c.title)).toContain(
      overdueTitle,
    );
    expect(body.overdue.map((c: { title: string }) => c.title)).toContain(
      overdueTitle,
    );
    expect(body.counts.assigned).toBeGreaterThanOrEqual(1);
    expect(body.counts.overdue).toBeGreaterThanOrEqual(1);
    expect(body.labels).toContainEqual(
      expect.objectContaining({ name: "ProbeLabel", count: 1 }),
    );

    for (const url of [
      "/search?scope=assigned",
      "/search?scope=overdue",
      "/search?scope=recent",
      "/search?label=ProbeLabel",
    ]) {
      const found = await app.inject({
        method: "GET",
        url,
        headers: { cookie: owner.cookie },
      });
      expect(
        found.json().items.map((c: { title: string }) => c.title),
      ).toContain(overdueTitle);
      const hidden = await app.inject({
        method: "GET",
        url,
        headers: { cookie: outsider.cookie },
      });
      expect(
        hidden.json().items.map((c: { title: string }) => c.title),
      ).not.toContain(overdueTitle);
    }

    const outsiderSuggestions = await app.inject({
      method: "GET",
      url: "/search/suggestions",
      headers: { cookie: outsider.cookie },
    });
    expect(
      outsiderSuggestions.json().recent.map((c: { title: string }) => c.title),
    ).not.toContain(overdueTitle);
  });
});
