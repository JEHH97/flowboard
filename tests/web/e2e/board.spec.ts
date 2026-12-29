import { expect, test, type Page } from "@playwright/test";

const DEMO_BOARD = "Sprint 24 · Plataforma";

async function enterDemo(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: /Try the live demo/ }).click();
  await expect(page.getByRole("heading", { name: DEMO_BOARD })).toBeVisible({
    timeout: 30000,
  });
}

/**
 * Realtime sync is proven inside one demo sandbox: the second
 * context shares the first context's session cookies (same device),
 * because separate demo entries are isolated sandboxes by design.
 */
async function enterSameDemo(page: Page, second: Page) {
  const cookies = await page.context().cookies("http://localhost:3001");
  await second.context().addCookies(cookies);
  await second.goto("/");
  await expect(second.getByRole("heading", { name: DEMO_BOARD })).toBeVisible({
    timeout: 30000,
  });
}

/** Permanent deletion only happens from the trash: archive, then delete. */
async function purge(
  page: Page,
  boardId: string,
  cookieHeader: string,
  kind: "cards" | "columns",
  id: string,
) {
  await page.request.post(
    `http://localhost:3001/api/boards/${boardId}/${kind}/${id}/archive`,
    { headers: { cookie: cookieHeader }, data: {} },
  );
  await page.request.delete(
    `http://localhost:3001/api/boards/${boardId}/${kind}/${id}`,
    { headers: { cookie: cookieHeader } },
  );
}

test("demo, ghost column, composer, sync, filters, archive undo, themes", async ({
  browser,
  page,
}) => {
  const second = await browser.newPage();
  const cardTitle = "Review the onboarding flow";
  const columnName = "E2E Review";

  await enterDemo(page);
  await enterSameDemo(page, second);
  await expect(page.locator(".live-status.online")).toBeVisible({
    timeout: 15000,
  });
  await expect(second.locator(".live-status.online")).toBeVisible({
    timeout: 15000,
  });
  await expect(page.locator('[aria-label^="Active viewers"]')).toHaveAttribute(
    "aria-label",
    /Flowboard Demo/,
  );

  // Clean leftovers from earlier runs through the API.
  const cookies = await page.context().cookies("http://localhost:3001");
  const cookieHeader = cookies
    .map(({ name, value }) => `${name}=${value}`)
    .join("; ");
  const boards = (await (
    await page.request.get("http://localhost:3001/api/boards", {
      headers: { cookie: cookieHeader },
    })
  ).json()) as Array<{ id: string; name: string }>;
  const demoBoard = boards.find((board) => board.name === DEMO_BOARD);
  if (!demoBoard) throw new Error("Seed board was not available");
  const boardData = (await (
    await page.request.get(`http://localhost:3001/api/boards/${demoBoard.id}`, {
      headers: { cookie: cookieHeader },
    })
  ).json()) as {
    columns: Array<{
      id: string;
      name: string;
      cards: Array<{ id: string; title: string }>;
    }>;
  };
  for (const column of boardData.columns) {
    if (column.name === columnName) {
      await purge(page, demoBoard.id, cookieHeader, "columns", column.id);
      continue;
    }
    for (const card of column.cards) {
      if (
        card.title === cardTitle ||
        card.title.startsWith("Review onboarding ") ||
        card.title === "Launch with confidence"
      ) {
        await purge(page, demoBoard.id, cookieHeader, "cards", card.id);
      }
    }
  }
  const archivedData = (await (
    await page.request.get(
      `http://localhost:3001/api/boards/${demoBoard.id}/archived`,
      { headers: { cookie: cookieHeader } },
    )
  ).json()) as {
    cards: Array<{ id: string; title: string }>;
    columns: Array<{ id: string; name: string }>;
  };
  for (const column of archivedData.columns)
    if (column.name === columnName)
      await purge(page, demoBoard.id, cookieHeader, "columns", column.id);
  for (const card of archivedData.cards)
    if (
      card.title === cardTitle ||
      card.title === "Keyboard probe" ||
      card.title === "Resync probe" ||
      card.title === "Launch with confidence"
    )
      await purge(page, demoBoard.id, cookieHeader, "cards", card.id);
  await page.reload();
  await expect(page.getByRole("heading", { name: DEMO_BOARD })).toBeVisible({
    timeout: 30000,
  });

  // The seeded sprint shows the full process with live stats and dates.
  for (const column of [
    "Backlog",
    "Ready",
    "In progress",
    "In review",
    "QA",
    "Done",
  ])
    await expect(page.getByRole("heading", { name: column })).toBeVisible();
  await expect(page.getByText("22 cards", { exact: true })).toBeVisible();
  await expect(page.getByText("3 due today", { exact: true })).toBeVisible();
  await expect(page.getByText("3 overdue", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Fix drag preview jitter on Safari"),
  ).toBeVisible();
  await expect(page.getByText(/Overdue ·/).first()).toBeVisible();
  await expect(page.getByText("Due today").first()).toBeVisible();
  await expect(page.getByText("Due tomorrow").first()).toBeVisible();

  // Label, assignee and overdue filters find real seeded work.
  // Proposal A: the filter bar lives behind Board menu > View > Filters.
  await page.getByRole("button", { name: "Board menu" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Filters" }).click();
  await page.getByLabel("Filter by label").selectOption("Bug");
  await expect(
    page.getByText("Fix drag preview jitter on Safari"),
  ).toBeVisible();
  await expect(
    page.getByText("Spike: evaluate Redis pub/sub for multi-instance realtime"),
  ).toBeHidden();
  await page.getByRole("button", { name: /Clear/ }).click();

  await page
    .getByLabel("Filter by assignee")
    .selectOption({ label: "Diego Ramírez" });
  await expect(
    page.getByText("Implement saved filters per board"),
  ).toBeVisible();
  await expect(
    page.getByText("Build realtime presence avatars with heartbeat"),
  ).toBeHidden();
  await page.getByRole("button", { name: /Clear/ }).click();

  await page.getByRole("button", { name: "Overdue" }).click();
  await expect(
    page.getByText("Verify invitation expiry and role downgrade"),
  ).toBeVisible();
  await expect(
    page.getByText("Ship design tokens and dark-mode theme swap"),
  ).toBeHidden();
  await page.getByRole("button", { name: /Clear/ }).click();

  // Close the filter bar so docs captures show the clean Proposal A chrome.
  await page.getByRole("button", { name: "Board menu" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Filters" }).click();

  // Docs captures of the pristine seeded sprint, before this test adds its
  // own column/card: light, dark, mobile and a rich seeded card dialog.
  await page.evaluate(() =>
    document.querySelector(".board-scroll")?.scrollTo({ left: 0 }),
  );
  await page.waitForTimeout(400);
  await page.screenshot({
    path: "docs/assets/board-light.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Toggle color theme" })
    .first()
    .click();
  await page.waitForTimeout(800);
  await page.screenshot({
    path: "docs/assets/board-dark.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Toggle color theme" })
    .first()
    .click();
  await page.waitForTimeout(400);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  await page.screenshot({
    path: "docs/assets/board-mobile.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(400);

  // A seeded card shows the full detail surface: description with
  // acceptance criteria, two labels, assignee and due date.
  await page
    .getByRole("button", {
      name: "Open card: Build realtime presence avatars with heartbeat",
    })
    .click();
  await expect(page.getByRole("dialog", { name: "Edit card" })).toBeVisible();
  await expect(page.getByLabel("Card description")).toHaveValue(
    /Acceptance criteria/,
  );
  await expect(page.getByRole("checkbox", { name: "Feature" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Backend" })).toBeChecked();
  await expect(page.getByLabel("Assignee", { exact: true })).toHaveValue(/.+/);
  await page.waitForTimeout(700);
  await page.screenshot({ path: "docs/assets/card-details.png" });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Edit card" })).toBeHidden();

  // Ghost column -> inline composer -> animated new column.
  await page.getByRole("button", { name: "Add a new column" }).click();
  await page.getByLabel("Column name").fill(columnName);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: columnName })).toBeVisible({
    timeout: 15000,
  });
  await expect(second.getByRole("heading", { name: columnName })).toBeVisible({
    timeout: 15000,
  });

  // Inline card composer in the new (empty) column.
  await page.getByRole("button", { name: `Add card to ${columnName}` }).click();
  await page.getByLabel(`New card title in ${columnName}`).fill(cardTitle);
  await page.keyboard.press("Enter");
  await expect(page.getByText(cardTitle)).toBeVisible({ timeout: 15000 });
  await expect(second.getByText(cardTitle)).toBeVisible({ timeout: 15000 });

  // Search filter narrows the board, clearing restores it.
  await page.getByRole("button", { name: "Board menu" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Filters" }).click();
  await page.getByLabel("Search cards").fill("Redis");
  await expect(
    page.getByText("Spike: evaluate Redis pub/sub for multi-instance realtime"),
  ).toBeVisible();
  await expect(page.getByText(cardTitle)).toBeHidden();
  await page.getByLabel("Search cards").fill("onboarding");
  await expect(page.getByText(cardTitle)).toBeVisible();
  await page.getByRole("button", { name: /Clear/ }).click();
  await expect(page.getByLabel("Search cards")).toHaveValue("");

  // Edit the card through its dialog.
  const card = page.getByRole("button", { name: `Open card: ${cardTitle}` });
  await card.click();
  const dialog = page.getByRole("dialog", { name: "Edit card" });
  await expect(dialog).toBeVisible();
  await expect(page.getByLabel("Card title")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await card.click();
  await page.getByLabel("Card title").fill("Launch with confidence");
  await page.getByLabel("Card description").fill("The launch plan is ready.");
  await page
    .getByLabel("Assignee", { exact: true })
    .selectOption({ label: "Flowboard Demo · owner" });
  await page.getByLabel("New label name").fill("Launch");
  await page.getByRole("button", { name: "Create label" }).click();
  await expect(page.getByRole("checkbox", { name: "Launch" })).toBeChecked();
  await page.getByRole("textbox", { name: "Due date" }).fill("2099-12-31");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(second.getByText("Launch with confidence")).toBeVisible({
    timeout: 15000,
  });
  await expect(
    second.locator(".label-chip", { hasText: "Launch" }),
  ).toBeVisible();
  await expect(
    second
      .getByRole("button", { name: "Open card: Launch with confidence" })
      .getByText("Due Dec 31"),
  ).toBeVisible();

  // Archive the column with confirmation, then undo from the toast.
  await page
    .getByRole("button", { name: `Column options for ${columnName}` })
    .click();
  await page.getByRole("menuitem", { name: "Archive column" }).click();
  const confirm = page.getByRole("dialog", {
    name: `Archive “${columnName}”?`,
  });
  await expect(confirm).toBeVisible();
  await expect(confirm.getByText(/1 card/)).toBeVisible();
  await confirm.getByRole("button", { name: "Archive column" }).click();
  await expect(page.getByRole("heading", { name: columnName })).toBeHidden({
    timeout: 15000,
  });
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("heading", { name: columnName })).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByText("Launch with confidence")).toBeVisible();

  await expect(second.getByText("Launch with confidence")).toBeVisible({
    timeout: 15000,
  });

  // Keyboard drag: Space picks the card up, arrows move it, Space drops.
  await second
    .getByRole("button", { name: `Add card to ${columnName}` })
    .click();
  await second
    .getByLabel(`New card title in ${columnName}`)
    .fill("Keyboard probe");
  await second.keyboard.press("Enter");
  await expect(page.getByText("Keyboard probe")).toBeVisible({
    timeout: 15000,
  });
  await page
    .getByRole("button", { name: "Open card: Launch with confidence" })
    .focus();
  await page.keyboard.press("Space");
  await page.waitForTimeout(400);
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(400);
  await page.keyboard.press("Space");
  await expect
    .poll(
      async () =>
        page
          .locator(`section[aria-label="${columnName}"] article`)
          .evaluateAll((nodes) =>
            nodes.map((node) => node.getAttribute("aria-label")),
          ),
      { timeout: 15000 },
    )
    .toEqual([
      "Open card: Keyboard probe",
      "Open card: Launch with confidence",
    ]);

  // Archiving is immediate on the server: the second context sees
  // the card leave live, and Undo restores it for both.
  await page.getByRole("button", { name: "Open card: Keyboard probe" }).click();
  await page.getByRole("button", { name: /Archive card/ }).click();
  await expect(
    page.getByRole("button", { name: "Open card: Keyboard probe" }),
  ).toHaveCount(0);
  await expect(
    second.getByRole("button", { name: "Open card: Keyboard probe" }),
  ).toHaveCount(0, { timeout: 15000 });
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(
    page.getByRole("button", { name: "Open card: Keyboard probe" }),
  ).toBeVisible({ timeout: 15000 });
  await expect(
    second.getByRole("button", { name: "Open card: Keyboard probe" }),
  ).toBeVisible({ timeout: 15000 });

  // Archive again from the card menu, then restore from the trash
  // drawer in the second context; the first sees it return live.
  await page.getByRole("button", { name: "Open card: Keyboard probe" }).hover();
  await page
    .getByRole("button", { name: "Card options for Keyboard probe" })
    .click();
  await page.getByRole("menuitem", { name: "Archive card" }).click();
  await expect(
    second.getByRole("button", { name: "Open card: Keyboard probe" }),
  ).toHaveCount(0, { timeout: 15000 });
  await second.getByRole("button", { name: "Board menu" }).click();
  await second.getByRole("menuitem", { name: "Open archived items" }).click();
  const trash = second.getByRole("dialog", {
    name: `Archived items on ${DEMO_BOARD}`,
  });
  await expect(trash).toBeVisible();
  // The canonical Sprint 23 column waits in the demo trash.
  await expect(trash.getByText("Sprint 23")).toBeVisible({ timeout: 15000 });
  await trash.getByLabel("Search archived items").fill("Keyboard probe");
  await expect(trash.getByText("Keyboard probe")).toBeVisible();
  await trash
    .getByRole("button", { name: "Restore card Keyboard probe" })
    .click();
  await expect(
    page.getByRole("button", { name: "Open card: Keyboard probe" }),
  ).toBeVisible({ timeout: 15000 });
  await expect(trash.getByText("No archived items match")).toBeVisible({
    timeout: 15000,
  });
  await trash.getByLabel("Search archived items").fill("");
  await second.keyboard.press("Escape");
  await expect(trash).toBeHidden();

  // Archive the whole column and restore it from the trash: cards
  // come back exactly as they left, live in both contexts.
  await page
    .getByRole("button", { name: `Column options for ${columnName}` })
    .click();
  await page.getByRole("menuitem", { name: "Archive column" }).click();
  const archiveConfirm = page.getByRole("dialog", {
    name: `Archive “${columnName}”?`,
  });
  await archiveConfirm.getByRole("button", { name: "Archive column" }).click();
  await expect(second.getByRole("heading", { name: columnName })).toBeHidden({
    timeout: 15000,
  });
  await second.getByRole("button", { name: "Board menu" }).click();
  await second.getByRole("menuitem", { name: "Open archived items" }).click();
  await expect(trash).toBeVisible();
  await trash.getByLabel("Search archived items").fill(columnName);
  await trash
    .getByRole("button", { name: `Restore column ${columnName}` })
    .click();
  await expect(page.getByRole("heading", { name: columnName })).toBeVisible({
    timeout: 15000,
  });
  await expect(
    page.getByRole("button", { name: "Open card: Launch with confidence" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Open card: Keyboard probe" }),
  ).toBeVisible();
  await second.keyboard.press("Escape");
  await expect(trash).toBeHidden();

  // Leave the shared demo pristine: remove the e2e column and label.
  const cleanupCookies = await page.context().cookies("http://localhost:3001");
  const cleanupHeader = cleanupCookies
    .map(({ name, value }) => `${name}=${value}`)
    .join("; ");
  const finalBoard = (await (
    await page.request.get(`http://localhost:3001/api/boards/${demoBoard.id}`, {
      headers: { cookie: cleanupHeader },
    })
  ).json()) as {
    columns: Array<{ id: string; name: string }>;
  };
  for (const column of finalBoard.columns) {
    if (column.name === columnName)
      await purge(page, demoBoard.id, cleanupHeader, "columns", column.id);
  }
  const finalLabels = (await (
    await page.request.get(
      `http://localhost:3001/api/boards/${demoBoard.id}/labels`,
      { headers: { cookie: cleanupHeader } },
    )
  ).json()) as Array<{ id: string; name: string }>;
  for (const label of finalLabels) {
    if (label.name === "Launch")
      await page.request.delete(
        `http://localhost:3001/api/boards/${demoBoard.id}/labels/${label.id}`,
        { headers: { cookie: cleanupHeader } },
      );
  }
  await page.reload();
  await expect(page.getByText("22 cards", { exact: true })).toBeVisible({
    timeout: 30000,
  });

  // Real sign-out returns to the auth screen; demo re-enters explicitly.
  await page
    .getByRole("button", { name: /^Account:/ })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(
    page.getByRole("button", { name: /Try the live demo/ }),
  ).toBeVisible({ timeout: 15000 });
  await page.getByRole("button", { name: /Try the live demo/ }).click();
  await expect(page.getByRole("heading", { name: DEMO_BOARD })).toBeVisible({
    timeout: 30000,
  });

  await second.close();
});

test("activity panel updates live across contexts and filters per card", async ({
  browser,
  page,
}) => {
  const second = await browser.newPage();
  const probeTitle = `Activity probe ${Date.now()}`;
  await enterDemo(page);
  await enterSameDemo(page, second);
  await expect(page.locator(".live-status.online")).toBeVisible({
    timeout: 15000,
  });

  // Seeded sprint history is visible in the panel.
  await page.getByRole("button", { name: "Board menu" }).click();
  await page.getByRole("menuitem", { name: "Open board activity" }).click();
  const panel = page.getByRole("dialog", {
    name: `Activity on ${DEMO_BOARD}`,
  });
  await expect(panel).toBeVisible();
  await expect(panel.getByText("Updates live")).toBeVisible();
  await expect(panel.getByText(/moved card/).first()).toBeVisible({
    timeout: 15000,
  });

  // A card created in the second context appears in the open panel
  // without a reload (activity.created over the sequenced stream).
  await second.getByRole("button", { name: "Add card to Backlog" }).click();
  await second.getByLabel("New card title in Backlog").fill(probeTitle);
  await second.keyboard.press("Enter");
  await expect(second.getByText(probeTitle)).toBeVisible({ timeout: 15000 });
  await expect(panel.getByText(probeTitle)).toBeVisible({ timeout: 15000 });
  await expect(panel.getByText(/created card/).first()).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();

  // The card dialog shows only that card's history.
  await page.getByRole("button", { name: `Open card: ${probeTitle}` }).click();
  const dialog = page.getByRole("dialog", { name: "Edit card" });
  await expect(dialog).toBeVisible();
  const cardActivity = dialog.getByLabel("Card activity");
  await expect(cardActivity.getByText(/created card/)).toBeVisible({
    timeout: 15000,
  });
  await expect(cardActivity.getByText(probeTitle)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Clean up the probe card through the API; its activity entry stays
  // as history, which is the point of the log.
  const cookies = await page.context().cookies("http://localhost:3001");
  const cookieHeader = cookies
    .map(({ name, value }) => `${name}=${value}`)
    .join("; ");
  const boards = (await (
    await page.request.get("http://localhost:3001/api/boards", {
      headers: { cookie: cookieHeader },
    })
  ).json()) as Array<{ id: string; name: string }>;
  const demoBoard = boards.find((board) => board.name === DEMO_BOARD);
  if (!demoBoard) throw new Error("Seed board was not available");
  const boardData = (await (
    await page.request.get(`http://localhost:3001/api/boards/${demoBoard.id}`, {
      headers: { cookie: cookieHeader },
    })
  ).json()) as {
    columns: Array<{ cards: Array<{ id: string; title: string }> }>;
  };
  for (const column of boardData.columns)
    for (const card of column.cards)
      if (card.title === probeTitle)
        await purge(page, demoBoard.id, cookieHeader, "cards", card.id);
  await second.close();
});

test("comments with mentions update live across contexts", async ({
  browser,
  page,
}) => {
  const second = await browser.newPage();
  const stamp = Date.now();
  const body = `E2E comment ${stamp}`;
  const editedBody = `E2E comment edited ${stamp}`;
  const cardTitle = "Build realtime presence avatars with heartbeat";

  await enterDemo(page);
  await enterSameDemo(page, second);
  await expect(page.locator(".live-status.online")).toBeVisible({
    timeout: 15000,
  });
  await expect(second.locator(".live-status.online")).toBeVisible({
    timeout: 15000,
  });

  // The seeded conversation is on the card face and in the dialog.
  const cardButton = page.getByRole("button", {
    name: `Open card: ${cardTitle}`,
  });
  await expect(cardButton).toContainText("3");
  await cardButton.click();
  const dialog = page.getByRole("dialog", { name: "Edit card" });
  const comments = dialog.getByLabel("Card comments");
  await expect(comments.getByText("Presence heartbeat is in")).toBeVisible({
    timeout: 15000,
  });
  await expect(comments.getByText("@Ana Torres")).toBeVisible();

  await second.getByRole("button", { name: `Open card: ${cardTitle}` }).click();
  const secondDialog = second.getByRole("dialog", { name: "Edit card" });
  const secondComments = secondDialog.getByLabel("Card comments");
  await expect(
    secondComments.getByText("Presence heartbeat is in"),
  ).toBeVisible({ timeout: 15000 });

  // Compose with @ autocomplete (keyboard pick) and Ctrl+Enter to post.
  const composer = comments.getByLabel("Write a comment");
  await composer.fill(`${body} @May`);
  const option = comments.getByRole("option", { name: /Maya Chen/ });
  await expect(option).toBeVisible({ timeout: 15000 });
  await expect(composer).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Enter");
  await expect(composer).toHaveValue(`${body} @Maya Chen `);
  await page.keyboard.press("Control+Enter");

  // It appears in both open dialogs, mention highlighted, count up.
  await expect(comments.getByText(body)).toBeVisible({ timeout: 15000 });
  await expect(secondComments.getByText(body)).toBeVisible({
    timeout: 15000,
  });
  await expect(secondComments.getByText("@Maya Chen")).toBeVisible();
  await expect(
    secondDialog
      .getByLabel("Card activity")
      .getByText(/Flowboard Demo commented on card/)
      .first(),
  ).toBeVisible({ timeout: 15000 });

  // Card-face count follows in the second context too.
  await second.keyboard.press("Escape");
  await expect(secondDialog).toBeHidden();
  await expect(
    second.getByRole("button", { name: `Open card: ${cardTitle}` }),
  ).toContainText("4");
  await second.getByRole("button", { name: `Open card: ${cardTitle}` }).click();
  await expect(secondComments.getByText(body)).toBeVisible({
    timeout: 15000,
  });

  // Edit own comment; the other dialog sees the edit and its mark.
  await comments
    .getByRole("button", { name: "Edit comment by Flowboard Demo" })
    .last()
    .click();
  const editor = comments.getByLabel("Edit comment");
  await editor.fill(editedBody);
  await comments.getByRole("button", { name: "Save comment" }).click();
  await expect(secondComments.getByText(editedBody)).toBeVisible({
    timeout: 15000,
  });
  await expect(
    secondComments.getByText("edited", { exact: true }),
  ).toBeVisible();

  // Delete with inline confirmation; both dialogs and the face settle
  // back to the seeded conversation, leaving the demo pristine.
  await comments
    .getByRole("button", { name: "Delete comment by Flowboard Demo" })
    .last()
    .click();
  await expect(comments.getByText("Delete this comment?")).toBeVisible();
  await comments
    .getByRole("button", { name: "Delete comment", exact: true })
    .click();
  await expect(comments.getByText(editedBody)).toBeHidden({
    timeout: 15000,
  });
  await expect(secondComments.getByText(editedBody)).toBeHidden({
    timeout: 15000,
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(cardButton).toContainText("3");

  await second.close();
});

test("checklists update live across contexts with chained adds and reorder", async ({
  browser,
  page,
}) => {
  const second = await browser.newPage();
  const stamp = Date.now();
  const firstItem = `E2E checklist first ${stamp}`;
  const secondItem = `E2E checklist second ${stamp}`;
  const seededTitle = "Build realtime presence avatars with heartbeat";
  const emptyTitle = "Fix drag preview jitter on Safari";

  await enterDemo(page);
  await enterSameDemo(page, second);
  await expect(page.locator(".live-status.online")).toBeVisible({
    timeout: 15000,
  });
  await expect(second.locator(".live-status.online")).toBeVisible({
    timeout: 15000,
  });

  // Seeded progress is on the card face before opening anything.
  const seededCard = page.getByRole("button", {
    name: `Open card: ${seededTitle}`,
  });
  await expect(seededCard).toContainText("2/3");
  await seededCard.click();
  const dialog = page.getByRole("dialog", { name: "Edit card" });
  const checklist = dialog.getByLabel("Card checklist");
  await expect(checklist.getByText("2/3")).toBeVisible({ timeout: 15000 });
  await expect(
    checklist.getByRole("checkbox", {
      name: /Second client sees the avatar/,
    }),
  ).toBeChecked();

  await second
    .getByRole("button", { name: `Open card: ${seededTitle}` })
    .click();
  const secondDialog = second.getByRole("dialog", { name: "Edit card" });
  const secondChecklist = secondDialog.getByLabel("Card checklist");
  await expect(secondChecklist.getByText("2/3")).toBeVisible({
    timeout: 15000,
  });

  // Ticking the last item completes the other dialog and face live.
  await checklist
    .getByRole("checkbox", {
      name: /Mark checklist item as done: Presence never leaks/,
    })
    .click();
  await expect(secondChecklist.getByText("3/3")).toBeVisible({
    timeout: 15000,
  });
  await expect(secondChecklist.getByText("All done")).toBeVisible();
  await expect(
    secondDialog
      .getByLabel("Card activity")
      .getByText(/completed checklist item/)
      .first(),
  ).toBeVisible({ timeout: 15000 });
  await second.keyboard.press("Escape");
  await expect(secondDialog).toBeHidden();
  await expect(
    second.getByRole("button", { name: `Open card: ${seededTitle}` }),
  ).toContainText("3/3");

  // Restore the seeded state from the first dialog.
  await checklist
    .getByRole("checkbox", {
      name: /Mark checklist item as not done: Presence never leaks/,
    })
    .click();
  await expect(checklist.getByText("2/3")).toBeVisible({ timeout: 15000 });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(seededCard).toContainText("2/3");

  // Chained Enter adds on a card with an empty checklist.
  await page.getByRole("button", { name: `Open card: ${emptyTitle}` }).click();
  const emptyChecklist = dialog.getByLabel("Card checklist");
  await expect(emptyChecklist.getByText("No checklist yet")).toBeVisible({
    timeout: 15000,
  });
  await second
    .getByRole("button", { name: `Open card: ${emptyTitle}` })
    .click();
  const secondEmptyChecklist = secondDialog.getByLabel("Card checklist");
  await expect(secondEmptyChecklist.getByText("No checklist yet")).toBeVisible({
    timeout: 15000,
  });

  const composer = emptyChecklist.getByLabel("Add a checklist item");
  await composer.fill(firstItem);
  await page.keyboard.press("Enter");
  await expect(composer).toHaveValue("");
  await expect(composer).toBeFocused();
  await composer.fill(secondItem);
  await page.keyboard.press("Enter");
  await expect(emptyChecklist.getByText(firstItem)).toBeVisible({
    timeout: 15000,
  });
  await expect(secondEmptyChecklist.getByText(firstItem)).toBeVisible({
    timeout: 15000,
  });
  await expect(secondEmptyChecklist.getByText(secondItem)).toBeVisible({
    timeout: 15000,
  });
  await expect(secondEmptyChecklist.getByText("0/2")).toBeVisible();

  // Grip keyboard reorder is reflected in the second dialog.
  await emptyChecklist
    .getByRole("button", {
      name: new RegExp(`Reorder checklist item: ${firstItem}`),
    })
    .focus();
  await page.keyboard.press("ArrowDown");
  await expect
    .poll(
      async () =>
        secondEmptyChecklist
          .getByLabel("Checklist items")
          .locator("li")
          .evaluateAll((nodes) =>
            nodes.map((node) => node.textContent?.trim()),
          ),
      { timeout: 15000 },
    )
    .toEqual([secondItem, firstItem]);

  // Delete both items; the demo returns to its pristine empty state.
  for (const title of [firstItem, secondItem]) {
    await emptyChecklist
      .getByRole("button", { name: `Delete checklist item: ${title}` })
      .click();
    await expect(emptyChecklist.getByText(title)).toBeHidden({
      timeout: 15000,
    });
  }
  await expect(secondEmptyChecklist.getByText("No checklist yet")).toBeVisible({
    timeout: 15000,
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("button", { name: `Open card: ${emptyTitle}` }),
  ).not.toContainText("/2");

  await second.close();
});

test("board templates: gallery, keyboard, samples toggle, blank board", async ({
  page,
}) => {
  const stamp = Date.now();
  const triageName = `E2E triage ${stamp}`;
  const blankName = `E2E blank ${stamp}`;

  // A fresh account lands on a Simple Kanban first board with samples.
  await page.goto("/");
  await page.getByRole("tab", { name: "Create account" }).click();
  await page.getByLabel("Your name").fill("Template Tester");
  await page.getByLabel("Email").fill(`e2e-templates-${stamp}@flowboard.dev`);
  await page.getByLabel("Password").fill("template-e2e-password");
  await page.getByRole("button", { name: /Create my workspace/ }).click();
  await expect(
    page.getByRole("heading", { name: "My first board" }),
  ).toBeVisible({ timeout: 30000 });
  for (const column of ["To do", "Doing", "Done"])
    await expect(page.getByRole("heading", { name: column })).toBeVisible();
  await expect(page.getByText("Add your first card")).toBeVisible();

  // Gallery: blank is default, arrow keys move the radio selection and
  // the suggested name follows until a name is typed by hand.
  await page.getByRole("button", { name: "New board" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Create a board" });
  await expect(dialog).toBeVisible();
  const blank = dialog.getByRole("radio", { name: /Blank board/ });
  await expect(blank).toHaveAttribute("aria-checked", "true");
  await blank.focus();
  await page.keyboard.press("ArrowRight");
  await expect(
    dialog.getByRole("radio", { name: /Software sprint/ }),
  ).toHaveAttribute("aria-checked", "true");
  await expect(dialog.getByLabel("Board name")).toHaveValue("Sprint board");

  // Bug triage without sample cards: columns and labels only.
  await dialog.getByRole("radio", { name: /Bug triage/ }).click();
  await expect(dialog.getByLabel("Board name")).toHaveValue("Bug triage");
  const samplesSwitch = dialog.getByRole("switch", {
    name: "Include sample cards",
  });
  await expect(samplesSwitch).toHaveAttribute("aria-checked", "true");
  await samplesSwitch.click();
  await expect(samplesSwitch).toHaveAttribute("aria-checked", "false");
  await expect(dialog.getByText(/no sample cards/)).toBeVisible();
  await dialog.getByLabel("Board name").fill(triageName);
  await dialog.getByRole("button", { name: "Create board" }).click();
  await expect(page.getByRole("heading", { name: triageName })).toBeVisible({
    timeout: 30000,
  });
  for (const column of [
    "New",
    "Triaging",
    "Confirmed",
    "Fixing",
    "Verifying",
    "Closed",
  ])
    await expect(page.getByRole("heading", { name: column })).toBeVisible();
  await expect(
    page.getByText("Example: checkout button unresponsive on Safari"),
  ).toBeHidden();
  await expect(page.getByText("0 cards", { exact: true })).toBeVisible();

  // Personal with samples, keeping the suggested name.
  await page.getByRole("button", { name: "New board" }).first().click();
  await dialog.getByRole("radio", { name: /Personal/ }).click();
  await expect(dialog.getByLabel("Board name")).toHaveValue("Personal");
  await dialog.getByRole("button", { name: "Create board" }).click();
  await expect(page.getByRole("heading", { name: "Personal" })).toBeVisible({
    timeout: 30000,
  });
  for (const column of ["Inbox", "Today", "This week", "Waiting", "Done"])
    await expect(page.getByRole("heading", { name: column })).toBeVisible();
  await expect(page.getByText("Capture everything here first")).toBeVisible();

  // Blank still creates the empty board it always did.
  await page.getByRole("button", { name: "New board" }).first().click();
  await dialog.getByLabel("Board name").fill(blankName);
  await dialog.getByRole("button", { name: "Create board" }).click();
  await expect(page.getByRole("heading", { name: blankName })).toBeVisible({
    timeout: 30000,
  });
  await expect(page.getByText(/This board has no columns yet/)).toBeVisible();

  // Clean up every board this account created.
  const cookies = await page.context().cookies("http://localhost:3001");
  const cookieHeader = cookies
    .map(({ name, value }) => `${name}=${value}`)
    .join("; ");
  const boards = (await (
    await page.request.get("http://localhost:3001/api/boards", {
      headers: { cookie: cookieHeader },
    })
  ).json()) as Array<{ id: string }>;
  for (const board of boards)
    await page.request.delete(`http://localhost:3001/api/boards/${board.id}`, {
      headers: { cookie: cookieHeader },
    });
});

test("automations: create a rule in the panel, checklist completion moves live with toast", async ({
  page,
}) => {
  // Same browser context: the second page shares the demo session,
  // so the suite stays under the credential rate limit (10/5min).
  const second = await page.context().newPage();
  const presenceTitle = "Build realtime presence avatars with heartbeat";

  await enterDemo(page);
  await second.goto("/");
  await expect(second.getByRole("heading", { name: DEMO_BOARD })).toBeVisible({
    timeout: 30000,
  });
  await expect(page.locator(".live-status.online")).toBeVisible({
    timeout: 15000,
  });
  await expect(second.locator(".live-status.online")).toBeVisible({
    timeout: 15000,
  });

  // Normalize the presence card first: the checklist test above
  // completes it (moving it to In review via the canonical rule)
  // and reopens it (the inverse rule returns it). Ensure it sits
  // In progress at 2/3 regardless of where earlier tests left it.
  {
    const cookies = await page.context().cookies("http://localhost:3001");
    const cookieHeader = cookies
      .map(({ name, value }) => `${name}=${value}`)
      .join("; ");
    const boards = (await (
      await page.request.get("http://localhost:3001/api/boards", {
        headers: { cookie: cookieHeader },
      })
    ).json()) as Array<{ id: string; name: string }>;
    const demoBoard = boards.find((board) => board.name === DEMO_BOARD);
    if (!demoBoard) throw new Error("Seed board was not available");
    const boardData = (await (
      await page.request.get(
        `http://localhost:3001/api/boards/${demoBoard.id}`,
        { headers: { cookie: cookieHeader } },
      )
    ).json()) as {
      columns: Array<{
        id: string;
        name: string;
        cards: Array<{ id: string; title: string; version: number }>;
      }>;
    };
    const home = boardData.columns.find(
      (column) => column.name === "In progress",
    );
    const presenceColumn = boardData.columns.find((column) =>
      column.cards.some((card) => card.title === presenceTitle),
    );
    const presence = presenceColumn?.cards.find(
      (card) => card.title === presenceTitle,
    );
    if (!home || !presence) throw new Error("Presence card not found");
    const checklist = (await (
      await page.request.get(
        `http://localhost:3001/api/boards/${demoBoard.id}/cards/${presence.id}/checklist`,
        { headers: { cookie: cookieHeader } },
      )
    ).json()) as {
      items: Array<{ id: string; done: boolean; version: number }>;
    };
    const lastItem = checklist.items.at(-1);
    if (lastItem?.done)
      await page.request.patch(
        `http://localhost:3001/api/boards/${demoBoard.id}/cards/${presence.id}/checklist/${lastItem.id}`,
        {
          headers: { cookie: cookieHeader },
          data: { done: false, version: lastItem.version },
        },
      );
    if (presenceColumn?.id !== home.id) {
      const fresh = (await (
        await page.request.get(
          `http://localhost:3001/api/boards/${demoBoard.id}`,
          { headers: { cookie: cookieHeader } },
        )
      ).json()) as typeof boardData;
      const freshPresence = fresh.columns
        .flatMap((column) => column.cards)
        .find((card) => card.title === presenceTitle);
      await page.request.patch(
        `http://localhost:3001/api/boards/${demoBoard.id}/cards/${presence.id}/move`,
        {
          headers: { cookie: cookieHeader },
          data: { columnId: home.id, version: freshPresence?.version },
        },
      );
    }
    await page.reload();
    await second.reload();
    await expect(page.getByRole("heading", { name: DEMO_BOARD })).toBeVisible({
      timeout: 30000,
    });
    await expect(second.getByRole("heading", { name: DEMO_BOARD })).toBeVisible(
      { timeout: 30000 },
    );
  }

  // The canonical Sprint 24 rules are listed as sentences.
  await page.getByRole("button", { name: "Board menu" }).click();
  await page.getByRole("menuitem", { name: "Open automations" }).click();
  const panel = page.getByRole("dialog", {
    name: `Automations on ${DEMO_BOARD}`,
  });
  await expect(
    panel.getByText(
      "When a checklist is completed and it is in In progress, move it to the bottom of In review.",
    ),
  ).toBeVisible({ timeout: 15000 });
  await expect(
    panel.getByText(
      "When a checklist is completed and it is in QA, move it to the bottom of Done.",
    ),
  ).toBeVisible();
  await expect(
    panel.getByText(
      "When a checklist is reopened and it is in In review, move it to the bottom of In progress.",
    ),
  ).toBeVisible();
  await expect(
    panel.getByText(
      "When a checklist is reopened and it is in Done, move it to the bottom of QA.",
    ),
  ).toBeVisible();

  // Build a rule step by step: When / If / Then, with live preview.
  await panel.getByRole("button", { name: "New rule" }).click();
  await expect(panel.getByText("When…")).toBeVisible();
  await panel.getByLabel("It is in column").selectOption({ label: "Ready" });
  await panel.getByLabel("To column").selectOption({ label: "In progress" });
  await expect(
    panel.getByText(
      "When a checklist is completed and it is in Ready, move it to the bottom of In progress.",
    ),
  ).toBeVisible();
  await panel.getByRole("button", { name: "Create rule" }).click();
  await expect(page.getByText("Automation rule created.")).toBeVisible({
    timeout: 15000,
  });
  const createdRule = panel.locator("li", {
    hasText: "it is in Ready, move it to the bottom of In progress",
  });
  await expect(createdRule).toBeVisible();

  // Delete it again with confirmation, leaving the canonical pairs.
  await createdRule.getByRole("button", { name: "Delete" }).click();
  await createdRule
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(page.getByText("Automation rule deleted.")).toBeVisible({
    timeout: 15000,
  });
  await panel.getByRole("button", { name: "Close automations" }).click();
  await expect(panel).toBeHidden();

  // The moment: presence sits in In progress at 2/3 in both windows.
  const inProgress = (target: Page) =>
    target.locator('section[aria-label="In progress"]');
  const inReview = (target: Page) =>
    target.locator('section[aria-label="In review"]');
  await expect(
    inProgress(second).getByRole("button", {
      name: `Open card: ${presenceTitle}`,
    }),
  ).toContainText("2/3");

  await page
    .getByRole("button", { name: `Open card: ${presenceTitle}` })
    .click();
  const dialog = page.getByRole("dialog", { name: "Edit card" });
  const checklist = dialog.getByLabel("Card checklist");
  await expect(checklist.getByText("2/3")).toBeVisible({ timeout: 15000 });
  await checklist
    .getByRole("checkbox", {
      name: /Mark checklist item as done: Presence never leaks/,
    })
    .click();
  await expect(checklist.getByText("All done")).toBeVisible({
    timeout: 15000,
  });
  // Never silent magic: the triggerer is told what the rule did.
  await expect(
    page.getByText(/Automation moved .* to In review\./),
  ).toBeVisible({ timeout: 15000 });
  // The other window sees the card land in In review, live.
  await expect(
    inReview(second).getByRole("button", {
      name: `Open card: ${presenceTitle}`,
    }),
  ).toContainText("3/3", { timeout: 15000 });
  await expect(
    inProgress(second).getByRole("button", {
      name: `Open card: ${presenceTitle}`,
    }),
  ).toHaveCount(0);

  // The way back: unticking reopens the checklist and the inverse
  // canonical rule returns the card to In progress, live in the
  // other window, with its own toast. That also restores the demo.
  await checklist
    .getByRole("checkbox", {
      name: /Mark checklist item as not done: Presence never leaks/,
    })
    .click();
  await expect(checklist.getByText("2/3")).toBeVisible({ timeout: 15000 });
  await expect(
    page.getByText(/Automation moved .* to In progress\./),
  ).toBeVisible({ timeout: 15000 });
  await expect(
    inProgress(second).getByRole("button", {
      name: `Open card: ${presenceTitle}`,
    }),
  ).toContainText("2/3", { timeout: 15000 });
  await expect(
    inReview(second).getByRole("button", {
      name: `Open card: ${presenceTitle}`,
    }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await second.close();
});

test("member management: live downgrade, removal exit, invite revoke", async ({
  browser,
}) => {
  const stamp = Date.now();
  const boardName = `Members E2E ${stamp}`;
  const ownerContext = await browser.newContext();
  const editorContext = await browser.newContext();
  const ownerPage = await ownerContext.newPage();
  const editorPage = await editorContext.newPage();
  const password = "safe-test-password";
  const ownerEmail = `members-owner-${stamp}@example.com`;
  const editorEmail = `members-editor-${stamp}@example.com`;

  // Two real accounts and a shared board, arranged through the API;
  // everything asserted below happens through the UI + realtime.
  for (const [context, email, displayName] of [
    [ownerContext, ownerEmail, "E2E Owner"],
    [editorContext, editorEmail, "E2E Editor"],
  ] as const) {
    const registered = await context.request.post(
      "http://localhost:3001/api/auth/register",
      { data: { email, password, displayName } },
    );
    expect(registered.status()).toBe(201);
  }
  const board = (await (
    await ownerContext.request.post("http://localhost:3001/api/boards", {
      data: { name: boardName },
    })
  ).json()) as { id: string };
  const invite = (await (
    await ownerContext.request.post(
      `http://localhost:3001/api/boards/${board.id}/invites`,
      { data: { email: editorEmail, role: "editor" } },
    )
  ).json()) as { inviteUrl: string };
  const token = invite.inviteUrl.split("/invite/")[1];
  const accepted = await editorContext.request.post(
    `http://localhost:3001/api/invites/${token}/accept`,
    { data: {} },
  );
  expect(accepted.status()).toBe(200);
  await ownerContext.request.post(
    `http://localhost:3001/api/boards/${board.id}/columns`,
    { data: { name: "Doing" } },
  );

  for (const page of [ownerPage, editorPage]) {
    await page.goto("/");
    await page
      .getByRole("button", { name: boardName })
      .first()
      .click({ timeout: 30000 });
    await expect(page.getByRole("heading", { name: boardName })).toBeVisible({
      timeout: 30000,
    });
    await expect(page.locator(".live-status.online")).toBeVisible({
      timeout: 15000,
    });
  }
  // Editor can edit: the composer affordance exists.
  await expect(
    editorPage.getByRole("button", { name: "Add card to Doing" }),
  ).toBeVisible();

  // Owner opens Share: members with presence, honest viewer copy.
  await ownerPage
    .getByRole("button", { name: "Share board and manage members" })
    .click();
  const share = ownerPage.getByRole("dialog", {
    name: `Share “${boardName}”`,
  });
  await expect(share).toBeVisible();
  await expect(share.getByText("E2E Editor", { exact: true })).toBeVisible();
  await expect(share.getByText(editorEmail)).toBeVisible();
  await expect(share.getByText("Online now").first()).toBeVisible({
    timeout: 15000,
  });
  await expect(
    share.getByRole("option", { name: "Viewer — can view and comment" }),
  ).toHaveCount(1);

  // Downgrade to viewer live: toast + read-only board, no reload.
  await share.getByLabel("Role for E2E Editor").selectOption("viewer");
  await expect(editorPage.getByText(/Your role changed to viewer/)).toBeVisible(
    { timeout: 15000 },
  );
  await expect(
    editorPage.getByRole("button", { name: "Add card to Doing" }),
  ).toBeHidden({ timeout: 15000 });
  await expect(
    editorPage.getByRole("button", { name: "View board members" }),
  ).toBeVisible();

  // Viewer sees the member list read-only (no role selects, no invites).
  await editorPage.getByRole("button", { name: "View board members" }).click();
  const membersDialog = editorPage.getByRole("dialog", {
    name: `Share “${boardName}”`,
  });
  await expect(membersDialog.getByText("E2E Owner")).toBeVisible();
  await expect(membersDialog.getByLabel(/Role for/)).toHaveCount(0);
  await expect(membersDialog.getByText("Pending invitations")).toBeHidden();
  await expect(
    membersDialog.getByRole("button", { name: "Leave board" }),
  ).toBeVisible();
  await editorPage.keyboard.press("Escape");
  await expect(membersDialog).toBeHidden();

  // Invite a third person through the UI, then revoke it: the pending
  // row appears and disappears, with confirmation.
  const pendingEmail = `members-pending-${stamp}@example.com`;
  await share.getByLabel("Invite a teammate").fill(pendingEmail);
  await share.getByRole("button", { name: "Create invite link" }).click();
  await expect(share.getByText(pendingEmail)).toBeVisible({
    timeout: 15000,
  });
  await expect(share.getByText(/Expires in 7 days/)).toBeVisible();
  await share
    .getByRole("button", {
      name: `Revoke invitation for ${pendingEmail}`,
    })
    .click();
  const revokeConfirm = ownerPage.getByRole("dialog", {
    name: "Revoke this invitation?",
  });
  await expect(revokeConfirm).toBeVisible();
  await revokeConfirm
    .getByRole("button", { name: "Revoke invitation" })
    .click();
  await expect(share.getByText(pendingEmail)).toBeHidden({
    timeout: 15000,
  });
  await expect(share.getByText("No pending invitations")).toBeVisible();

  // Remove the editor: confirmation explains consequences, their
  // window exits the board with a toast and no ghost data.
  await share
    .getByRole("button", { name: "Remove E2E Editor from the board" })
    .click();
  const removeConfirm = ownerPage.getByRole("dialog", {
    name: "Remove E2E Editor?",
  });
  await expect(
    removeConfirm.getByText(/immediately lose access/),
  ).toBeVisible();
  await removeConfirm.getByRole("button", { name: "Remove member" }).click();
  await expect(share.getByText("E2E Editor", { exact: true })).toBeHidden({
    timeout: 15000,
  });
  await expect(
    editorPage.getByText("You were removed from this board by its owner."),
  ).toBeVisible({ timeout: 15000 });
  await expect(editorPage.getByRole("heading", { name: boardName })).toBeHidden(
    { timeout: 15000 },
  );

  await ownerPage.keyboard.press("Escape");
  await ownerContext.close();
  await editorContext.close();
});

test("opening a card does not move the board scroll", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await enterDemo(page);
  // The shell is viewport-height: the board pans horizontally and
  // each column scrolls vertically; the page itself does not move.
  await page.evaluate(() => {
    document
      .querySelector(".board-scroll")
      ?.scrollTo({ left: 320, behavior: "instant" });
    const body = document.querySelector("[data-column-body]");
    if (body) body.scrollTop = 240;
  });
  await page.waitForTimeout(300);
  const readScroll = () =>
    page.evaluate(() => ({
      boardLeft: document.querySelector(".board-scroll")?.scrollLeft ?? -1,
      columnTop: document.querySelector("[data-column-body]")?.scrollTop ?? -1,
      windowY: window.scrollY,
    }));
  const before = await readScroll();
  expect(before.boardLeft).toBeGreaterThan(0);
  expect(before.columnTop).toBeGreaterThan(0);
  // JS click: a real user click does not scroll the card into view first.
  await page.evaluate(() =>
    document.querySelector<HTMLElement>('[aria-label^="Open card:"]')?.click(),
  );
  await expect(page.getByRole("dialog", { name: "Edit card" })).toBeVisible();
  await page.waitForTimeout(600);
  expect(await readScroll()).toEqual(before);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Edit card" })).toBeHidden();
  await page.waitForTimeout(400);
  expect(await readScroll()).toEqual(before);
});

test("search suggestions, user menu stacking, language home and board scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await enterDemo(page);

  // Language no longer lives in the topbar.
  await expect(page.getByRole("button", { name: /^Language:/ })).toHaveCount(0);

  // Search teaches what can be searched before typing.
  await page.getByRole("button", { name: "Search all boards" }).first().click();
  const search = page.getByRole("dialog", { name: "Search all boards" });
  await expect(search).toBeVisible();
  await expect(
    search.getByPlaceholder("Search by title or description…"),
  ).toBeVisible();
  await expect(search.getByText(/start from a suggestion/)).toBeVisible();
  await expect(
    search.getByRole("button", { name: /Assigned to me/ }),
  ).toBeVisible();
  await expect(search.getByRole("button", { name: /Overdue/ })).toBeVisible();
  await expect(search.getByText("By label")).toBeVisible();
  await expect(search.getByText("Recent cards").first()).toBeVisible();
  // A suggestion is a real query: overdue lists overdue cards.
  await search.getByRole("button", { name: /Overdue/ }).click();
  await expect(search.getByText(/Due date/).first()).toBeVisible({
    timeout: 15000,
  });
  await search.getByRole("button", { name: "Clear search filter" }).click();
  await expect(search.getByText(/start from a suggestion/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();

  // Sidebar user menu paints above board cards (portal), and the
  // language selector lives inside it.
  await page
    .getByRole("button", { name: /^Account:/ })
    .first()
    .click();
  const menu = page.getByRole("menu", { name: "Account" });
  await expect(menu).toBeVisible();
  const covered = await page.evaluate(() => {
    const el = document.querySelector('[role="menu"]');
    if (!el) return -1;
    const r = el.getBoundingClientRect();
    let bad = 0;
    for (let y = r.top + 8; y < r.bottom - 8; y += 12)
      for (let x = r.left + 8; x < r.right - 8; x += 12) {
        const top = document.elementFromPoint(x, y);
        if (top && !top.closest('[role="menu"]')) bad += 1;
      }
    return bad;
  });
  expect(covered).toBe(0);
  await expect(
    menu.getByRole("menuitemradio", { name: "Spanish" }),
  ).toBeVisible();
  await expect(
    menu.getByRole("menuitemradio", { name: "English" }),
  ).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // Wheel over a column scrolls that column vertically and does
  // not slide the board sideways.
  const board = page.locator(".board-scroll");
  const firstColumn = page.locator("[data-column]").first();
  const columnBox = await firstColumn.boundingBox();
  if (!columnBox) throw new Error("Column not visible");
  await page.mouse.move(columnBox.x + columnBox.width / 2, columnBox.y + 260);
  await page.mouse.wheel(0, 700);
  await page.waitForTimeout(600);
  const afterWheel = await page.evaluate(() => ({
    boardLeft: document.querySelector(".board-scroll")?.scrollLeft ?? -1,
    columnTop: document.querySelector("[data-column-body]")?.scrollTop ?? -1,
  }));
  expect(afterWheel.columnTop).toBeGreaterThan(0);
  expect(afterWheel.boardLeft).toBe(0);

  // Shift+wheel moves the board horizontally.
  await page.keyboard.down("Shift");
  await page.mouse.wheel(0, 600);
  await page.keyboard.up("Shift");
  await page.waitForTimeout(600);
  expect(
    await page.evaluate(
      () => document.querySelector(".board-scroll")?.scrollLeft ?? -1,
    ),
  ).toBeGreaterThan(0);

  // Dragging the board background pans horizontally.
  await board.evaluate((el) => el.scrollTo({ left: 0 }));
  await page.waitForTimeout(300);
  const gap = await page.evaluate(() => {
    const columns = [...document.querySelectorAll("[data-column]")];
    const a = columns[0]?.getBoundingClientRect();
    const b = columns[1]?.getBoundingClientRect();
    if (!a || !b) return null;
    return { x: (a.right + b.left) / 2, y: a.top + 200 };
  });
  if (!gap) throw new Error("No board gap found");
  await page.mouse.move(gap.x, gap.y);
  await page.mouse.down();
  await page.mouse.move(gap.x - 320, gap.y, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  expect(
    await page.evaluate(
      () => document.querySelector(".board-scroll")?.scrollLeft ?? -1,
    ),
  ).toBeGreaterThan(100);
});
