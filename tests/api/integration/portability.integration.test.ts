import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "@api/app";
import { loadConfig } from "@api/platform/config";
const suite = process.env.DATABASE_URL ? describe : describe.skip;
suite("portability", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    const uploadDir = await mkdtemp(join(tmpdir(), "flowboard-uploads-"));
    app = await buildApp({
      config: { ...loadConfig(), uploadDir, demoMode: false },
    });
  });
  afterAll(async () => app.close());
  it("exports, reimports, imports Trello and stores safe links", async () => {
    const register = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: `port-${crypto.randomUUID()}@flowboard.dev`,
        password: "portability-password",
        displayName: "Port User",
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
        name: "Portable",
        templateId: "content-calendar",
        includeSampleCards: true,
      },
    });
    const boardId = board.json().id as string;
    const loaded = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie },
    });
    const cardId = loaded.json().columns[0].cards[0].id as string;
    const bad = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${cardId}/links`,
      headers: { cookie },
      payload: { url: "javascript:alert(1)", title: "bad" },
    });
    expect(bad.statusCode).toBe(400);
    const link = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${cardId}/links`,
      headers: { cookie },
      payload: { url: "https://example.com/spec", title: "Spec" },
    });
    expect(link.statusCode).toBe(201);
    const exported = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/export.json`,
      headers: { cookie },
    });
    expect(exported.json().format).toBe("flowboard-board/v1");
    expect(JSON.stringify(exported.json())).toContain(
      "https://example.com/spec",
    );
    const upload = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${cardId}/attachments`,
      headers: {
        cookie,
        "content-type": "text/plain",
        "x-file-name": encodeURIComponent("notes.txt"),
      },
      payload: Buffer.from("hello zip export"),
    });
    expect(upload.statusCode).toBe(201);
    const zip = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/export.zip`,
      headers: { cookie },
    });
    expect(zip.statusCode).toBe(200);
    expect(zip.headers["content-type"]).toContain("application/zip");
    expect(zip.rawPayload.readUInt32LE(0)).toBe(0x04034b50);
    expect(zip.rawPayload.includes(Buffer.from("board.json"))).toBe(true);
    expect(zip.rawPayload.includes(Buffer.from("hello zip export"))).toBe(true);
    expect(zip.rawPayload.includes(Buffer.from("attachments/"))).toBe(true);
    const anonZip = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/export.zip`,
    });
    expect(anonZip.statusCode).toBe(401);
    const csv = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/export.csv`,
      headers: { cookie },
    });
    expect(csv.body).toContain('"title","column"');
    const imported = await app.inject({
      method: "POST",
      url: "/boards/import",
      headers: { cookie },
      payload: exported.json(),
    });
    expect(imported.statusCode).toBe(201);
    const trello = await app.inject({
      method: "POST",
      url: "/boards/import",
      headers: { cookie },
      payload: {
        name: "Trello board",
        lists: [
          { id: "l1", name: "To do" },
          { id: "l2", name: "Done" },
        ],
        labels: [{ name: "Bug", color: "red" }],
        cards: [
          {
            id: "c1",
            idList: "l1",
            name: "Fix it",
            desc: "Details",
            due: "2030-01-01T12:00:00.000Z",
            labels: [{ name: "Bug" }],
          },
        ],
        checklists: [
          {
            idCard: "c1",
            checkItems: [{ name: "Reproduce", state: "complete" }],
          },
        ],
      },
    });
    expect(trello.statusCode).toBe(201);
    const trelloBoard = await app.inject({
      method: "GET",
      url: `/boards/${trello.json().id}`,
      headers: { cookie },
    });
    expect(trelloBoard.json().columns[0].cards[0]).toMatchObject({
      title: "Fix it",
      checklistDone: 1,
      checklistTotal: 1,
    });
  });
});
