import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq, inArray } from "drizzle-orm";
import { BOARD_TEMPLATES, getBoardTemplate } from "@shared/domain/templates";
import { buildApp } from "@api/app";
import { db } from "@api/platform/db/index";
import { boards, memberships, workspaces } from "@api/platform/db/schema";
import {
  BOARD_CREATE_RATE_LIMIT,
  applyBoardTemplate,
} from "@api/modules/boards/service";

const suite = process.env.DATABASE_URL ? describe : describe.skip;

interface CardBody {
  id: string;
  title: string;
  description: string | null;
  order: number;
  labels: string[];
  assigneeId: string | null;
  dueDate: string | null;
}
interface BoardBody {
  id: string;
  name: string;
  role: string;
  realtimeSeq: number;
  columns: Array<{
    id: string;
    name: string;
    order: number;
    cards: CardBody[];
  }>;
}
interface ActivityBody {
  items: Array<{
    action: string;
    entityType: string;
    seq: number | null;
    metadata: Record<string, unknown>;
  }>;
}

suite("board templates (phase 3e)", () => {
  let app: FastifyInstance;
  let owner: User;
  let outsider: User;

  beforeAll(async () => {
    app = await buildApp();
    owner = await register("Template Owner");
    outsider = await register("Template Outsider");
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
        email: `templates-${crypto.randomUUID()}@flowboard.dev`,
        password: "template-password-1",
        displayName,
      },
    });
    expect(response.statusCode).toBe(201);
    const body = response.json() as { id: string; email: string };
    return { ...body, cookie: cookieHeader(response.headers) };
  }
  type User = Awaited<ReturnType<typeof register>>;

  async function createBoard(user: User, payload: Record<string, unknown>) {
    return app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie: user.cookie },
      payload,
    });
  }

  async function getBoard(user: User, boardId: string) {
    const response = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie: user.cookie },
    });
    expect(response.statusCode).toBe(200);
    return response.json() as BoardBody;
  }

  async function getLabels(user: User, boardId: string) {
    const response = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/labels`,
      headers: { cookie: user.cookie },
    });
    expect(response.statusCode).toBe(200);
    return response.json() as Array<{ name: string; color: string }>;
  }

  async function getActivity(user: User, boardId: string) {
    const response = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/activity`,
      headers: { cookie: user.cookie },
    });
    expect(response.statusCode).toBe(200);
    return response.json() as ActivityBody;
  }

  async function listBoards(user: User) {
    const response = await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie: user.cookie },
    });
    expect(response.statusCode).toBe(200);
    return response.json() as Array<{
      id: string;
      name: string;
      role: string;
    }>;
  }

  for (const template of BOARD_TEMPLATES) {
    it(`seeds ${template.id} exactly: columns, labels, samples, owner, history`, async () => {
      const response = await createBoard(owner, {
        name: `${template.name} board`,
        templateId: template.id,
      });
      expect(response.statusCode).toBe(201);
      const created = response.json() as { id: string; realtimeSeq: number };
      expect(created.realtimeSeq).toBe(1);

      const board = await getBoard(owner, created.id);
      expect(board.role).toBe("owner");
      expect(board.realtimeSeq).toBe(1);
      expect(board.columns.map((column) => column.name)).toEqual(
        template.columns.map((c) => (typeof c === "string" ? c : c.name)),
      );
      expect(board.columns.map((column) => column.order)).toEqual(
        template.columns.map((_, index) => (index + 1) * 1024),
      );
      for (const column of board.columns) {
        const samples = template.sampleCards.filter(
          (card) => card.column === column.name,
        );
        expect(column.cards.map((card) => card.title)).toEqual(
          samples.map((card) => card.title),
        );
        expect(column.cards.map((card) => card.order)).toEqual(
          samples.map((_, index) => (index + 1) * 1024),
        );
        column.cards.forEach((card, index) => {
          expect([...card.labels].sort()).toEqual(
            [...(samples[index]?.labels ?? [])].sort(),
          );
          expect(card.assigneeId).toBeNull();
          if (samples[index]?.dueOffsetDays == null)
            expect(card.dueDate).toBeNull();
          else expect(card.dueDate).toBeTruthy();
        });
      }

      const labels = await getLabels(owner, created.id);
      expect(
        labels
          .map(({ name, color }) => ({ name, color }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      ).toEqual(
        [...template.labels].sort((a, b) => a.name.localeCompare(b.name)),
      );

      const listed = await listBoards(owner);
      expect(listed.find((entry) => entry.id === created.id)?.role).toBe(
        "owner",
      );

      const activity = await getActivity(owner, created.id);
      expect(activity.items).toHaveLength(1);
      expect(activity.items[0]).toMatchObject({
        action: "board.created",
        entityType: "board",
        seq: 1,
        metadata: {
          name: `${template.name} board`,
          templateId: template.id,
          templateName: template.name,
          templateVersion: template.version,
          includeSampleCards: true,
        },
      });

      // Isolation: another account cannot see or list the seeded board.
      const denied = await app.inject({
        method: "GET",
        url: `/boards/${created.id}`,
        headers: { cookie: outsider.cookie },
      });
      expect(denied.statusCode).toBe(403);
      expect(
        (await listBoards(outsider)).some((entry) => entry.id === created.id),
      ).toBe(false);
    });
  }

  it("includeSampleCards=false seeds columns and labels with zero cards", async () => {
    const template = getBoardTemplate("software-sprint");
    if (!template) throw new Error("template missing");
    const response = await createBoard(owner, {
      name: "Clean sprint",
      templateId: template.id,
      includeSampleCards: false,
    });
    expect(response.statusCode).toBe(201);
    const { id } = response.json() as { id: string };
    const board = await getBoard(owner, id);
    expect(board.columns.map((column) => column.name)).toEqual(
      template.columns.map((c) => (typeof c === "string" ? c : c.name)),
    );
    expect(board.columns.every((column) => column.cards.length === 0)).toBe(
      true,
    );
    expect(await getLabels(owner, id)).toHaveLength(template.labels.length);
    const activity = await getActivity(owner, id);
    expect(activity.items[0]?.metadata).toMatchObject({
      templateId: "software-sprint",
      includeSampleCards: false,
    });
  });

  it("blank creation is unchanged: no columns, no labels, history without template", async () => {
    const response = await createBoard(owner, { name: "Blank board" });
    expect(response.statusCode).toBe(201);
    const { id } = response.json() as { id: string };
    const board = await getBoard(owner, id);
    expect(board.columns).toEqual([]);
    expect(await getLabels(owner, id)).toEqual([]);
    const activity = await getActivity(owner, id);
    expect(activity.items).toHaveLength(1);
    expect(activity.items[0]?.action).toBe("board.created");
    expect(activity.items[0]?.metadata).toEqual({ name: "Blank board" });
  });

  it("unknown template is one consistent 400 and creates nothing", async () => {
    const before = await listBoards(owner);
    const response = await createBoard(owner, {
      name: "Nope",
      templateId: "does-not-exist",
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      code: "BAD_REQUEST",
      error: "Unknown board template",
    });
    expect(await listBoards(owner)).toHaveLength(before.length);
  });

  it("rejects malformed template fields and unauthenticated creation", async () => {
    const malformed = await createBoard(owner, {
      name: "Nope",
      templateId: "personal",
      includeSampleCards: "yes",
    });
    expect(malformed.statusCode).toBe(400);
    const anonymous = await app.inject({
      method: "POST",
      url: "/boards",
      payload: { name: "Nope", templateId: "personal" },
    });
    expect(anonymous.statusCode).toBe(401);
  });

  it("a failure mid-seed rolls the whole board back", async () => {
    const template = getBoardTemplate("personal");
    if (!template) throw new Error("template missing");
    const [workspace] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.ownerId, owner.id))
      .limit(1);
    if (!workspace) throw new Error("workspace missing");
    const boardName = `Rollback probe ${crypto.randomUUID()}`;
    // Duplicate label names violate the board label unique index after
    // the board, membership and columns were already inserted.
    const broken = {
      ...template,
      labels: [...template.labels, { ...template.labels[0]! }],
    };
    await expect(
      db.transaction(async (tx) => {
        const [board] = await tx
          .insert(boards)
          .values({ workspaceId: workspace.id, name: boardName })
          .returning();
        if (!board) throw new Error("board missing");
        await tx
          .insert(memberships)
          .values({ userId: owner.id, boardId: board.id, role: "owner" });
        await applyBoardTemplate(tx, board.id, broken, true);
      }),
    ).rejects.toThrow();
    const leftovers = await db
      .select({ id: boards.id })
      .from(boards)
      .where(eq(boards.name, boardName));
    expect(leftovers).toEqual([]);
  });

  it("renaming a template board never re-seeds it", async () => {
    const response = await createBoard(owner, {
      name: "Rename me",
      templateId: "simple-kanban",
      includeSampleCards: false,
    });
    const { id } = response.json() as { id: string };
    const renamed = await app.inject({
      method: "PATCH",
      url: `/boards/${id}`,
      headers: { cookie: owner.cookie },
      payload: { name: "Renamed", templateId: "personal" },
    });
    expect(renamed.statusCode).toBe(200);
    const board = await getBoard(owner, id);
    expect(board.name).toBe("Renamed");
    expect(board.columns.map((column) => column.name)).toEqual([
      "To do",
      "Doing",
      "Done",
    ]);
  });

  it("registration seeds the first board as Simple Kanban with samples", async () => {
    const fresh = await register("Template Fresh");
    const listed = await listBoards(fresh);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ name: "My first board", role: "owner" });
    const board = await getBoard(fresh, listed[0]!.id);
    expect(board.columns.map((column) => column.name)).toEqual([
      "To do",
      "Doing",
      "Done",
    ]);
    const titles = board.columns.flatMap((column) =>
      column.cards.map((card) => card.title),
    );
    expect(titles).toContain("Add your first card");
    expect(await getLabels(fresh, board.id)).toHaveLength(3);
    const activity = await getActivity(fresh, board.id);
    expect(activity.items[0]?.metadata).toMatchObject({
      templateId: "simple-kanban",
      includeSampleCards: true,
    });
  });

  it("board creation is rate limited per account", async () => {
    const limited = await register("Template Limited");
    const [workspace] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.ownerId, limited.id))
      .limit(1);
    if (!workspace) throw new Error("workspace missing");
    // Fill the rolling-hour budget directly (the registration board is
    // the first), then the next real creation must be refused.
    const filler = await db
      .insert(boards)
      .values(
        Array.from({ length: BOARD_CREATE_RATE_LIMIT }, (_, index) => ({
          workspaceId: workspace.id,
          name: `Rate filler ${index}`,
        })),
      )
      .returning({ id: boards.id });
    await db.insert(memberships).values(
      filler.map((board) => ({
        userId: limited.id,
        boardId: board.id,
        role: "owner",
      })),
    );
    try {
      const response = await createBoard(limited, {
        name: "One too many",
        templateId: "personal",
      });
      expect(response.statusCode).toBe(429);
      expect(response.json()).toMatchObject({ code: "RATE_LIMITED" });
    } finally {
      await db.delete(boards).where(
        inArray(
          boards.id,
          filler.map((board) => board.id),
        ),
      );
    }
  });
});
