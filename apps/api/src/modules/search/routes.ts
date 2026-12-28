import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db } from "../../platform/db/index.js";
import {
  authenticate,
  parseBody,
  userId,
} from "../../platform/http/helpers.js";

const querySchema = z.object({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(500).optional(),
});

export function registerSearchRoutes(app: FastifyInstance) {
  app.get("/search", authenticate, async (request) => {
    const user = userId(request);
    const parsed = parseBody(querySchema, request.query, "Invalid search");
    const pattern = `%${parsed.q.replace(/[%_\\]/g, "\\$&")}%`;
    const cursor = parsed.cursor
      ? (JSON.parse(Buffer.from(parsed.cursor, "base64url").toString()) as {
          score: number;
          id: string;
        })
      : null;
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
    const items = (rows as unknown as { rows: Array<Record<string, unknown>> })
      .rows;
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
