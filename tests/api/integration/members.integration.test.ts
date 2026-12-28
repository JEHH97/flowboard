import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { desc, eq } from "drizzle-orm";
import { buildApp } from "@api/app";
import { db } from "@api/platform/db/index";
import { boardActivity, invitations, jobs } from "@api/platform/db/schema";

const suite = process.env.DATABASE_URL ? describe : describe.skip;

interface PanelBody {
  members: Array<{
    id: string;
    email: string;
    displayName: string;
    role: string;
    online: boolean;
  }>;
  invitations: Array<{
    id: string;
    email: string;
    role: string;
    expiresAt: string;
  }>;
}

suite("member management", () => {
  let app: FastifyInstance;
  let owner: User;
  let editor: User;
  let viewer: User;
  let outsider: User;

  beforeAll(async () => {
    app = await buildApp();
    owner = await register("Members Owner");
    editor = await register("Members Editor");
    viewer = await register("Members Viewer");
    outsider = await register("Members Outsider");
  });
  afterAll(async () => {
    await app.close();
  });

  function cookieHeader(headers: Record<string, unknown>): string {
    const raw = headers["set-cookie"];
    return (Array.isArray(raw) ? raw : raw ? [raw] : [])
      .map((value) => String(value).split(";")[0])
      .join("; ");
  }

  async function register(displayName: string) {
    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: `members-${crypto.randomUUID()}@flowboard.dev`,
        password: "safe-test-password",
        displayName,
      },
    });
    expect(response.statusCode).toBe(201);
    const body = response.json() as { id: string; email: string };
    return { ...body, cookie: cookieHeader(response.headers) };
  }
  type User = Awaited<ReturnType<typeof register>>;

  async function inviteToken(
    boardId: string,
    email: string,
    role: "editor" | "viewer",
  ): Promise<string> {
    const response = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/invites`,
      headers: { cookie: owner.cookie },
      payload: { email, role },
    });
    expect(response.statusCode).toBe(201);
    return (response.json() as { inviteUrl: string }).inviteUrl.split(
      "/invite/",
    )[1] as string;
  }

  async function join(boardId: string, guest: User, role: "editor" | "viewer") {
    const token = await inviteToken(boardId, guest.email, role);
    const accepted = await app.inject({
      method: "POST",
      url: `/invites/${token}/accept`,
      headers: { cookie: guest.cookie },
      payload: {},
    });
    expect(accepted.statusCode).toBe(200);
  }

  /** Board with owner/editor/viewer and one column. */
  async function setupBoard() {
    const boardResponse = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie: owner.cookie },
      payload: { name: "Members board" },
    });
    const boardId = (boardResponse.json() as { id: string }).id;
    await join(boardId, editor, "editor");
    await join(boardId, viewer, "viewer");
    const column = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/columns`,
      headers: { cookie: owner.cookie },
      payload: { name: "Doing" },
    });
    return { boardId, columnId: (column.json() as { id: string }).id };
  }

  async function panel(boardId: string, user: User) {
    const response = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/members`,
      headers: { cookie: user.cookie },
    });
    return response;
  }

  async function activity(boardId: string) {
    return db
      .select()
      .from(boardActivity)
      .where(eq(boardActivity.boardId, boardId));
  }

  it("lists members for every role, invitations for the owner only, outsiders get 403", async () => {
    const { boardId } = await setupBoard();
    await inviteToken(boardId, "pending@example.com", "viewer");

    const ownerPanel = await panel(boardId, owner);
    expect(ownerPanel.statusCode).toBe(200);
    const ownerBody = ownerPanel.json() as PanelBody;
    expect(ownerBody.members.map((member) => member.role)).toEqual([
      "owner",
      "editor",
      "viewer",
    ]);
    expect(ownerBody.members[0]?.online).toBe(false);
    expect(ownerBody.invitations).toHaveLength(1);
    expect(ownerBody.invitations[0]).toMatchObject({
      email: "pending@example.com",
      role: "viewer",
    });
    expect(
      new Date(ownerBody.invitations[0]?.expiresAt ?? 0).getTime(),
    ).toBeGreaterThan(Date.now());

    for (const member of [editor, viewer]) {
      const body = (await panel(boardId, member)).json() as PanelBody;
      expect(body.members).toHaveLength(3);
      // Invitee emails never leak below owner.
      expect(body.invitations).toEqual([]);
    }

    expect((await panel(boardId, outsider)).statusCode).toBe(403);
    const outsiderWrites = [
      {
        method: "PATCH" as const,
        url: `/boards/${boardId}/members/${editor.id}`,
        payload: { role: "viewer" },
      },
      {
        method: "DELETE" as const,
        url: `/boards/${boardId}/members/${editor.id}`,
      },
      {
        method: "POST" as const,
        url: `/boards/${boardId}/members/leave`,
        payload: {},
      },
      {
        method: "DELETE" as const,
        url: `/boards/${boardId}/invites/${ownerBody.invitations[0]?.id}`,
      },
    ];
    for (const attempt of outsiderWrites) {
      const response = await app.inject({
        ...attempt,
        headers: { cookie: outsider.cookie },
      });
      expect(response.statusCode).toBe(403);
    }
  });

  it("never stores the invite token in clear in the mail job", async () => {
    const { boardId } = await setupBoard();
    const email = `pending-${crypto.randomUUID()}@example.com`;
    const token = await inviteToken(boardId, email, "viewer");
    const rows = await db
      .select({ payload: jobs.payload })
      .from(jobs)
      .where(eq(jobs.type, "mail.send"))
      .orderBy(desc(jobs.createdAt))
      .limit(50);
    expect(rows.length).toBeGreaterThan(0);
    // Pending payloads hold the text encrypted; terminal ones are
    // redacted. Either way the live token is never at rest in clear.
    for (const row of rows)
      expect(JSON.stringify(row.payload)).not.toContain(token);
  });

  it("revokes a pending invitation: link dies, activity has no email", async () => {
    const { boardId } = await setupBoard();
    const guest = await register("Revoked Guest");
    const token = await inviteToken(boardId, guest.email, "editor");
    const invitationId = ((await panel(boardId, owner)).json() as PanelBody)
      .invitations[0]?.id as string;

    // Editors cannot revoke.
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/boards/${boardId}/invites/${invitationId}`,
          headers: { cookie: editor.cookie },
        })
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/boards/${boardId}/invites/${invitationId}`,
          headers: { cookie: owner.cookie },
        })
      ).statusCode,
    ).toBe(204);
    expect(
      ((await panel(boardId, owner)).json() as PanelBody).invitations,
    ).toEqual([]);

    // The revoked link is dead even for the right account.
    const accepted = await app.inject({
      method: "POST",
      url: `/invites/${token}/accept`,
      headers: { cookie: guest.cookie },
      payload: {},
    });
    expect(accepted.statusCode).toBe(404);

    // Revoking twice is a clean 404.
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/boards/${boardId}/invites/${invitationId}`,
          headers: { cookie: owner.cookie },
        })
      ).statusCode,
    ).toBe(404);

    const entries = await activity(boardId);
    const revoked = entries.find(
      (entry) => entry.action === "invitation.revoked",
    );
    expect(revoked?.metadata).toEqual({ role: "editor" });
    expect(JSON.stringify(revoked?.metadata)).not.toContain(guest.email);
  });

  it("re-inviting an email replaces the old link; pending cap is enforced", async () => {
    const { boardId } = await setupBoard();
    const guest = await register("Reinvited Guest");
    const firstToken = await inviteToken(boardId, guest.email, "viewer");
    const secondToken = await inviteToken(boardId, guest.email, "editor");
    const body = (await panel(boardId, owner)).json() as PanelBody;
    expect(body.invitations).toHaveLength(1);
    expect(body.invitations[0]?.role).toBe("editor");

    expect(
      (
        await app.inject({
          method: "POST",
          url: `/invites/${firstToken}/accept`,
          headers: { cookie: guest.cookie },
          payload: {},
        })
      ).statusCode,
    ).toBe(404);
    const accepted = await app.inject({
      method: "POST",
      url: `/invites/${secondToken}/accept`,
      headers: { cookie: guest.cookie },
      payload: {},
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({ role: "editor" });

    // Fill the board to the pending cap directly, then invite fails.
    const { MEMBER_MAX_PENDING_INVITATIONS } =
      await import("@flowboard/shared");
    await db.insert(invitations).values(
      Array.from({ length: MEMBER_MAX_PENDING_INVITATIONS }, (_, index) => ({
        boardId,
        email: `cap-${index}@example.com`,
        role: "viewer",
        tokenHash: `cap-hash-${boardId}-${index}`,
        expiresAt: new Date(Date.now() + 86_400_000),
      })),
    );
    const overflow = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/invites`,
      headers: { cookie: owner.cookie },
      payload: { email: "one-too-many@example.com", role: "viewer" },
    });
    expect(overflow.statusCode).toBe(409);
  });

  it("role changes apply on the very next request, both ways", async () => {
    const { boardId, columnId } = await setupBoard();
    const createCard = (user: User, title: string) =>
      app.inject({
        method: "POST",
        url: `/boards/${boardId}/cards`,
        headers: { cookie: user.cookie },
        payload: { title, columnId, labels: [] },
      });
    expect((await createCard(editor, "Editor card")).statusCode).toBe(201);

    // Only the owner changes roles; "owner" is not assignable.
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/boards/${boardId}/members/${viewer.id}`,
          headers: { cookie: editor.cookie },
          payload: { role: "editor" },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/boards/${boardId}/members/${editor.id}`,
          headers: { cookie: owner.cookie },
          payload: { role: "owner" },
        })
      ).statusCode,
    ).toBe(400);
    // The owner cannot be demoted.
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/boards/${boardId}/members/${owner.id}`,
          headers: { cookie: owner.cookie },
          payload: { role: "viewer" },
        })
      ).statusCode,
    ).toBe(409);
    // Unknown member is a 404 for the owner.
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/boards/${boardId}/members/${outsider.id}`,
          headers: { cookie: owner.cookie },
          payload: { role: "viewer" },
        })
      ).statusCode,
    ).toBe(404);

    const downgrade = await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/members/${editor.id}`,
      headers: { cookie: owner.cookie },
      payload: { role: "viewer" },
    });
    expect(downgrade.statusCode).toBe(200);
    expect(downgrade.json()).toMatchObject({ id: editor.id, role: "viewer" });

    // Immediate effect: editing is gone, reading/commenting stays.
    expect((await createCard(editor, "Nope")).statusCode).toBe(403);
    const board = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie: editor.cookie },
    });
    expect(board.statusCode).toBe(200);
    expect(board.json()).toMatchObject({ role: "viewer" });
    const cardId = (
      board.json() as {
        columns: Array<{ cards: Array<{ id: string }> }>;
      }
    ).columns[0]?.cards[0]?.id as string;
    const comment = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${cardId}/comments`,
      headers: { cookie: editor.cookie },
      payload: { body: "Still here, as a viewer.", mentionedUserIds: [] },
    });
    expect(comment.statusCode).toBe(201);

    // No-op change: no extra activity entry.
    const before = (await activity(boardId)).filter(
      (entry) => entry.action === "member.role_changed",
    ).length;
    expect(before).toBe(1);
    await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/members/${editor.id}`,
      headers: { cookie: owner.cookie },
      payload: { role: "viewer" },
    });
    expect(
      (await activity(boardId)).filter(
        (entry) => entry.action === "member.role_changed",
      ).length,
    ).toBe(1);

    // Upgrade restores editing immediately.
    await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/members/${editor.id}`,
      headers: { cookie: owner.cookie },
      payload: { role: "editor" },
    });
    expect((await createCard(editor, "Back to editing")).statusCode).toBe(201);
    const entries = (await activity(boardId)).filter(
      (entry) => entry.action === "member.role_changed",
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]?.metadata).toMatchObject({
      memberName: "Members Editor",
    });
  });

  it("removal unassigns cards, disables assign rules, keeps history, blocks access", async () => {
    const { boardId, columnId } = await setupBoard();
    const cardResponse = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie: owner.cookie },
      payload: {
        title: "Assigned to editor",
        columnId,
        labels: [],
        assigneeId: editor.id,
      },
    });
    const card = cardResponse.json() as { id: string; version: number };
    // Editor leaves a comment that must survive removal.
    await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${card.id}/comments`,
      headers: { cookie: editor.cookie },
      payload: { body: "History stays.", mentionedUserIds: [] },
    });
    // Automation that assigns to the editor.
    const rule = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/automations`,
      headers: { cookie: owner.cookie },
      payload: {
        trigger: { type: "card.entered_column", columnId },
        conditions: { columnId: null, labelId: null },
        action: { type: "assign", userId: editor.id },
        enabled: true,
      },
    });
    expect(rule.statusCode).toBe(201);

    // Editors cannot remove anyone; the owner cannot remove themselves.
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/boards/${boardId}/members/${viewer.id}`,
          headers: { cookie: editor.cookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/boards/${boardId}/members/${owner.id}`,
          headers: { cookie: owner.cookie },
        })
      ).statusCode,
    ).toBe(409);

    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/boards/${boardId}/members/${editor.id}`,
          headers: { cookie: owner.cookie },
        })
      ).statusCode,
    ).toBe(204);

    // Access is gone on the next request, everywhere.
    for (const url of [
      `/boards/${boardId}`,
      `/boards/${boardId}/members`,
      `/boards/${boardId}/activity`,
    ]) {
      expect(
        (
          await app.inject({
            method: "GET",
            url,
            headers: { cookie: editor.cookie },
          })
        ).statusCode,
      ).toBe(403);
    }
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/boards/${boardId}/live-ticket`,
          headers: { cookie: editor.cookie },
          payload: {},
        })
      ).statusCode,
    ).toBe(403);

    const body = (await panel(boardId, owner)).json() as PanelBody;
    expect(body.members.map((member) => member.id)).not.toContain(editor.id);

    const board = (
      await app.inject({
        method: "GET",
        url: `/boards/${boardId}`,
        headers: { cookie: owner.cookie },
      })
    ).json() as {
      columns: Array<{
        cards: Array<{
          id: string;
          assigneeId: string | null;
          version: number;
        }>;
      }>;
    };
    const after = board.columns[0]?.cards.find((entry) => entry.id === card.id);
    expect(after?.assigneeId).toBeNull();
    expect(after?.version).toBe(card.version + 1);

    const rules = (
      await app.inject({
        method: "GET",
        url: `/boards/${boardId}/automations`,
        headers: { cookie: owner.cookie },
      })
    ).json() as Array<{ enabled: boolean; disabledReason: string | null }>;
    expect(rules[0]?.enabled).toBe(false);
    expect(rules[0]?.disabledReason).toContain("no longer on the board");

    // Comment history survives with its author name.
    const comments = (
      await app.inject({
        method: "GET",
        url: `/boards/${boardId}/cards/${card.id}/comments`,
        headers: { cookie: owner.cookie },
      })
    ).json() as { items: Array<{ body: string; authorName: string }> };
    expect(comments.items[0]).toMatchObject({
      body: "History stays.",
      authorName: "Members Editor",
    });

    const entries = await activity(boardId);
    expect(
      entries.some(
        (entry) =>
          entry.action === "member.removed" &&
          entry.entityId === editor.id &&
          entry.metadata.unassignedCards === 1,
      ),
    ).toBe(true);
    expect(
      entries.some((entry) => entry.action === "automation.disabled"),
    ).toBe(true);

    // A removed member can be invited back.
    await join(boardId, editor, "viewer");
    expect(
      ((await panel(boardId, owner)).json() as PanelBody).members.find(
        (member) => member.id === editor.id,
      )?.role,
    ).toBe("viewer");
  });

  it("members can leave; the owner cannot; leaving cleans up like removal", async () => {
    const { boardId, columnId } = await setupBoard();
    await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie: owner.cookie },
      payload: {
        title: "Viewer card",
        columnId,
        labels: [],
        assigneeId: viewer.id,
      },
    });

    expect(
      (
        await app.inject({
          method: "POST",
          url: `/boards/${boardId}/members/leave`,
          headers: { cookie: owner.cookie },
          payload: {},
        })
      ).statusCode,
    ).toBe(409);

    expect(
      (
        await app.inject({
          method: "POST",
          url: `/boards/${boardId}/members/leave`,
          headers: { cookie: viewer.cookie },
          payload: {},
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/boards/${boardId}`,
          headers: { cookie: viewer.cookie },
        })
      ).statusCode,
    ).toBe(403);
    // Leaving twice: no longer a member.
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/boards/${boardId}/members/leave`,
          headers: { cookie: viewer.cookie },
          payload: {},
        })
      ).statusCode,
    ).toBe(403);

    const board = (
      await app.inject({
        method: "GET",
        url: `/boards/${boardId}`,
        headers: { cookie: owner.cookie },
      })
    ).json() as {
      columns: Array<{ cards: Array<{ assigneeId: string | null }> }>;
    };
    expect(board.columns[0]?.cards[0]?.assigneeId).toBeNull();
    const entries = await activity(boardId);
    expect(
      entries.some(
        (entry) =>
          entry.action === "member.left" && entry.entityId === viewer.id,
      ),
    ).toBe(true);
    // The board still has its owner.
    const body = (await panel(boardId, owner)).json() as PanelBody;
    expect(body.members[0]).toMatchObject({ id: owner.id, role: "owner" });
  });
});
