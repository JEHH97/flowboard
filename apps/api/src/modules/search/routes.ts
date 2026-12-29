import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db } from "../../platform/db/index.js";
import {
  authenticate,
  parseBody,
  userId,
} from "../../platform/http/helpers.js";
import { badRequest } from "../../platform/errors.js";

/**
 * Global search across the boards the user belongs to.
 *
 * Two entry points share one item shape:
 * - `GET /search` finds cards by free text (`q`), by a suggestion
 *   scope (`scope=recent|assigned|overdue`) or by label name
 *   (`label=Design`), so every suggestion the UI offers is a real
 *   query, never a decorative chip.
 * - `GET /search/suggestions` feeds the empty state of the search
 *   palette: recent cards, cards assigned to me, overdue cards and
 *   the labels actually in use, so the user can see what can be
 *   searched before typing anything.
 */
const querySchema = z
  .object({
    q: z.string().trim().min(1).max(200).optional(),
    scope: z.enum(["recent", "assigned", "overdue"]).optional(),
    label: z.string().trim().min(1).max(80).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    cursor: z.string().max(500).optional(),
  })
  .refine((value) => value.q || value.scope || value.label, {
    message: "Provide q, scope or label",
  });

type SearchScope = "recent" | "assigned" | "overdue";

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  return (result as { rows: Array<Record<string, unknown>> }).rows;
}

/** Cards in member boards, newest first unless a scope says otherwise. */
async function scopedCards(
  user: string,
  scope: SearchScope | null,
  label: string | null,
  limit: number,
) {
  const condition =
    scope === "assigned"
      ? sql`and c.assignee_id = ${user}`
      : scope === "overdue"
        ? sql`and c.due_date is not null and c.due_date < now()`
        : sql``;
  const labelCondition = label
    ? sql`and exists (
        select 1 from card_labels cl
        join board_labels bl on bl.id = cl.label_id
        where cl.card_id = c.id and bl.name = ${label}
      )`
    : sql``;
  const order =
    scope === "overdue"
      ? sql`c.due_date asc, c.id desc`
      : scope === "assigned"
        ? sql`c.due_date asc nulls last, c.updated_at desc, c.id desc`
        : sql`c.updated_at desc, c.id desc`;
  const rows = await db.execute(sql`
    select c.id, c.title, c.description, c.priority,
           c.due_date as "dueDate", c.updated_at as "updatedAt",
           b.id as "boardId", b.name as "boardName", col.name as "columnName"
    from cards c
    join columns col on col.id = c.column_id
    join boards b on b.id = col.board_id
    join memberships m on m.board_id = b.id and m.user_id = ${user}
    where c.archived_at is null and col.archived_at is null
      ${condition}
      ${labelCondition}
    order by ${order}
    limit ${limit}
  `);
  return rowsOf(rows);
}

export function registerSearchRoutes(app: FastifyInstance) {
  app.get("/search/suggestions", authenticate, async (request) => {
    const user = userId(request);
    const [recent, assigned, overdue, labels, counts] = await Promise.all([
      scopedCards(user, "recent", null, 6),
      scopedCards(user, "assigned", null, 6),
      scopedCards(user, "overdue", null, 6),
      db
        .execute(
          sql`
        select bl.name as name, min(bl.color) as color,
               count(distinct c.id)::int as count
        from board_labels bl
        join boards b on b.id = bl.board_id
        join memberships m on m.board_id = b.id and m.user_id = ${user}
        join card_labels cl on cl.label_id = bl.id
        join cards c on c.id = cl.card_id and c.archived_at is null
        join columns col on col.id = c.column_id and col.archived_at is null
        group by bl.name
        order by count desc, bl.name asc
        limit 8
      `,
        )
        .then(rowsOf),
      db
        .execute(
          sql`
        select
          count(*) filter (where c.assignee_id = ${user})::int as assigned,
          count(*) filter (
            where c.due_date is not null and c.due_date < now()
          )::int as overdue
        from cards c
        join columns col on col.id = c.column_id
        join boards b on b.id = col.board_id
        join memberships m on m.board_id = b.id and m.user_id = ${user}
        where c.archived_at is null and col.archived_at is null
      `,
        )
        .then(rowsOf),
    ]);
    return {
      recent,
      assigned,
      overdue,
      labels,
      counts: {
        assigned: Number(counts[0]?.assigned ?? 0),
        overdue: Number(counts[0]?.overdue ?? 0),
      },
    };
  });

  app.get("/search", authenticate, async (request) => {
    const user = userId(request);
    const parsed = parseBody(querySchema, request.query, "Invalid search");

    // Suggestion scopes and label browsing: one bounded page, no
    // text ranking, so no cursor.
    if (!parsed.q) {
      const items = await scopedCards(
        user,
        parsed.scope ?? null,
        parsed.label ?? null,
        parsed.limit,
      );
      return { items, nextCursor: null };
    }

    const pattern = `%${parsed.q.replace(/[%_\\]/g, "\\$&")}%`;
    // A malformed cursor is a client error (400), never a JSON.parse
    // or Postgres cast failure (500).
    let cursor: { score: number; id: string } | null = null;
    if (parsed.cursor) {
      try {
        const decoded: unknown = JSON.parse(
          Buffer.from(parsed.cursor, "base64url").toString(),
        );
        const candidate = decoded as { score?: unknown; id?: unknown };
        if (
          typeof candidate?.score !== "number" ||
          !Number.isFinite(candidate.score) ||
          typeof candidate.id !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            candidate.id,
          )
        )
          throw new Error("bad cursor");
        cursor = { score: candidate.score, id: candidate.id };
      } catch {
        throw badRequest("Invalid search cursor");
      }
    }
    const rows = await db.execute(sql`
      select c.id, c.title, c.description, c.priority, c.due_date as "dueDate",
             b.id as "boardId", b.name as "boardName", col.name as "columnName",
             greatest(similarity(c.title, ${parsed.q}), similarity(coalesce(c.description,''), ${parsed.q})) as score
      from cards c
      join columns col on col.id = c.column_id
      join boards b on b.id = col.board_id
      join memberships m on m.board_id = b.id and m.user_id = ${user}
      where c.archived_at is null and col.archived_at is null
        and (c.title ilike ${pattern} or coalesce(c.description,'') ilike ${pattern}
             or c.title % ${parsed.q} or coalesce(c.description,'') % ${parsed.q})
        ${cursor ? sql`and (greatest(similarity(c.title, ${parsed.q}), similarity(coalesce(c.description,''), ${parsed.q})), c.id) < (${cursor.score}, ${cursor.id}::uuid)` : sql``}
      order by score desc, c.id desc
      limit ${parsed.limit + 1}
    `);
    const items = rowsOf(rows);
    const page = items.slice(0, parsed.limit);
    const last = page.at(-1);
    return {
      items: page,
      nextCursor:
        items.length > parsed.limit && last
          ? Buffer.from(
              JSON.stringify({ score: last.score, id: last.id }),
            ).toString("base64url")
          : null,
    };
  });
}
