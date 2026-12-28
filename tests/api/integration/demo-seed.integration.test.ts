import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { buildApp } from "@api/app";
import { db } from "@api/platform/db/index";
import {
  boardLabels,
  boards,
  cardLabels,
  cards,
  columns,
  memberships,
  users,
  workspaces,
} from "@api/platform/db/schema";
import {
  DEMO_ARCHIVED_CARDS,
  DEMO_ARCHIVED_COLUMN,
  DEMO_BOARD_NAME,
  DEMO_CARDS,
  DEMO_COLUMNS,
  DEMO_EMAIL,
  DEMO_LABELS,
  DEMO_TEAM,
  demoDueDate,
  seedDemoSprint,
} from "@api/modules/demo/seed";

/**
 * Integration tests for the demo sprint seed. They assume a disposable
 * database (CI service container or the local Compose stack): setup removes
 * only boards owned by the demo account so the legacy-adoption path can be
 * exercised deterministically.
 */
const suite = process.env.DATABASE_URL ? describe : describe.skip;

const DAY = 86_400_000;
const utcDay = (date: Date) => date.toISOString().slice(0, 10);

suite("demo sprint seed", () => {
  const now = new Date("2026-12-23T15:00:00.000Z");
  let legacyBoardId: string;
  let visitorBoardId: string;
  let otherBoardId: string;
  let otherCardId: string;

  async function boardSnapshot(boardId: string) {
    // Active board only, like the API snapshot: the canonical trash
    // (Phase 3d) is asserted in the archive integration tests.
    const boardColumns = await db
      .select()
      .from(columns)
      .where(and(eq(columns.boardId, boardId), isNull(columns.archivedAt)))
      .orderBy(columns.order);
    const boardCards = await db
      .select({ card: cards, columnName: columns.name })
      .from(cards)
      .innerJoin(columns, eq(columns.id, cards.columnId))
      .where(
        and(
          eq(columns.boardId, boardId),
          isNull(columns.archivedAt),
          isNull(cards.archivedAt),
        ),
      )
      .orderBy(columns.order, cards.order);
    const labels = await db
      .select()
      .from(boardLabels)
      .where(eq(boardLabels.boardId, boardId));
    const members = await db
      .select({
        id: users.id,
        email: users.email,
        displayName: users.displayName,
        role: memberships.role,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.boardId, boardId));
    return { boardColumns, boardCards, labels, members };
  }

  beforeAll(async () => {
    // Start from the legacy demo shape: demo account + "Product Launch"
    // board with the old columns/cards/labels, plus an unrelated real
    // user's board that the seed must never touch.
    const [demoUser] = await db
      .insert(users)
      .values({
        email: DEMO_EMAIL,
        displayName: "Flowboard Demo",
        passwordHash: "legacy-placeholder-hash",
      })
      .onConflictDoUpdate({
        target: users.email,
        set: { displayName: "Flowboard Demo" },
      })
      .returning();
    if (!demoUser) throw new Error("demo user setup failed");

    const demoWorkspaces = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.ownerId, demoUser.id));
    if (demoWorkspaces.length) {
      await db.delete(boards).where(
        inArray(
          boards.workspaceId,
          demoWorkspaces.map((workspace) => workspace.id),
        ),
      );
    }
    const workspace =
      demoWorkspaces[0] ??
      (
        await db
          .insert(workspaces)
          .values({ name: "Product Studio", ownerId: demoUser.id })
          .returning()
      )[0];
    if (!workspace) throw new Error("demo workspace setup failed");
    await db
      .update(workspaces)
      .set({ name: "Product Studio" })
      .where(eq(workspaces.id, workspace.id));

    // An older visitor board in the demo workspace: the sprint must become
    // the board visitors land on without this board being modified.
    const [visitorBoard] = await db
      .insert(boards)
      .values({
        workspaceId: workspace.id,
        name: "Visitor experiments",
        createdAt: new Date("2020-01-01T00:00:00.000Z"),
      })
      .returning();
    visitorBoardId = visitorBoard?.id as string;
    const [legacyBoard] = await db
      .insert(boards)
      .values({ workspaceId: workspace.id, name: "Product Launch" })
      .returning();
    if (!legacyBoard) throw new Error("legacy board setup failed");
    legacyBoardId = legacyBoard.id;
    await db.insert(memberships).values({
      userId: demoUser.id,
      boardId: legacyBoardId,
      role: "owner",
    });
    const legacyColumns = await db
      .insert(columns)
      .values([
        { boardId: legacyBoardId, name: "Ideas", order: 1024 },
        { boardId: legacyBoardId, name: "In progress", order: 2048 },
        { boardId: legacyBoardId, name: "Done", order: 3072 },
      ])
      .returning();
    await db.insert(boardLabels).values([
      { boardId: legacyBoardId, name: "Research", color: "#d8e9c9" },
      { boardId: legacyBoardId, name: "Planning", color: "#dce7f5" },
    ]);
    await db.insert(cards).values({
      columnId: legacyColumns[0]?.id as string,
      title: "Map the first customer journey",
      order: 1024,
    });

    const otherEmail = `seed-other-${crypto.randomUUID()}@example.com`;
    const [otherUser] = await db
      .insert(users)
      .values({
        email: otherEmail,
        displayName: "Real User",
        passwordHash: "not-a-real-hash",
      })
      .returning();
    if (!otherUser) throw new Error("other user setup failed");
    const [otherWorkspace] = await db
      .insert(workspaces)
      .values({ name: "Real workspace", ownerId: otherUser.id })
      .returning();
    const [otherBoard] = await db
      .insert(boards)
      .values({
        workspaceId: otherWorkspace?.id as string,
        name: "Product Launch",
      })
      .returning();
    if (!otherBoard) throw new Error("other board setup failed");
    otherBoardId = otherBoard.id;
    const [otherColumn] = await db
      .insert(columns)
      .values({ boardId: otherBoardId, name: "Ideas", order: 1024 })
      .returning();
    const [otherCard] = await db
      .insert(cards)
      .values({
        columnId: otherColumn?.id as string,
        title: "Do not touch this card",
        order: 1024,
      })
      .returning();
    otherCardId = otherCard?.id as string;
  }, 60_000);

  it("adopts the legacy demo board and seeds the full sprint", async () => {
    const result = await seedDemoSprint({
      demoPassword: "flowboard-demo-password",
      now,
    });
    expect(result.initialized).toBe(true);
    // Same board row: adopted in place, not duplicated.
    expect(result.boardId).toBe(legacyBoardId);

    const [board] = await db
      .select()
      .from(boards)
      .where(eq(boards.id, legacyBoardId));
    expect(board?.name).toBe(DEMO_BOARD_NAME);
    const [visitorBoard] = await db
      .select()
      .from(boards)
      .where(eq(boards.id, visitorBoardId));
    expect(visitorBoard?.name).toBe("Visitor experiments");
    expect(
      (board?.createdAt.getTime() ?? 0) <
        (visitorBoard?.createdAt.getTime() ?? 0),
    ).toBe(true);

    const { boardColumns, boardCards, labels, members } =
      await boardSnapshot(legacyBoardId);
    expect(boardColumns.map((column) => column.name)).toEqual(
      DEMO_COLUMNS.map((column) => column.name),
    );
    expect(boardCards).toHaveLength(DEMO_CARDS.length);
    expect(
      boardCards.some(
        ({ card }) => card.title === "Map the first customer journey",
      ),
    ).toBe(false);
    expect(labels.map((label) => label.name).sort()).toEqual(
      DEMO_LABELS.map((label) => label.name).sort(),
    );
    expect(members).toHaveLength(DEMO_TEAM.length + 1);
    expect(members.map((member) => member.displayName)).toContain(
      "Diego Ramírez",
    );
    expect(members.find((member) => member.email === DEMO_EMAIL)?.role).toBe(
      "owner",
    );
    expect(
      members.find((member) => member.displayName === "Noah Kim")?.role,
    ).toBe("viewer");

    // Every label is used, several cards carry two labels, and assignees
    // are spread across the team with a couple left unassigned.
    const links = await db
      .select({ cardId: cardLabels.cardId, labelId: cardLabels.labelId })
      .from(cardLabels)
      .innerJoin(cards, eq(cards.id, cardLabels.cardId))
      .innerJoin(columns, eq(columns.id, cards.columnId))
      .where(eq(columns.boardId, legacyBoardId));
    expect(new Set(links.map((link) => link.labelId)).size).toBe(
      DEMO_LABELS.length,
    );
    const labelsPerCard = new Map<string, number>();
    for (const link of links)
      labelsPerCard.set(link.cardId, (labelsPerCard.get(link.cardId) ?? 0) + 1);
    expect(
      [...labelsPerCard.values()].filter((count) => count >= 2).length,
    ).toBeGreaterThanOrEqual(8);
    const assignees = new Set(
      boardCards.map(({ card }) => card.assigneeId).filter(Boolean),
    );
    expect(assignees.size).toBeGreaterThanOrEqual(6);
    expect(
      boardCards.filter(({ card }) => !card.assigneeId).length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      boardCards.filter(({ card }) => card.description).length,
    ).toBeGreaterThanOrEqual(12);

    // Relative due dates: overdue, today, tomorrow and future all present,
    // done work carries no date so it never counts as overdue.
    const dueDays = boardCards.map(({ card }) =>
      card.dueDate ? utcDay(card.dueDate) : null,
    );
    const offset = (days: number) =>
      utcDay(new Date(now.getTime() + days * DAY));
    expect(dueDays.filter((day) => day && day < offset(0))).toHaveLength(3);
    expect(dueDays.filter((day) => day === offset(0))).toHaveLength(3);
    expect(dueDays.filter((day) => day === offset(1))).toHaveLength(4);
    expect(
      dueDays.filter((day) => day && day > offset(1)).length,
    ).toBeGreaterThanOrEqual(8);
    expect(dueDays.filter((day) => day === null)).toHaveLength(4);
    for (const { card, columnName } of boardCards)
      if (columnName === "Done") expect(card.dueDate).toBeNull();

    // The unrelated user's identically named board is untouched.
    const [otherCard] = await db
      .select()
      .from(cards)
      .where(eq(cards.id, otherCardId));
    expect(otherCard?.title).toBe("Do not touch this card");
    const otherSnapshot = await boardSnapshot(otherBoardId);
    expect(otherSnapshot.boardColumns).toHaveLength(1);
    expect(otherSnapshot.boardCards).toHaveLength(1);
    expect(otherSnapshot.members).toHaveLength(0);
  }, 60_000);

  it("is idempotent, refreshes dates and preserves visitor work", async () => {
    const before = await boardSnapshot(legacyBoardId);
    const canonicalCard = before.boardCards.find(
      ({ card }) => card.title === "Fix drag preview jitter on Safari",
    )?.card;
    if (!canonicalCard) throw new Error("canonical card missing");

    // Visitor activity between restarts: rename a canonical card, add a
    // card and a column of their own, delete a canonical card.
    await db
      .update(cards)
      .set({ title: "Visitor renamed this card" })
      .where(eq(cards.id, canonicalCard.id));
    const backlog = before.boardColumns[0];
    const [visitorCard] = await db
      .insert(cards)
      .values({
        columnId: backlog?.id as string,
        title: "Visitor idea",
        order: 999_999,
      })
      .returning();
    await db.insert(columns).values({
      boardId: legacyBoardId,
      name: "Visitor column",
      order: 999_999,
    });
    const deletedCard = before.boardCards.find(
      ({ card }) => card.title === "Add CSV export for board cards",
    )?.card;
    await db.delete(cards).where(eq(cards.id, deletedCard?.id as string));

    const later = new Date(now.getTime() + 3 * DAY);
    const result = await seedDemoSprint({
      demoPassword: "flowboard-demo-password",
      now: later,
    });
    expect(result.initialized).toBe(false);
    expect(result.boardId).toBe(legacyBoardId);

    const after = await boardSnapshot(legacyBoardId);
    // No duplicates: canonical set + the visitor's card, canonical columns
    // + the visitor's column, same labels and members.
    expect(after.boardCards).toHaveLength(DEMO_CARDS.length + 1);
    expect(after.boardColumns).toHaveLength(DEMO_COLUMNS.length + 1);
    expect(after.labels).toHaveLength(DEMO_LABELS.length);
    expect(after.members).toHaveLength(DEMO_TEAM.length + 1);
    expect(
      after.boardCards.some(({ card }) => card.id === visitorCard?.id),
    ).toBe(true);
    // Visitor rename preserved; deleted canonical card restored.
    expect(
      after.boardCards.some(
        ({ card }) => card.title === "Visitor renamed this card",
      ),
    ).toBe(true);
    expect(
      after.boardCards.some(
        ({ card }) => card.title === "Add CSV export for board cards",
      ),
    ).toBe(true);

    // Dates moved with the seed clock: the renamed card was due yesterday
    // relative to `now`, so it is due yesterday relative to `later` too.
    const refreshed = after.boardCards.find(
      ({ card }) => card.id === canonicalCard.id,
    )?.card;
    expect(refreshed?.dueDate && utcDay(refreshed.dueDate)).toBe(
      utcDay(demoDueDate(later, -1) as Date),
    );
    const dueToday = after.boardCards.filter(
      ({ card }) => card.dueDate && utcDay(card.dueDate) === utcDay(later),
    );
    expect(dueToday).toHaveLength(3);

    // A third run at the same instant changes nothing structurally.
    await seedDemoSprint({
      demoPassword: "flowboard-demo-password",
      now: later,
    });
    const third = await boardSnapshot(legacyBoardId);
    expect(third.boardCards).toHaveLength(DEMO_CARDS.length + 1);
    expect(third.boardColumns).toHaveLength(DEMO_COLUMNS.length + 1);
    expect(new Set(third.boardCards.map(({ card }) => card.id)).size).toBe(
      third.boardCards.length,
    );

    // Other user's board still untouched after every run.
    const [otherCard] = await db
      .select()
      .from(cards)
      .where(
        and(
          eq(cards.id, otherCardId),
          eq(cards.title, "Do not touch this card"),
        ),
      );
    expect(otherCard).toBeDefined();
  }, 60_000);

  it("is available only to the demo account, never to new or other users", async () => {
    const app = await buildApp();
    try {
      const cookieOf = (headers: Record<string, unknown>) => {
        const raw = headers["set-cookie"];
        return (Array.isArray(raw) ? raw : raw ? [raw as string] : [])
          .map((value) => value.split(";")[0])
          .join("; ");
      };

      // A freshly registered account gets its own starter board only:
      // no sprint dataset, and the demo board is not in its list.
      const email = `seed-isolation-${crypto.randomUUID()}@example.com`;
      const registered = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: { email, password: "safe-test-password", displayName: "New" },
      });
      expect(registered.statusCode).toBe(201);
      const cookie = cookieOf(registered.headers);
      const boards = await app.inject({
        method: "GET",
        url: "/boards",
        headers: { cookie },
      });
      expect(boards.json()).toHaveLength(1);
      expect(boards.json()[0].name).toBe("My first board");
      expect(
        boards
          .json()
          .some((board: { name: string }) => board.name.includes("Sprint 24")),
      ).toBe(false);

      // And it cannot open the demo board directly by id.
      const demoBoard = await app.inject({
        method: "GET",
        url: `/boards/${legacyBoardId}`,
        headers: { cookie },
      });
      expect(demoBoard.statusCode).toBe(403);

      // Seeded teammates have random unknown passwords: the public demo
      // password (or any guessable one) must not sign in as them.
      for (const member of DEMO_TEAM) {
        const login = await app.inject({
          method: "POST",
          url: "/auth/login",
          payload: { email: member.email, password: "flowboard-demo-password" },
        });
        expect(login.statusCode).toBe(401);
      }
    } finally {
      await app.close();
    }
  }, 60_000);
  it("seeds the canonical trash without touching visitor archives", async () => {
    const app = await buildApp();
    try {
      // A fresh editor on the demo board: parallel seed suites rotate
      // the demo password, so logging in as demo would race them.
      const registered = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: {
          email: `trash-${crypto.randomUUID()}@example.com`,
          password: "safe-test-password",
          displayName: "Trash Visitor",
        },
      });
      expect(registered.statusCode).toBe(201);
      await db.insert(memberships).values({
        userId: (registered.json() as { id: string }).id,
        boardId: legacyBoardId,
        role: "editor",
      });
      const raw = registered.headers["set-cookie"];
      const cookie = (Array.isArray(raw) ? raw : raw ? [raw as string] : [])
        .map((value) => value.split(";")[0])
        .join("; ");
      const headers = { cookie };
      const getArchived = async () => {
        const response = await app.inject({
          method: "GET",
          url: `/boards/${legacyBoardId}/archived`,
          headers,
        });
        expect(response.statusCode).toBe(200);
        return response.json() as {
          cards: Array<{ id: string; title: string; commentCount: number }>;
          columns: Array<{
            id: string;
            name: string;
            cards: Array<{ id: string }>;
          }>;
        };
      };

      // Canonical trash: two cards + the Sprint 23 column, while the
      // visible board keeps its active sprint cards.
      const trash = await getArchived();
      expect(trash.cards.map((card) => card.id).sort()).toEqual(
        DEMO_ARCHIVED_CARDS.filter((card) => card.column !== "archived-column")
          .map((card) => card.id)
          .sort(),
      );
      expect(trash.columns).toHaveLength(1);
      expect(trash.columns[0]?.id).toBe(DEMO_ARCHIVED_COLUMN.id);
      expect(trash.columns[0]?.cards).toHaveLength(2);
      expect(
        trash.cards.find((card) => card.id === DEMO_ARCHIVED_CARDS[0]?.id)
          ?.commentCount,
      ).toBe(1);

      // Visitor behaviour: restore one canonical card, permanently
      // delete the other, archive a card of their own.
      const restoredId = DEMO_ARCHIVED_CARDS[0]?.id as string;
      const deletedId = DEMO_ARCHIVED_CARDS[1]?.id as string;
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/boards/${legacyBoardId}/cards/${restoredId}/restore`,
            headers,
            payload: {},
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.inject({
            method: "DELETE",
            url: `/boards/${legacyBoardId}/cards/${deletedId}`,
            headers,
          })
        ).statusCode,
      ).toBe(204);
      const snapshot = await boardSnapshot(legacyBoardId);
      const backlog = snapshot.boardColumns.find(
        (column) => column.name === "Backlog",
      );
      const visitorCard = await app.inject({
        method: "POST",
        url: `/boards/${legacyBoardId}/cards`,
        headers,
        payload: {
          title: "Visitor archived idea",
          columnId: backlog?.id,
          labels: [],
        },
      });
      const visitorCardId = (visitorCard.json() as { id: string }).id;
      await app.inject({
        method: "POST",
        url: `/boards/${legacyBoardId}/cards/${visitorCardId}/archive`,
        headers,
        payload: {},
      });

      await seedDemoSprint({
        demoPassword: "flowboard-demo-password",
        now: new Date(now.getTime() + 4 * DAY),
      });

      // Canonical archived state is restored, the permanently
      // deleted canonical card is NOT resurrected, and the
      // visitor's own archived card is untouched.
      const after = await getArchived();
      const afterIds = after.cards.map((card) => card.id);
      expect(afterIds).toContain(restoredId);
      expect(afterIds).not.toContain(deletedId);
      expect(afterIds).toContain(visitorCardId);
      expect(after.columns[0]?.id).toBe(DEMO_ARCHIVED_COLUMN.id);
      const active = await boardSnapshot(legacyBoardId);
      expect(active.boardCards.some(({ card }) => card.id === restoredId)).toBe(
        false,
      );
      expect(
        active.boardCards.filter(({ card }) =>
          DEMO_CARDS.some((demo) => demo.id === card.id),
        ),
      ).toHaveLength(DEMO_CARDS.length);
    } finally {
      await app.close();
    }
  }, 60_000);

  it("reseed restores canonical members without touching visitor members", async () => {
    // Member management on the public demo: a visitor signed in as
    // the demo owner could remove/demote seeded teammates. The
    // reseed must restore the canonical team exactly, while a real
    // member a visitor invited stays untouched.
    const maya = DEMO_TEAM.find((member) => member.key === "maya");
    const ana = DEMO_TEAM.find((member) => member.key === "ana");
    if (!maya || !ana) throw new Error("canonical team missing");
    const [visitor] = await db
      .insert(users)
      .values({
        email: `visitor-member-${crypto.randomUUID()}@example.com`,
        passwordHash: "not-a-real-hash",
        displayName: "Visitor Member",
      })
      .returning({ id: users.id });
    if (!visitor) throw new Error("visitor insert failed");
    await db
      .delete(memberships)
      .where(
        and(
          eq(memberships.boardId, legacyBoardId),
          eq(memberships.userId, maya.id),
        ),
      );
    await db
      .update(memberships)
      .set({ role: "viewer" })
      .where(
        and(
          eq(memberships.boardId, legacyBoardId),
          eq(memberships.userId, ana.id),
        ),
      );
    await db.insert(memberships).values({
      userId: visitor.id,
      boardId: legacyBoardId,
      role: "viewer",
    });

    await seedDemoSprint({
      demoPassword: "flowboard-demo-password",
      now: new Date(now.getTime() + 5 * DAY),
    });

    const { members } = await boardSnapshot(legacyBoardId);
    expect(members.find((member) => member.id === maya.id)?.role).toBe(
      "editor",
    );
    expect(members.find((member) => member.id === ana.id)?.role).toBe("editor");
    expect(members.find((member) => member.email === DEMO_EMAIL)?.role).toBe(
      "owner",
    );
    // The visitor's own invited member is preserved as-is.
    expect(members.find((member) => member.id === visitor.id)?.role).toBe(
      "viewer",
    );
    // No exact count: parallel suites may add their own visitor to
    // the demo board; what matters is canonical + our visitor.
    for (const teammate of DEMO_TEAM)
      expect(members.find((member) => member.id === teammate.id)?.role).toBe(
        teammate.role,
      );

    // Clean up so later assertions/counts stay canonical.
    await db
      .delete(memberships)
      .where(
        and(
          eq(memberships.boardId, legacyBoardId),
          eq(memberships.userId, visitor.id),
        ),
      );
  }, 60_000);
});
