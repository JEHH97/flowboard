import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  createUserTemplateSchema,
  saveBoardTemplateSchema,
  userTemplatePayloadSchema,
  type BoardTemplate,
  type UserTemplatePayload,
} from "@flowboard/shared";
import { db } from "../../platform/db/index.js";
import {
  boardAutomations,
  boardLabels,
  cards,
  cardLabels,
  cardCustomValues,
  cardDependencies,
  checklists,
  checklistItems,
  columns,
  customFields,
  memberships,
  userTemplates,
} from "../../platform/db/schema.js";
import { badRequest, conflict, notFound } from "../../platform/errors.js";
import {
  authenticate,
  parseBody,
  requireRole,
  userId,
} from "../../platform/http/helpers.js";
import { isDemoEmail } from "../../platform/demo-account.js";
import { users } from "../../platform/db/schema.js";
import { createBoardForUser } from "../boards/service.js";

const MAX_TEMPLATES_PER_USER = 200;
const MAX_TEMPLATES_PER_DEMO = 20;

/**
 * Insert with the per-user cap enforced inside the transaction
 * (advisory lock per owner), not just as a list limit: otherwise a
 * user could create unbounded 1 MB template payloads.
 */
async function insertTemplateCapped(
  user: string,
  values: typeof userTemplates.$inferInsert,
) {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`templates:${user}`}))`,
    );
    const [countRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(userTemplates)
      .where(eq(userTemplates.ownerId, user));
    const [account] = await tx
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, user))
      .limit(1);
    // Sandbox templates are content and stay allowed, but capped
    // far below a real account: payloads can be 1 MB each.
    const cap = isDemoEmail(account?.email)
      ? MAX_TEMPLATES_PER_DEMO
      : MAX_TEMPLATES_PER_USER;
    if ((countRow?.count ?? 0) >= cap)
      throw conflict(
        `You already have ${cap} templates (the maximum). Delete one before creating more.`,
      );
    const [row] = await tx.insert(userTemplates).values(values).returning();
    if (!row) throw new Error("Could not create template");
    return row;
  });
}

async function visibleTemplate(user: string, id: string) {
  const [row] = await db
    .select()
    .from(userTemplates)
    .where(eq(userTemplates.id, id))
    .limit(1);
  if (!row) throw notFound("Template not found");
  if (row.ownerId === user) return row;
  if (row.scope === "board" && row.boardId) {
    await requireRole(user, row.boardId, "read");
    return row;
  }
  throw notFound("Template not found");
}

export function registerTemplateRoutes(app: FastifyInstance) {
  app.get("/templates", authenticate, async (request) => {
    const user = userId(request);
    const boardId = (request.query as { boardId?: string }).boardId;
    const memberBoards = await db
      .select({ boardId: memberships.boardId })
      .from(memberships)
      .where(eq(memberships.userId, user));
    const ids = memberBoards.map((row) => row.boardId);
    // Intersect the requested board with the caller's memberships:
    // a foreign boardId must never widen the result to that board's
    // templates (it simply matches no board scope).
    const scopedIds = boardId ? ids.filter((id) => id === boardId) : ids;
    const rows = await db
      .select()
      .from(userTemplates)
      .where(
        or(
          eq(userTemplates.ownerId, user),
          scopedIds.length
            ? and(
                eq(userTemplates.scope, "board"),
                inArray(userTemplates.boardId, scopedIds),
              )
            : eq(userTemplates.scope, "__none__"),
        ),
      )
      .orderBy(desc(userTemplates.updatedAt))
      .limit(MAX_TEMPLATES_PER_USER);
    // Board payloads can be ~1 MB each; the list only needs the
    // summary. Card/checklist payloads are small and the panel
    // applies them directly, so they stay. The full board payload
    // is available from the export endpoint.
    return {
      items: rows.map((row) => {
        if (row.kind !== "board") return row;
        const payload = row.payload as {
          board?: { columns?: unknown[]; sampleCards?: unknown[] };
        };
        return {
          ...row,
          payload: {
            format: "flowboard-template/v1",
            kind: "board",
            name: row.name,
            description: row.description,
            board: {
              columns: payload.board?.columns ?? [],
              sampleCardCount: payload.board?.sampleCards?.length ?? 0,
            },
          },
        };
      }),
    };
  });

  app.post("/templates", authenticate, async (request, reply) => {
    const user = userId(request);
    const parsed = parseBody(
      createUserTemplateSchema,
      request.body,
      "Invalid template",
    );
    if (JSON.stringify(parsed.payload).length > 1_000_000)
      throw badRequest("Template is too large");
    if (parsed.scope === "board") {
      if (!parsed.boardId) throw badRequest("Board template needs a board");
      await requireRole(user, parsed.boardId, "update");
    }
    const row = await insertTemplateCapped(user, {
      ownerId: user,
      boardId: parsed.scope === "board" ? parsed.boardId : null,
      scope: parsed.scope,
      kind: parsed.payload.kind,
      name: parsed.payload.name,
      description: parsed.payload.description,
      payload: parsed.payload as unknown as Record<string, unknown>,
    });
    return reply.code(201).send(row);
  });

  app.post(
    "/boards/:boardId/save-as-template",
    authenticate,
    async (request, reply) => {
      const { boardId } = request.params as { boardId: string };
      const user = userId(request);
      // Saving a board as a template exfiltrates its structure and
      // (optionally) cards: editor or above, never a viewer.
      await requireRole(user, boardId, "update");
      const parsed = parseBody(
        saveBoardTemplateSchema,
        request.body,
        "Invalid template",
      );
      const [boardColumns, labels, rules, fields] = await Promise.all([
        db
          .select()
          .from(columns)
          .where(and(eq(columns.boardId, boardId), isNull(columns.archivedAt)))
          .orderBy(asc(columns.order)),
        db.select().from(boardLabels).where(eq(boardLabels.boardId, boardId)),
        parsed.includeAutomations
          ? db
              .select()
              .from(boardAutomations)
              .where(
                and(
                  eq(boardAutomations.boardId, boardId),
                  eq(boardAutomations.enabled, true),
                ),
              )
              .orderBy(asc(boardAutomations.position))
          : Promise.resolve([]),
        db
          .select()
          .from(customFields)
          .where(eq(customFields.boardId, boardId))
          .orderBy(asc(customFields.position)),
      ]);
      const columnName = new Map(boardColumns.map((c) => [c.id, c.name]));
      const labelName = new Map(labels.map((l) => [l.id, l.name]));
      const sampleCards: NonNullable<
        UserTemplatePayload["board"]
      >["sampleCards"] = [];
      if (parsed.includeCards) {
        const rows = await db
          .select({ card: cards, label: boardLabels.name })
          .from(cards)
          .innerJoin(columns, eq(cards.columnId, columns.id))
          .leftJoin(cardLabels, eq(cardLabels.cardId, cards.id))
          .leftJoin(boardLabels, eq(boardLabels.id, cardLabels.labelId))
          .where(and(eq(columns.boardId, boardId), isNull(cards.archivedAt)))
          .orderBy(asc(columns.order), asc(cards.order))
          .limit(500);
        const byId = new Map<string, (typeof sampleCards)[number]>();
        for (const row of rows) {
          if (!byId.has(row.card.id)) {
            const offset = (date: Date | null) =>
              date
                ? Math.round((date.getTime() - Date.now()) / 86_400_000)
                : null;
            byId.set(row.card.id, {
              column: columnName.get(row.card.columnId) ?? "Column",
              title: row.card.title,
              description: row.card.description ?? undefined,
              labels: [],
              priority: row.card.priority,
              startOffsetDays: offset(row.card.startDate),
              dueOffsetDays: offset(row.card.dueDate),
              checklist: [],
              checklists: [],
              customValues: {},
              blockedByTitles: [],
            });
          }
          if (row.label) byId.get(row.card.id)?.labels.push(row.label);
        }
        if (parsed.includeChecklists && byId.size) {
          const items = await db
            .select()
            .from(checklistItems)
            .where(
              and(
                eq(checklistItems.boardId, boardId),
                inArray(checklistItems.cardId, [...byId.keys()]),
              ),
            )
            .orderBy(asc(checklistItems.order));
          for (const item of items)
            byId.get(item.cardId)?.checklist.push(item.title);
        }
        if (byId.size) {
          const [groups, values, deps] = await Promise.all([
            db
              .select()
              .from(checklists)
              .where(eq(checklists.boardId, boardId))
              .orderBy(asc(checklists.position)),
            db
              .select()
              .from(cardCustomValues)
              .where(eq(cardCustomValues.boardId, boardId)),
            db
              .select()
              .from(cardDependencies)
              .where(eq(cardDependencies.boardId, boardId)),
          ]);
          const itemsAll = await db
            .select()
            .from(checklistItems)
            .where(eq(checklistItems.boardId, boardId))
            .orderBy(asc(checklistItems.order));
          for (const group of groups) {
            const card = byId.get(group.cardId);
            if (card)
              card.checklists.push({
                title: group.title,
                items: itemsAll
                  .filter((i) => i.checklistId === group.id)
                  .map((i) => i.title),
              });
          }
          // Flat checklist is represented by groups when present; avoid duplicates.
          for (const card of byId.values())
            if (card.checklists.length) card.checklist = [];
          const fieldName = new Map(fields.map((f) => [f.id, f.name]));
          for (const v of values) {
            const card = byId.get(v.cardId);
            const name = fieldName.get(v.fieldId);
            if (card && name) card.customValues[name] = v.value;
          }
          const titleById = new Map(
            [...byId.entries()].map(([id, c]) => [id, c.title]),
          );
          for (const d of deps) {
            const card = byId.get(d.cardId);
            const title = titleById.get(d.dependsOnCardId);
            if (card && title) card.blockedByTitles.push(title);
          }
        }
        sampleCards.push(...byId.values());
      }
      const automations = rules.flatMap((rule) => {
        const trigger =
          rule.trigger.type === "card.entered_column"
            ? columnName.has(rule.trigger.columnId)
              ? {
                  type: "card.entered_column" as const,
                  column: columnName.get(rule.trigger.columnId) as string,
                }
              : null
            : rule.trigger.type === "checklist.completed" ||
                rule.trigger.type === "checklist.reopened" ||
                rule.trigger.type === "card.due_soon" ||
                rule.trigger.type === "card.due_overdue"
              ? { type: rule.trigger.type }
              : null;
        if (!trigger) return [];
        const action =
          rule.action.type === "move"
            ? columnName.has(rule.action.columnId)
              ? {
                  type: "move" as const,
                  column: columnName.get(rule.action.columnId) as string,
                  position: rule.action.position,
                }
              : null
            : rule.action.type === "add_label"
              ? labelName.has(rule.action.labelId)
                ? {
                    type: "add_label" as const,
                    label: labelName.get(rule.action.labelId) as string,
                  }
                : null
              : rule.action.type === "archive"
                ? { type: "archive" as const }
                : null;
        if (!action) return [];
        return [
          {
            trigger,
            conditions: {
              column: rule.conditions.columnId
                ? (columnName.get(rule.conditions.columnId) ?? null)
                : null,
              label: rule.conditions.labelId
                ? (labelName.get(rule.conditions.labelId) ?? null)
                : null,
            },
            action,
          },
        ];
      });
      let payload;
      try {
        payload = userTemplatePayloadSchema.parse({
          format: "flowboard-template/v1",
          kind: "board",
          name: parsed.name,
          description: parsed.description,
          board: {
            name: parsed.name.slice(0, 60),
            description: (parsed.description || parsed.name).slice(0, 160),
            columns: boardColumns.map((c) => ({
              name: c.name,
              wipLimit: c.wipLimit,
            })),
            labels: labels.map((l) => ({ name: l.name, color: l.color })),
            customFields: fields.map((f) => ({
              name: f.name,
              type: f.type,
              options: f.options,
            })),
            sampleCards,
            automations,
          },
        });
      } catch {
        // A board too big for a template (columns/labels/cards over
        // the template ceilings) is a client error with a clear
        // message, never a 500.
        throw badRequest(
          "This board is too large to save as a template (at most 24 columns, 32 labels and 200 cards). Trim it or save without cards.",
        );
      }
      const row = await insertTemplateCapped(user, {
        ownerId: user,
        boardId: parsed.scope === "board" ? boardId : null,
        scope: parsed.scope,
        kind: "board",
        name: parsed.name,
        description: parsed.description,
        payload: payload as unknown as Record<string, unknown>,
      });
      return reply.code(201).send(row);
    },
  );

  app.get(
    "/templates/:templateId/export",
    authenticate,
    async (request, reply) => {
      const { templateId } = request.params as { templateId: string };
      const row = await visibleTemplate(userId(request), templateId);
      reply.header(
        "content-disposition",
        `attachment; filename="${row.name.replace(/[^a-z0-9-_]+/gi, "-")}.flowboard-template.json"`,
      );
      return row.payload;
    },
  );

  app.delete("/templates/:templateId", authenticate, async (request, reply) => {
    const { templateId } = request.params as { templateId: string };
    const user = userId(request);
    const [deleted] = await db
      .delete(userTemplates)
      .where(
        and(eq(userTemplates.id, templateId), eq(userTemplates.ownerId, user)),
      )
      .returning();
    if (!deleted) throw notFound("Template not found");
    return reply.code(204).send();
  });

  app.post(
    "/templates/:templateId/create-board",
    authenticate,
    async (request, reply) => {
      const { templateId } = request.params as { templateId: string };
      const user = userId(request);
      const row = await visibleTemplate(user, templateId);
      const payload = userTemplatePayloadSchema.parse(row.payload);
      if (payload.kind !== "board" || !payload.board)
        throw badRequest("Not a board template");
      const parsed = parseBody(
        z.object({
          name: z.string().trim().min(1).max(100).optional(),
          includeCards: z.boolean().default(true),
        }),
        request.body ?? {},
        "Invalid board",
      );
      const template: BoardTemplate = {
        id: "simple-kanban",
        version: 1,
        suggestedBoardName: payload.name,
        accent: "#176c52",
        ...payload.board,
      };
      const board = await createBoardForUser(user, {
        name: parsed.name ?? payload.name,
        templateOverride: template,
        includeSampleCards: parsed.includeCards,
      });
      return reply.code(201).send(board);
    },
  );
}
