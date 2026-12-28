import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { buildApp } from "@api/app";
import { db } from "@api/platform/db/index";
import {
  boardActivity,
  boardAutomations,
  cards,
  checklistItems,
  columns,
} from "@api/platform/db/schema";
import {
  DEMO_AUTOMATIONS,
  DEMO_CARDS,
  DEMO_COLUMNS,
  seedDemoSprint,
} from "@api/modules/demo/seed";
import { runAutomations } from "@api/modules/automations/service";

const suite = process.env.DATABASE_URL ? describe : describe.skip;

interface RuleBody {
  id: string;
  boardId: string;
  trigger: { type: string; columnId?: string };
  conditions: { columnId: string | null; labelId: string | null };
  action: {
    type: string;
    columnId?: string;
    userId?: string;
    labelId?: string;
  };
  enabled: boolean;
  disabledReason: string | null;
}
interface CardBody {
  id: string;
  columnId: string;
  title: string;
  version: number;
  assigneeId: string | null;
  labels: string[];
  archivedAt: string | null;
  automations?: Array<{ ruleId: string; message: string }>;
}
interface BoardBody {
  id: string;
  realtimeSeq: number;
  columns: Array<{ id: string; name: string; cards: CardBody[] }>;
}

suite("board automations (phase 3f)", () => {
  let app: FastifyInstance;
  let owner: User;
  let editor: User;
  let viewer: User;
  let outsider: User;

  beforeAll(async () => {
    app = await buildApp();
    owner = await register("Automation Owner");
    editor = await register("Automation Editor");
    viewer = await register("Automation Viewer");
    outsider = await register("Automation Outsider");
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
        email: `automations-${crypto.randomUUID()}@flowboard.dev`,
        password: "safe-test-password",
        displayName,
      },
    });
    expect(response.statusCode).toBe(201);
    const body = response.json() as { id: string; email: string };
    return { ...body, cookie: cookieHeader(response.headers) };
  }
  type User = Awaited<ReturnType<typeof register>>;

  async function invite(
    boardId: string,
    guest: User,
    role: "editor" | "viewer",
  ) {
    const response = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/invites`,
      headers: { cookie: owner.cookie },
      payload: { email: guest.email, role },
    });
    expect(response.statusCode).toBe(201);
    const token = (response.json() as { inviteUrl: string }).inviteUrl.split(
      "/invite/",
    )[1];
    const accepted = await app.inject({
      method: "POST",
      url: `/invites/${token}/accept`,
      headers: { cookie: guest.cookie },
      payload: {},
    });
    expect(accepted.statusCode).toBe(200);
  }

  /** Blank board with owner/editor/viewer, columns A/B/C and two labels. */
  async function setupBoard() {
    const boardResponse = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie: owner.cookie },
      payload: { name: "Automations board" },
    });
    const boardId = (boardResponse.json() as { id: string }).id;
    await invite(boardId, editor, "editor");
    await invite(boardId, viewer, "viewer");
    const columnIds: Record<string, string> = {};
    for (const name of ["A", "B", "C"]) {
      const column = await app.inject({
        method: "POST",
        url: `/boards/${boardId}/columns`,
        headers: { cookie: owner.cookie },
        payload: { name },
      });
      columnIds[name] = (column.json() as { id: string }).id;
    }
    const labelIds: Record<string, string> = {};
    for (const [name, color] of [
      ["Bug", "#d64545"],
      ["Urgent", "#ea580c"],
    ] as const) {
      const label = await app.inject({
        method: "POST",
        url: `/boards/${boardId}/labels`,
        headers: { cookie: owner.cookie },
        payload: { name, color },
      });
      labelIds[name] = (label.json() as { id: string }).id;
    }
    return { boardId, columnIds, labelIds };
  }

  async function createRule(
    user: User,
    boardId: string,
    payload: Record<string, unknown>,
  ) {
    return app.inject({
      method: "POST",
      url: `/boards/${boardId}/automations`,
      headers: { cookie: user.cookie },
      payload,
    });
  }

  async function listRules(user: User, boardId: string) {
    const response = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/automations`,
      headers: { cookie: user.cookie },
    });
    expect(response.statusCode).toBe(200);
    return response.json() as RuleBody[];
  }

  async function createCard(
    boardId: string,
    columnId: string,
    title = "Automated card",
    labels: string[] = [],
  ) {
    const response = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie: owner.cookie },
      payload: { title, columnId, labels },
    });
    expect(response.statusCode).toBe(201);
    return response.json() as CardBody;
  }

  async function getBoard(boardId: string) {
    const response = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie: owner.cookie },
    });
    expect(response.statusCode).toBe(200);
    return response.json() as BoardBody;
  }

  function cardColumn(board: BoardBody, cardId: string): string | null {
    return (
      board.columns.find((column) =>
        column.cards.some((card) => card.id === cardId),
      )?.id ?? null
    );
  }

  async function addChecklist(
    boardId: string,
    cardId: string,
    titles: string[],
  ) {
    const items: Array<{ id: string; version: number }> = [];
    for (const title of titles) {
      const response = await app.inject({
        method: "POST",
        url: `/boards/${boardId}/cards/${cardId}/checklist`,
        headers: { cookie: owner.cookie },
        payload: { title },
      });
      expect(response.statusCode).toBe(201);
      const body = response.json() as {
        item: { id: string; version: number };
      };
      items.push(body.item);
    }
    return items;
  }

  async function toggleItem(
    boardId: string,
    cardId: string,
    item: { id: string; version: number },
    done: boolean,
  ) {
    return app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/cards/${cardId}/checklist/${item.id}`,
      headers: { cookie: owner.cookie },
      payload: { done, version: item.version },
    });
  }

  async function activity(boardId: string) {
    const response = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/activity?limit=100`,
      headers: { cookie: owner.cookie },
    });
    expect(response.statusCode).toBe(200);
    return (
      response.json() as {
        items: Array<{
          action: string;
          entityType: string;
          seq: number | null;
          metadata: Record<string, unknown>;
        }>;
      }
    ).items;
  }

  it("CRUD with owner/editor write, viewer read, outsider 403", async () => {
    const { boardId, columnIds } = await setupBoard();
    const payload = {
      trigger: { type: "checklist.completed" },
      conditions: { columnId: columnIds.A, labelId: null },
      action: { type: "move", columnId: columnIds.B, position: "bottom" },
    };
    const created = await createRule(owner, boardId, payload);
    expect(created.statusCode).toBe(201);
    const rule = created.json() as RuleBody;
    expect(rule.enabled).toBe(true);

    const editorRule = await createRule(editor, boardId, {
      trigger: { type: "card.entered_column", columnId: columnIds.B },
      action: { type: "archive" },
    });
    expect(editorRule.statusCode).toBe(201);

    expect(await listRules(viewer, boardId)).toHaveLength(2);
    expect((await createRule(viewer, boardId, payload)).statusCode).toBe(403);
    const viewerPatch = await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/automations/${rule.id}`,
      headers: { cookie: viewer.cookie },
      payload: { enabled: false },
    });
    expect(viewerPatch.statusCode).toBe(403);
    const viewerDelete = await app.inject({
      method: "DELETE",
      url: `/boards/${boardId}/automations/${rule.id}`,
      headers: { cookie: viewer.cookie },
    });
    expect(viewerDelete.statusCode).toBe(403);

    const outsiderList = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/automations`,
      headers: { cookie: outsider.cookie },
    });
    expect(outsiderList.statusCode).toBe(403);
    expect((await createRule(outsider, boardId, payload)).statusCode).toBe(403);

    // References must resolve on this board.
    const stray = await createRule(owner, boardId, {
      trigger: { type: "checklist.completed" },
      action: { type: "move", columnId: crypto.randomUUID() },
    });
    expect(stray.statusCode).toBe(400);
    const strayAssign = await createRule(owner, boardId, {
      trigger: { type: "checklist.completed" },
      action: { type: "assign", userId: outsider.id },
    });
    expect(strayAssign.statusCode).toBe(400);
    const malformed = await createRule(owner, boardId, {
      trigger: { type: "nope" },
      action: { type: "archive" },
    });
    expect(malformed.statusCode).toBe(400);

    const toggled = await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/automations/${rule.id}`,
      headers: { cookie: editor.cookie },
      payload: { enabled: false },
    });
    expect(toggled.statusCode).toBe(200);
    expect((toggled.json() as RuleBody).enabled).toBe(false);

    const deleted = await app.inject({
      method: "DELETE",
      url: `/boards/${boardId}/automations/${rule.id}`,
      headers: { cookie: owner.cookie },
    });
    expect(deleted.statusCode).toBe(204);
    expect(await listRules(owner, boardId)).toHaveLength(1);

    const actions = (await activity(boardId)).map((entry) => entry.action);
    expect(actions).toContain("automation.created");
    expect(actions).toContain("automation.updated");
    expect(actions).toContain("automation.deleted");
  });

  it("checklist completion moves the card, with toast effects, activity and gapless seq", async () => {
    const { boardId, columnIds } = await setupBoard();
    await createRule(owner, boardId, {
      trigger: { type: "checklist.completed" },
      conditions: { columnId: columnIds.A, labelId: null },
      action: { type: "move", columnId: columnIds.B, position: "bottom" },
    });
    const card = await createCard(boardId, columnIds.A as string);
    const items = await addChecklist(boardId, card.id, ["One", "Two"]);

    const first = await toggleItem(boardId, card.id, items[0] as never, true);
    expect(first.statusCode).toBe(200);
    expect((first.json() as { automations: unknown[] }).automations).toEqual(
      [],
    );
    expect(cardColumn(await getBoard(boardId), card.id)).toBe(columnIds.A);

    const second = await toggleItem(boardId, card.id, items[1] as never, true);
    expect(second.statusCode).toBe(200);
    const effects = (
      second.json() as { automations: Array<{ message: string }> }
    ).automations;
    expect(effects).toHaveLength(1);
    expect(effects[0]?.message).toContain("Automation moved");
    expect(effects[0]?.message).toContain("to B");

    const board = await getBoard(boardId);
    expect(cardColumn(board, card.id)).toBe(columnIds.B);

    const entries = await activity(boardId);
    const moved = entries.find((entry) => entry.action === "automation.moved");
    const completed = entries.find(
      (entry) => entry.action === "checklist.completed",
    );
    expect(moved?.entityType).toBe("automation");
    expect(String(moved?.metadata.rule)).toContain("checklist is completed");
    expect(moved?.metadata.cardId).toBe(card.id);
    // checklist.updated, activity, card.moved, activity: consecutive.
    expect(moved?.seq).toBe((completed?.seq ?? 0) + 2);
    expect(board.realtimeSeq).toBe(moved?.seq);

    // Condition column no longer matches: reopening + completing in B
    // does not move it again.
    const reopened = await toggleItem(
      boardId,
      card.id,
      { id: (items[1] as { id: string }).id, version: 2 },
      false,
    );
    expect(reopened.statusCode).toBe(200);
    const recompleted = await toggleItem(
      boardId,
      card.id,
      { id: (items[1] as { id: string }).id, version: 3 },
      true,
    );
    expect(
      (recompleted.json() as { automations: unknown[] }).automations,
    ).toEqual([]);
    expect(cardColumn(await getBoard(boardId), card.id)).toBe(columnIds.B);
  });

  it("entered-column, label condition, assign, add-label, archive and reopened triggers", async () => {
    const { boardId, columnIds, labelIds } = await setupBoard();
    // Entering B with the Urgent label assigns the editor.
    await createRule(owner, boardId, {
      trigger: { type: "card.entered_column", columnId: columnIds.B },
      conditions: { columnId: null, labelId: labelIds.Urgent },
      action: { type: "assign", userId: editor.id },
    });
    // Entering C adds the Bug label.
    await createRule(owner, boardId, {
      trigger: { type: "card.entered_column", columnId: columnIds.C },
      action: { type: "add_label", labelId: labelIds.Bug },
    });
    // Reopening a checklist in B moves the card back to A.
    await createRule(owner, boardId, {
      trigger: { type: "checklist.reopened" },
      conditions: { columnId: columnIds.B, labelId: null },
      action: { type: "move", columnId: columnIds.A, position: "top" },
    });

    const urgent = await createCard(
      boardId,
      columnIds.B as string,
      "Urgent one",
      ["Urgent"],
    );
    expect(urgent.assigneeId).toBe(editor.id);
    expect(urgent.automations).toHaveLength(1);

    const plain = await createCard(boardId, columnIds.B as string, "Plain one");
    expect(plain.assigneeId).toBeNull();
    expect(plain.automations).toEqual([]);

    const labelled = await createCard(
      boardId,
      columnIds.C as string,
      "To label",
    );
    expect(labelled.labels).toContain("Bug");
    expect(labelled.automations?.[0]?.message).toContain("Bug label");

    // Reopened: complete a checklist in B (no rule), then reopen it.
    const items = await addChecklist(boardId, plain.id, ["Only"]);
    await toggleItem(boardId, plain.id, items[0] as never, true);
    expect(cardColumn(await getBoard(boardId), plain.id)).toBe(columnIds.B);
    const reopened = await toggleItem(
      boardId,
      plain.id,
      { id: (items[0] as { id: string }).id, version: 2 },
      false,
    );
    expect(
      (reopened.json() as { automations: unknown[] }).automations,
    ).toHaveLength(1);
    expect(cardColumn(await getBoard(boardId), plain.id)).toBe(columnIds.A);

    // Archive action on entry.
    const { boardId: board2, columnIds: columns2 } = await setupBoard();
    await createRule(owner, board2, {
      trigger: { type: "card.entered_column", columnId: columns2.C },
      action: { type: "archive" },
    });
    const archived = await createCard(
      board2,
      columns2.C as string,
      "Archive me",
    );
    expect(archived.archivedAt).not.toBeNull();
    expect(cardColumn(await getBoard(board2), archived.id)).toBeNull();
    const trash = await app.inject({
      method: "GET",
      url: `/boards/${board2}/archived`,
      headers: { cookie: owner.cookie },
    });
    expect(
      (trash.json() as { cards: Array<{ id: string }> }).cards.map(
        (entry) => entry.id,
      ),
    ).toContain(archived.id);
  });

  it("anti-loop: ping-pong rules stop, chains cap at five actions", async () => {
    const { boardId, columnIds } = await setupBoard();
    await createRule(owner, boardId, {
      trigger: { type: "card.entered_column", columnId: columnIds.B },
      action: { type: "move", columnId: columnIds.C, position: "bottom" },
    });
    await createRule(owner, boardId, {
      trigger: { type: "card.entered_column", columnId: columnIds.C },
      action: { type: "move", columnId: columnIds.B, position: "bottom" },
    });
    const card = await createCard(boardId, columnIds.A as string, "Ping pong");
    const moved = await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/cards/${card.id}/move`,
      headers: { cookie: owner.cookie },
      payload: { columnId: columnIds.B, version: card.version },
    });
    expect(moved.statusCode).toBe(200);
    const body = moved.json() as CardBody;
    // B -> C -> B, then the first rule has already fired: it stops.
    expect(body.automations).toHaveLength(2);
    expect(cardColumn(await getBoard(boardId), card.id)).toBe(columnIds.B);

    // Chain cap: 8 columns, 7 entered->next rules, only 5 actions run.
    const chain = await setupBoard();
    const extra: string[] = [];
    for (const name of ["D", "E", "F", "G", "H"]) {
      const column = await app.inject({
        method: "POST",
        url: `/boards/${chain.boardId}/columns`,
        headers: { cookie: owner.cookie },
        payload: { name },
      });
      extra.push((column.json() as { id: string }).id);
    }
    const chainColumns = [
      chain.columnIds.A,
      chain.columnIds.B,
      chain.columnIds.C,
      ...extra,
    ] as string[];
    for (let index = 1; index < chainColumns.length; index += 1)
      await createRule(owner, chain.boardId, {
        trigger: {
          type: "card.entered_column",
          columnId: chainColumns[index],
        },
        action: {
          type: "move",
          columnId: chainColumns[index + 1] ?? chainColumns[index],
          position: "bottom",
        },
      });
    const runner = await createCard(
      chain.boardId,
      chainColumns[0] as string,
      "Runner",
    );
    const run = await app.inject({
      method: "PATCH",
      url: `/boards/${chain.boardId}/cards/${runner.id}/move`,
      headers: { cookie: owner.cookie },
      payload: { columnId: chainColumns[1], version: runner.version },
    });
    expect(run.statusCode).toBe(200);
    expect((run.json() as CardBody).automations).toHaveLength(5);
    expect(cardColumn(await getBoard(chain.boardId), runner.id)).toBe(
      chainColumns[6],
    );
  });

  it("broken destination disables the rule with a reason, original mutation succeeds", async () => {
    const { boardId, columnIds, labelIds } = await setupBoard();
    const created = await createRule(owner, boardId, {
      trigger: { type: "checklist.completed" },
      conditions: { columnId: columnIds.A, labelId: null },
      action: { type: "move", columnId: columnIds.B, position: "bottom" },
    });
    const ruleId = (created.json() as RuleBody).id;
    const labelRule = await createRule(owner, boardId, {
      trigger: { type: "card.entered_column", columnId: columnIds.C },
      action: { type: "add_label", labelId: labelIds.Bug },
    });
    const labelRuleId = (labelRule.json() as RuleBody).id;

    // Archive the destination column, delete the label.
    const archivedColumn = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/columns/${columnIds.B}/archive`,
      headers: { cookie: owner.cookie },
      payload: {},
    });
    expect(archivedColumn.statusCode).toBe(200);
    const deletedLabel = await app.inject({
      method: "DELETE",
      url: `/boards/${boardId}/labels/${labelIds.Bug}`,
      headers: { cookie: owner.cookie },
    });
    expect(deletedLabel.statusCode).toBeLessThan(300);

    const card = await createCard(boardId, columnIds.A as string, "Stays put");
    const items = await addChecklist(boardId, card.id, ["Only"]);
    const toggled = await toggleItem(boardId, card.id, items[0] as never, true);
    expect(toggled.statusCode).toBe(200);
    expect(cardColumn(await getBoard(boardId), card.id)).toBe(columnIds.A);

    const rules = await listRules(owner, boardId);
    const moveRule = rules.find((rule) => rule.id === ruleId);
    expect(moveRule?.enabled).toBe(false);
    expect(moveRule?.disabledReason).toContain("archived");
    const deadLabelRule = rules.find((rule) => rule.id === labelRuleId);
    expect(deadLabelRule?.enabled).toBe(false);
    expect(deadLabelRule?.disabledReason).toContain("label");

    const actions = (await activity(boardId)).map((entry) => entry.action);
    expect(actions).toContain("automation.disabled");

    // Switching a broken rule back on is refused until it is fixed.
    const reenable = await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/automations/${ruleId}`,
      headers: { cookie: owner.cookie },
      payload: { enabled: true },
    });
    expect(reenable.statusCode).toBe(400);
  });

  it("execution is transactional: a rollback leaves no card move or activity", async () => {
    const { boardId, columnIds } = await setupBoard();
    await createRule(owner, boardId, {
      trigger: { type: "checklist.completed" },
      conditions: { columnId: columnIds.A, labelId: null },
      action: { type: "move", columnId: columnIds.B, position: "bottom" },
    });
    const card = await createCard(boardId, columnIds.A as string, "Rollback");
    await expect(
      db.transaction(async (tx) => {
        const run = await runAutomations(tx, {
          boardId,
          actorId: owner.id,
          cardId: card.id,
          event: { type: "checklist.completed" },
        });
        expect(run.effects).toHaveLength(1);
        throw new Error("force rollback");
      }),
    ).rejects.toThrow("force rollback");
    expect(cardColumn(await getBoard(boardId), card.id)).toBe(columnIds.A);
    const [movedEntries] = await db
      .select({ id: boardActivity.id })
      .from(boardActivity)
      .where(
        and(
          eq(boardActivity.boardId, boardId),
          eq(boardActivity.action, "automation.moved"),
        ),
      );
    expect(movedEntries).toBeUndefined();
  });

  it("per-board cap refuses the 26th rule", async () => {
    const { boardId, columnIds } = await setupBoard();
    await db.insert(boardAutomations).values(
      Array.from({ length: 25 }, (_, index) => ({
        boardId,
        trigger: { type: "checklist.completed" as const },
        conditions: { columnId: null, labelId: null },
        action: { type: "archive" as const },
        enabled: false,
        position: (index + 1) * 1024,
        createdBy: owner.id,
      })),
    );
    const refused = await createRule(owner, boardId, {
      trigger: { type: "card.entered_column", columnId: columnIds.B },
      action: { type: "archive" },
    });
    expect(refused.statusCode).toBe(400);
  });

  it("templates seed their rules; sprint checklist completion really moves", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie: owner.cookie },
      payload: { name: "Sprint from template", templateId: "software-sprint" },
    });
    expect(created.statusCode).toBe(201);
    const boardId = (created.json() as { id: string }).id;
    const rules = await listRules(owner, boardId);
    expect(rules).toHaveLength(4);
    expect(rules.every((rule) => rule.enabled)).toBe(true);

    const board = await getBoard(boardId);
    const inProgress = board.columns.find(
      (column) => column.name === "In progress",
    );
    const inReview = board.columns.find(
      (column) => column.name === "In review",
    );
    const card = await createCard(
      boardId,
      inProgress?.id as string,
      "Template card",
    );
    const items = await addChecklist(boardId, card.id, ["Ship it"]);
    const toggled = await toggleItem(boardId, card.id, items[0] as never, true);
    expect(
      (toggled.json() as { automations: unknown[] }).automations,
    ).toHaveLength(1);
    expect(cardColumn(await getBoard(boardId), card.id)).toBe(inReview?.id);

    // The way back is its own rule: reopening in In review returns
    // the card to In progress, exactly one effect, no ping-pong.
    const reopened = await toggleItem(
      boardId,
      card.id,
      { id: (items[0] as { id: string }).id, version: 2 },
      false,
    );
    expect(
      (reopened.json() as { automations: unknown[] }).automations,
    ).toHaveLength(1);
    expect(cardColumn(await getBoard(boardId), card.id)).toBe(inProgress?.id);

    // Repeat the round trip: forward once, back once, never a loop.
    const again = await toggleItem(
      boardId,
      card.id,
      { id: (items[0] as { id: string }).id, version: 3 },
      true,
    );
    expect(
      (again.json() as { automations: unknown[] }).automations,
    ).toHaveLength(1);
    expect(cardColumn(await getBoard(boardId), card.id)).toBe(inReview?.id);
    const backAgain = await toggleItem(
      boardId,
      card.id,
      { id: (items[0] as { id: string }).id, version: 4 },
      false,
    );
    expect(
      (backAgain.json() as { automations: unknown[] }).automations,
    ).toHaveLength(1);
    expect(cardColumn(await getBoard(boardId), card.id)).toBe(inProgress?.id);

    // QA gate round trip: completed QA -> Done, reopened Done -> QA.
    const boardAfter = await getBoard(boardId);
    const qa = boardAfter.columns.find((column) => column.name === "QA");
    const done = boardAfter.columns.find((column) => column.name === "Done");
    const qaCard = await createCard(boardId, qa?.id as string, "QA card");
    const qaItems = await addChecklist(boardId, qaCard.id, ["Verify"]);
    const qaDone = await toggleItem(
      boardId,
      qaCard.id,
      qaItems[0] as never,
      true,
    );
    expect(
      (qaDone.json() as { automations: unknown[] }).automations,
    ).toHaveLength(1);
    expect(cardColumn(await getBoard(boardId), qaCard.id)).toBe(done?.id);
    const qaBack = await toggleItem(
      boardId,
      qaCard.id,
      { id: (qaItems[0] as { id: string }).id, version: 2 },
      false,
    );
    expect(
      (qaBack.json() as { automations: unknown[] }).automations,
    ).toHaveLength(1);
    expect(cardColumn(await getBoard(boardId), qaCard.id)).toBe(qa?.id);

    const kanban = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie: owner.cookie },
      payload: { name: "Kanban from template", templateId: "simple-kanban" },
    });
    const kanbanId = (kanban.json() as { id: string }).id;
    expect(await listRules(owner, kanbanId)).toHaveLength(2);
  });

  it("demo seed: canonical rules, visitor rules untouched, pristine restore", async () => {
    const first = await seedDemoSprint({
      demoPassword: "flowboard-demo-password",
    });
    const canonical = await db
      .select()
      .from(boardAutomations)
      .where(eq(boardAutomations.boardId, first.boardId));
    const canonicalIds = DEMO_AUTOMATIONS.map((rule) => rule.id);
    for (const expected of DEMO_AUTOMATIONS) {
      const rule = canonical.find((entry) => entry.id === expected.id);
      expect(rule?.enabled).toBe(true);
      expect(rule?.trigger).toEqual({ type: expected.trigger });
    }
    expect(canonicalIds).toHaveLength(4);
    expect(first.automations).toBeGreaterThanOrEqual(4);

    // A visitor rule and a switched-off canonical rule; presence card
    // moved by its automation and its checklist completed.
    const [visitorRule] = await db
      .insert(boardAutomations)
      .values({
        boardId: first.boardId,
        trigger: { type: "checklist.reopened" },
        conditions: { columnId: null, labelId: null },
        action: { type: "archive" },
        enabled: true,
        position: 999_999,
      })
      .returning();
    await db
      .update(boardAutomations)
      .set({ enabled: false })
      .where(eq(boardAutomations.id, canonicalIds[0] as string));
    const presence = DEMO_CARDS.find((card) =>
      card.title.includes("presence avatars"),
    );
    if (!presence) throw new Error("presence card missing");
    const inReview = DEMO_COLUMNS.find((column) => column.key === "in-review");
    const inProgress = DEMO_COLUMNS.find(
      (column) => column.key === "in-progress",
    );
    await db
      .update(cards)
      .set({ columnId: inReview?.id as string })
      .where(eq(cards.id, presence.id));
    await db
      .update(checklistItems)
      .set({ done: true })
      .where(eq(checklistItems.cardId, presence.id));

    const second = await seedDemoSprint({
      demoPassword: "flowboard-demo-password",
    });
    expect(second.boardId).toBe(first.boardId);
    const after = await db
      .select()
      .from(boardAutomations)
      .where(eq(boardAutomations.boardId, first.boardId));
    // Canonical restored + on; visitor rule exactly as left.
    expect(after.find((rule) => rule.id === canonicalIds[0])?.enabled).toBe(
      true,
    );
    const visitorAfter = after.find((rule) => rule.id === visitorRule?.id);
    expect(visitorAfter?.enabled).toBe(true);
    expect(visitorAfter?.action).toEqual({ type: "archive" });

    // Presence card is pristine again: In progress, checklist 2/3.
    const [presenceAfter] = await db
      .select({ columnId: cards.columnId })
      .from(cards)
      .where(eq(cards.id, presence.id));
    expect(presenceAfter?.columnId).toBe(inProgress?.id);
    const items = await db
      .select()
      .from(checklistItems)
      .where(eq(checklistItems.cardId, presence.id));
    expect(items.filter((item) => item.done)).toHaveLength(2);
    expect(items).toHaveLength(3);

    // Isolation: canonical rules exist only on the demo board.
    const stray = await db
      .select({ boardId: boardAutomations.boardId })
      .from(boardAutomations)
      .where(eq(boardAutomations.id, canonicalIds[0] as string));
    expect(stray).toEqual([{ boardId: first.boardId }]);
    const [demoColumn] = await db
      .select({ boardId: columns.boardId })
      .from(columns)
      .where(eq(columns.id, inProgress?.id as string));
    expect(demoColumn?.boardId).toBe(first.boardId);

    // Clean the visitor rule so later suites see the canonical demo.
    await db
      .delete(boardAutomations)
      .where(eq(boardAutomations.id, visitorRule?.id as string));
  }, 60_000);
});
