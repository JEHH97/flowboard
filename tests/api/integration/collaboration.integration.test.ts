import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "@api/app";

const suite = process.env.DATABASE_URL ? describe : describe.skip;

suite("collaboration: notifications, my tasks, WIP, ownership", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
  });
  afterAll(async () => app.close());

  function cookie(headers: Record<string, unknown>) {
    const raw = headers["set-cookie"];
    return (Array.isArray(raw) ? raw : raw ? [raw] : [])
      .map((value) => String(value).split(";")[0])
      .join("; ");
  }
  async function register(name: string) {
    const email = `collab-${crypto.randomUUID()}@flowboard.dev`;
    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email, password: "collaboration-password", displayName: name },
    });
    expect(response.statusCode).toBe(201);
    return {
      ...(response.json() as { id: string; email: string }),
      cookie: cookie(response.headers),
    };
  }

  it("notifies assignment/mention/comment, groups, lists my tasks and transfers ownership", async () => {
    const owner = await register("Collab Owner");
    const editor = await register("Collab Editor");
    const board = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie: owner.cookie },
      payload: { name: "Collaboration board" },
    });
    const boardId = board.json().id as string;
    const invite = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/invites`,
      headers: { cookie: owner.cookie },
      payload: { email: editor.email, role: "editor" },
    });
    const token = invite.json().inviteUrl.split("/invite/")[1] as string;
    await app.inject({
      method: "POST",
      url: `/invites/${token}/accept`,
      headers: { cookie: editor.cookie },
      payload: {},
    });
    const column = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/columns`,
      headers: { cookie: owner.cookie },
      payload: { name: "Doing", wipLimit: 1 },
    });
    expect(column.json()).toMatchObject({ wipLimit: 1 });
    const columnId = column.json().id as string;
    const card = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie: owner.cookie },
      payload: {
        columnId,
        title: "Notify me",
        assigneeId: editor.id,
        priority: "high",
        startDate: new Date(Date.now() - 86_400_000).toISOString(),
        dueDate: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    expect(card.statusCode).toBe(201);
    expect(card.json()).toMatchObject({ priority: "high" });
    const cardId = card.json().id as string;
    await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${cardId}/comments`,
      headers: { cookie: owner.cookie },
      payload: { body: "Hi @Collab Editor", mentionedUserIds: [editor.id] },
    });
    await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${cardId}/comments`,
      headers: { cookie: owner.cookie },
      payload: { body: "Again @Collab Editor", mentionedUserIds: [editor.id] },
    });

    const notifications = await app.inject({
      method: "GET",
      url: "/notifications",
      headers: { cookie: editor.cookie },
    });
    expect(notifications.statusCode).toBe(200);
    const types = notifications
      .json()
      .items.map((item: { type: string }) => item.type);
    expect(types).toContain("assigned");
    expect(types).toContain("mention");
    expect(types).toContain("due_soon");
    const mention = notifications
      .json()
      .items.find((item: { type: string }) => item.type === "mention");
    expect(mention.count).toBe(2);

    const tasks = await app.inject({
      method: "GET",
      url: "/my-tasks",
      headers: { cookie: editor.cookie },
    });
    expect(tasks.json().items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: cardId,
          reason: "assigned",
          priority: "high",
        }),
      ]),
    );

    const prefs = await app.inject({
      method: "PATCH",
      url: "/preferences",
      headers: { cookie: editor.cookie },
      payload: { locale: "es", onboardingSteps: { card: true } },
    });
    expect(prefs.json()).toMatchObject({ locale: "es", steps: { card: true } });

    const offer = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/ownership-transfer`,
      headers: { cookie: owner.cookie },
      payload: { toUserId: editor.id },
    });
    expect(offer.statusCode).toBe(201);
    const accepted = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/ownership-transfer/${offer.json().id}/accept`,
      headers: { cookie: editor.cookie },
      payload: {},
    });
    expect(accepted.json()).toMatchObject({ role: "owner" });
    const members = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/members`,
      headers: { cookie: editor.cookie },
    });
    expect(
      members
        .json()
        .members.filter((member: { role: string }) => member.role === "owner"),
    ).toHaveLength(1);
    expect(
      members
        .json()
        .members.find((member: { id: string }) => member.id === owner.id).role,
    ).toBe("editor");
  });
});
