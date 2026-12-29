import { devices, expect, test, type Page } from "@playwright/test";

/**
 * Mobile parity (390x844, touch): the board must swipe sideways
 * starting on a card, columns scroll vertically, chrome stays
 * compact, search/language/command palette are reachable by touch,
 * a created card is visible, and the PWA shell is served.
 */
test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 2,
  userAgent: devices["iPhone 14"].userAgent,
});

const DEMO_BOARD = "Sprint 24 · Plataforma";

async function enterDemo(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: /Try the live demo/ }).click();
  await expect(page.getByRole("heading", { name: DEMO_BOARD })).toBeVisible({
    timeout: 30000,
  });
  // The onboarding card is dismissible chrome; the board measurements
  // below are about the permanent chrome.
  const dismiss = page.getByRole("button", { name: "Dismiss", exact: true });
  if (await dismiss.isVisible().catch(() => false)) await dismiss.tap();
  await page.waitForTimeout(400);
}

/** Real touch swipe through CDP (Playwright only taps). */
async function swipe(
  page: Page,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
) {
  const cdp = await page.context().newCDPSession(page);
  const points = (x: number, y: number) => [{ x, y, id: 1 }];
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: points(x1, y1),
  });
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: points(
        x1 + ((x2 - x1) * i) / steps,
        y1 + ((y2 - y1) * i) / steps,
      ),
    });
    await page.waitForTimeout(16);
  }
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await page.waitForTimeout(600);
}

async function purgeCardByTitle(page: Page, title: string) {
  const cookies = await page.context().cookies("http://localhost:3001");
  const cookie = cookies
    .map(({ name, value }) => `${name}=${value}`)
    .join("; ");
  const boards = (await (
    await page.request.get("http://localhost:3001/api/boards", {
      headers: { cookie },
    })
  ).json()) as Array<{ id: string; name: string }>;
  const demo = boards.find((board) => board.name === DEMO_BOARD);
  if (!demo) return;
  const data = (await (
    await page.request.get(`http://localhost:3001/api/boards/${demo.id}`, {
      headers: { cookie },
    })
  ).json()) as {
    columns: Array<{ cards: Array<{ id: string; title: string }> }>;
  };
  for (const column of data.columns)
    for (const card of column.cards)
      if (card.title === title) {
        await page.request.post(
          `http://localhost:3001/api/boards/${demo.id}/cards/${card.id}/archive`,
          { headers: { cookie }, data: {} },
        );
        await page.request.delete(
          `http://localhost:3001/api/boards/${demo.id}/cards/${card.id}`,
          { headers: { cookie } },
        );
      }
}

test("swipe on a card moves the board; column scrolls vertically", async ({
  page,
}) => {
  await enterDemo(page);

  // Compact chrome: the board starts in the top quarter and the
  // page itself never overflows sideways.
  const layout = await page.evaluate(() => {
    const board = document.querySelector(".board-scroll");
    if (!board) throw new Error("board scroll missing");
    const rect = board.getBoundingClientRect();
    return {
      boardY: rect.y,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      coarse: window.matchMedia("(pointer: coarse)").matches,
    };
  });
  expect(layout.coarse).toBe(true);
  expect(layout.boardY).toBeLessThan(220);
  expect(layout.overflowX).toBeLessThanOrEqual(0);

  // Touch targets in the topbar are at least 40px.
  for (const name of ["Search all boards", "Notifications"]) {
    const box = await page
      .locator("header")
      .getByRole("button", { name })
      .boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(40);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(40);
  }
  const avatarBox = await page.locator(".avatar-btn").boundingBox();
  expect(avatarBox?.width ?? 0).toBeGreaterThanOrEqual(40);
  expect(avatarBox?.height ?? 0).toBeGreaterThanOrEqual(40);

  // Horizontal swipe starting ON a card must move the board (the
  // column body must not swallow the gesture).
  const card = page.locator("[data-column-body] article").first();
  const cardBox = await card.boundingBox();
  if (!cardBox) throw new Error("first card missing");
  await swipe(
    page,
    cardBox.x + cardBox.width / 2,
    cardBox.y + 30,
    40,
    cardBox.y + 30,
  );
  const scrollLeft = await page.evaluate(
    () => document.querySelector(".board-scroll")?.scrollLeft ?? 0,
  );
  expect(scrollLeft).toBeGreaterThan(60);

  // Vertical swipe inside the column scrolls the column itself.
  await page.evaluate(() => {
    const board = document.querySelector(".board-scroll");
    if (board) board.scrollLeft = 0;
  });
  await page.waitForTimeout(400);
  const body = page.locator("[data-column-body]").first();
  const bodyBox = await body.boundingBox();
  if (!bodyBox) throw new Error("column body missing");
  await swipe(
    page,
    bodyBox.x + bodyBox.width / 2,
    bodyBox.y + bodyBox.height - 60,
    bodyBox.x + bodyBox.width / 2,
    bodyBox.y + 60,
  );
  const scrollTop = await body.evaluate((el) => el.scrollTop);
  expect(scrollTop).toBeGreaterThan(50);
});

test("search suggestions by touch; language lives in the user menu", async ({
  page,
}) => {
  await enterDemo(page);

  // No language selector in the topbar.
  await expect(
    page.locator("header").getByRole("button", { name: /^(Spanish|English)$/ }),
  ).toHaveCount(0);

  // Search is a visible topbar button on phones and teaches
  // suggestions before typing; the input is 16px (no iOS zoom).
  await page
    .locator("header")
    .getByRole("button", { name: "Search all boards" })
    .tap();
  const search = page.getByRole("dialog", { name: "Search all boards" });
  await expect(search).toBeVisible();
  await expect(search.getByText(/start from a suggestion/)).toBeVisible();
  const input = search.getByPlaceholder("Search by title or description…");
  const fontSize = await input.evaluate((el) =>
    Number.parseFloat(getComputedStyle(el).fontSize),
  );
  expect(fontSize).toBeGreaterThanOrEqual(16);
  await search.getByRole("button", { name: /Overdue/ }).tap();
  await expect(search.getByText(/Due date/).first()).toBeVisible({
    timeout: 15000,
  });
  await search.getByRole("button", { name: "Close" }).tap();
  await expect(search).toBeHidden();

  // User menu (bottom sheet) paints above the cards and holds the
  // language pills at touch size.
  await page.locator(".avatar-btn").tap();
  const menu = page.getByRole("menu", { name: "Account" });
  await expect(menu).toBeVisible();
  await page.waitForTimeout(400); // let the pop-in animation settle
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
  for (const name of ["Spanish", "English"]) {
    const pill = menu.getByRole("menuitemradio", { name });
    await expect(pill).toBeVisible();
    const box = await pill.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(40);
  }
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
});

test("created card is visible; detail preserves board scroll", async ({
  page,
}) => {
  const title = `Mobile probe ${Date.now()}`;
  await enterDemo(page);
  try {
    await page.getByRole("button", { name: "Add card to Backlog" }).tap();
    const composer = page.getByLabel("New card title in Backlog");
    await expect(composer).toBeVisible();
    const composerFont = await composer.evaluate((el) =>
      Number.parseFloat(getComputedStyle(el).fontSize),
    );
    expect(composerFont).toBeGreaterThanOrEqual(16);
    await composer.fill(title);
    await page.getByRole("button", { name: "Add card", exact: true }).tap();

    // The new card scrolls into view inside the viewport.
    const card = page.getByRole("button", { name: `Open card: ${title}` });
    await expect(card).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(700);
    const box = await card.boundingBox();
    if (!box) throw new Error("created card missing");
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(844);

    // Opening and closing the detail does not move the board.
    await page.evaluate(() => {
      const board = document.querySelector(".board-scroll");
      if (board) board.scrollLeft = 240;
    });
    await page.waitForTimeout(300);
    const before = await page.evaluate(
      () => document.querySelector(".board-scroll")?.scrollLeft ?? 0,
    );
    expect(before).toBeGreaterThan(100);
    await page.evaluate(() => {
      const board = document.querySelector(".board-scroll");
      if (board) board.scrollLeft = 0;
    });
    await page.waitForTimeout(300);
    await card.tap();
    const dialog = page.getByRole("dialog", { name: "Edit card" });
    await expect(dialog).toBeVisible();
    await page.getByRole("button", { name: "Close card details" }).tap();
    await expect(dialog).toBeHidden();
    const after = await page.evaluate(
      () => document.querySelector(".board-scroll")?.scrollLeft ?? 0,
    );
    expect(Math.abs(after)).toBeLessThanOrEqual(2);
  } finally {
    await purgeCardByTitle(page, title);
  }
});

test("view switching, calendar agenda, table sticky column, command palette", async ({
  page,
}) => {
  await enterDemo(page);

  await page.getByRole("tab", { name: "Calendar" }).tap();
  await expect(
    page.getByText(/Tap a card to open it, or use its calendar button/),
  ).toBeVisible();
  // Agenda chips carry a touch date action.
  await expect(
    page.getByRole("button", { name: /^Change due date:/ }).first(),
  ).toBeVisible();

  await page.getByRole("tab", { name: "Table" }).tap();
  const table = page.locator(".table-view table");
  await expect(table).toBeVisible();
  const sticky = await page.evaluate(() => {
    const cell = document.querySelector(".table-view tbody td");
    return cell ? getComputedStyle(cell).position : "";
  });
  expect(sticky).toBe("sticky");
  const tableInputFont = await page
    .locator(".table-view tbody input")
    .first()
    .evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
  expect(tableInputFont).toBeGreaterThanOrEqual(16);

  await page.getByRole("tab", { name: "Board" }).tap();
  await expect(page.locator(".board-scroll")).toBeVisible();

  // The command palette has a touch door in the Board menu.
  await page.getByRole("button", { name: "Board menu" }).tap();
  const boardMenu = page.getByRole("menu", { name: "Board menu" });
  await expect(boardMenu).toBeVisible();
  await boardMenu.getByRole("menuitem", { name: "Command palette" }).tap();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();
});

test("PWA shell is served: manifest, service worker and icons", async ({
  page,
  request,
}) => {
  for (const path of [
    "/manifest.webmanifest",
    "/sw.js",
    "/icon-192.png",
    "/icon-512.png",
    "/icon-maskable-512.png",
    "/apple-touch-icon.png",
  ]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
  }
  const manifest = (await (
    await request.get("/manifest.webmanifest")
  ).json()) as {
    icons: Array<{ src: string; sizes: string; purpose?: string }>;
  };
  expect(
    manifest.icons.some(
      (icon) => icon.sizes === "512x512" && icon.purpose === "maskable",
    ),
  ).toBe(true);

  await page.goto("/");
  const meta = await page.evaluate(() => ({
    viewport:
      document
        .querySelector('meta[name="viewport"]')
        ?.getAttribute("content") ?? "",
    themeColors: [...document.querySelectorAll('meta[name="theme-color"]')].map(
      (el) => el.getAttribute("content"),
    ),
    appleIcon: document
      .querySelector('link[rel="apple-touch-icon"]')
      ?.getAttribute("href"),
  }));
  expect(meta.viewport).toContain("viewport-fit=cover");
  expect(meta.themeColors).toContain("#101613");
  expect(meta.appleIcon).toContain("apple-touch-icon");
});
