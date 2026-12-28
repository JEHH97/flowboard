import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "@api/app";
import { loadConfig } from "@api/platform/config";

const suite = process.env.DATABASE_URL ? describe : describe.skip;
suite("rich cards", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    const uploadDir = await mkdtemp(join(tmpdir(), "flowboard-uploads-"));
    app = await buildApp({
      config: {
        ...loadConfig(),
        uploadDir,
        demoMode: false,
        attachmentsEnabled: true,
      },
    });
  });
  afterAll(async () => app.close());

  it("custom fields, dependencies, checklist groups and attachments", async () => {
    const register = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: `rich-${crypto.randomUUID()}@flowboard.dev`,
        password: "flowboard-test-password",
        displayName: "Rich User",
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
        name: "Rich board",
        templateId: "simple-kanban",
        includeSampleCards: false,
      },
    });
    const boardId = board.json().id as string;
    const loaded = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie },
    });
    const columnId = loaded.json().columns[0].id as string;
    const makeCard = async (title: string) => {
      const res = await app.inject({
        method: "POST",
        url: `/boards/${boardId}/cards`,
        headers: { cookie },
        payload: { columnId, title },
      });
      expect(res.statusCode).toBe(201);
      return res.json().id as string;
    };
    const a = await makeCard("Blocker");
    const b = await makeCard("Blocked");

    const field = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/custom-fields`,
      headers: { cookie },
      payload: { name: "Effort", type: "number", options: [] },
    });
    expect(field.statusCode).toBe(201);
    const fieldId = field.json().id as string;
    const set = await app.inject({
      method: "PUT",
      url: `/boards/${boardId}/cards/${b}/custom-fields/${fieldId}`,
      headers: { cookie },
      payload: { value: 5 },
    });
    expect(set.statusCode).toBe(200);
    const bad = await app.inject({
      method: "PUT",
      url: `/boards/${boardId}/cards/${b}/custom-fields/${fieldId}`,
      headers: { cookie },
      payload: { value: "five" },
    });
    expect(bad.statusCode).toBe(400);

    const dep = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${b}/dependencies`,
      headers: { cookie },
      payload: { dependsOnCardId: a },
    });
    expect(dep.statusCode).toBe(201);
    const cycle = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${a}/dependencies`,
      headers: { cookie },
      payload: { dependsOnCardId: b },
    });
    expect(cycle.statusCode).toBe(400);

    const group = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${b}/checklist-groups`,
      headers: { cookie },
      payload: { title: "QA" },
    });
    expect(group.statusCode).toBe(201);
    const item = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${b}/checklist`,
      headers: { cookie },
      payload: { title: "Verify", checklistId: group.json().id },
    });
    expect(item.statusCode).toBe(201);
    expect(item.json().groups).toHaveLength(1);

    const upload = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${b}/attachments`,
      headers: {
        cookie,
        "content-type": "text/plain",
        "x-file-name": encodeURIComponent("notes.txt"),
      },
      payload: Buffer.from("hello flowboard"),
    });
    expect(upload.statusCode).toBe(201);
    expect(upload.json().storageKey).toBeUndefined();
    const download = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/cards/${b}/attachments/${upload.json().id}/download`,
      headers: { cookie },
    });
    expect(download.statusCode).toBe(200);
    expect(download.body).toContain("hello flowboard");
    const anon = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/cards/${b}/attachments/${upload.json().id}/download`,
    });
    expect(anon.statusCode).toBe(401);

    const snapshot = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie },
    });
    expect(snapshot.json().customFields).toHaveLength(1);
    const blocked = snapshot
      .json()
      .columns[0].cards.find((c: { id: string }) => c.id === b);
    expect(blocked.openBlockerCount).toBe(1);
    expect(blocked.attachmentCount).toBe(1);
    expect(blocked.customValues[fieldId]).toBe(5);

    const exported = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/export.json`,
      headers: { cookie },
    });
    expect(exported.json().customFields).toHaveLength(1);
    expect(JSON.stringify(exported.json())).toContain("Blocked");
    const imported = await app.inject({
      method: "POST",
      url: "/boards/import",
      headers: { cookie },
      payload: exported.json(),
    });
    expect(imported.statusCode).toBe(201);
  });
});
