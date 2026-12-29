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

test("realtime connects same-origin from a non-localhost host", async ({
  page,
}) => {
  // A phone loads the page by LAN IP:3001 while the API port may be
  // firewalled. The socket must therefore stay on the page origin.
  // 127.0.0.1 stands in for that non-localhost host here.
  const socketUrls: string[] = [];
  page.on("websocket", (socket) => socketUrls.push(socket.url()));
  await page.goto("http://127.0.0.1:3001/");
  await page.getByRole("button", { name: /Try the live demo/ }).tap();
  await expect(page.getByRole("heading", { name: DEMO_BOARD })).toBeVisible({
    timeout: 30000,
  });
  await expect(page.locator(".live-status.online")).toBeVisible({
    timeout: 30000,
  });
  expect(
    socketUrls.some(
      (url) =>
        url.startsWith("ws://127.0.0.1:3001/boards/") && url.includes("/live"),
    ),
  ).toBe(true);
  expect(socketUrls.some((url) => url.includes(":4000"))).toBe(false);
});

test("New board is visible in the mobile topbar and creates a board", async ({
  page,
}) => {
  const stamp = Date.now();
  const name = `Mobile board ${stamp}`;
  await page.goto("/");
  await page.getByRole("tab", { name: "Create account" }).tap();
  await page.getByLabel("Your name").fill("Mobile Tester");
  await page.getByLabel("Email").fill(`e2e-mobile-${stamp}@flowboard.dev`);
  await page.getByLabel("Password").fill("mobile-e2e-password");
  await page.getByRole("button", { name: /Create my workspace/ }).tap();
  await expect(
    page.getByRole("heading", { name: "My first board" }),
  ).toBeVisible({ timeout: 30000 });

  const newBoard = page
    .locator("header")
    .getByRole("button", { name: "New board" });
  await expect(newBoard).toBeVisible();
  await expect(newBoard).toHaveText(/New/);
  const box = await newBoard.boundingBox();
  if (!box) throw new Error("New board button missing");
  expect(box.height).toBeGreaterThanOrEqual(40);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);

  try {
    await newBoard.tap();
    const dialog = page.getByRole("dialog", { name: "Create a board" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Board name").fill(name);
    await dialog.getByRole("button", { name: "Create board" }).tap();
    await expect(page.getByRole("heading", { name })).toBeVisible({
      timeout: 30000,
    });
  } finally {
    const cookies = await page.context().cookies("http://localhost:3001");
    const cookie = cookies
      .map((entry) => `${entry.name}=${entry.value}`)
      .join("; ");
    const boards = (await (
      await page.request.get("http://localhost:3001/api/boards", {
        headers: { cookie },
      })
    ).json()) as Array<{ id: string }>;
    for (const board of boards)
      await page.request.delete(
        `http://localhost:3001/api/boards/${board.id}`,
        { headers: { cookie } },
      );
  }
});

test("rotation portrait-landscape-portrait leaves no white box", async ({
  page,
}) => {
  await enterDemo(page);
  await page.locator(".avatar-btn").tap();
  const menu = page.getByRole("menu", { name: "Account" });
  await expect(menu).toBeVisible();

  // Landscape phone: mobile chrome returns (no tablet sidebar),
  // New board stays visible and the board keeps real height.
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(600);
  const landscape = await page.evaluate(() => {
    const shell = document.querySelector(".app-shell");
    const board = document.querySelector(".board-scroll");
    const menuEl = document.querySelector('[role="menu"]');
    const menuRect = menuEl?.getBoundingClientRect();
    return {
      shellHeight: shell?.getBoundingClientRect().height ?? 0,
      innerHeight: window.innerHeight,
      boardHeight: board?.getBoundingClientRect().height ?? 0,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      sidebarVisible: Boolean(
        document.querySelector(".app-sidebar")?.getClientRects().length,
      ),
      menuInside: menuRect
        ? menuRect.left >= 0 &&
          menuRect.top >= 0 &&
          menuRect.right <= window.innerWidth + 1 &&
          menuRect.bottom <= window.innerHeight + 1
        : false,
    };
  });
  expect(
    Math.abs(landscape.shellHeight - landscape.innerHeight),
  ).toBeLessThanOrEqual(1);
  expect(landscape.boardHeight).toBeGreaterThan(100);
  expect(landscape.overflowX).toBeLessThanOrEqual(0);
  expect(landscape.sidebarVisible).toBe(false);
  expect(landscape.menuInside).toBe(true);
  await expect(
    page.locator("header").getByRole("button", { name: "New board" }),
  ).toBeVisible();

  // Back to portrait with the menu still open: shell refills the
  // viewport exactly and the root paints the theme background.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(600);
  const portrait = await page.evaluate(() => {
    const shell = document.querySelector(".app-shell");
    const rect = shell?.getBoundingClientRect();
    const menuEl = document.querySelector('[role="menu"]');
    const menuRect = menuEl?.getBoundingClientRect();
    return {
      shellHeight: rect?.height ?? 0,
      shellBottom: rect?.bottom ?? 0,
      innerHeight: window.innerHeight,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      rootBackground: getComputedStyle(document.documentElement)
        .backgroundColor,
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      menuInside: menuRect
        ? menuRect.left >= 0 &&
          menuRect.right <= window.innerWidth + 1 &&
          menuRect.bottom <= window.innerHeight + 1
        : false,
    };
  });
  expect(
    Math.abs(portrait.shellHeight - portrait.innerHeight),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(portrait.shellBottom - portrait.innerHeight),
  ).toBeLessThanOrEqual(1);
  expect(portrait.overflowX).toBeLessThanOrEqual(0);
  expect(portrait.rootBackground).toBe(portrait.bodyBackground);
  expect(portrait.rootBackground).not.toBe("rgb(255, 255, 255)");
  expect(portrait.menuInside).toBe(true);
  await page.keyboard.press("Escape");
});

test("auth theme toggle is fully visible and tappable; invite speaks Spanish", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("flowboard-locale", "es");
    localStorage.setItem("flowboard-theme", "light");
  });
  await page.goto("/");
  const toggle = page.getByRole("button", { name: "Cambiar tema" });
  await expect(toggle).toBeVisible();
  const box = await toggle.boundingBox();
  if (!box) throw new Error("theme toggle missing");
  expect(box.width).toBeGreaterThanOrEqual(40);
  expect(box.height).toBeGreaterThanOrEqual(40);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  // Nothing paints over its center (the auth card used to clip it).
  const covered = await toggle.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(
      r.left + r.width / 2,
      r.top + r.height / 2,
    );
    return !(top === el || el.contains(top));
  });
  expect(covered).toBe(false);
  await toggle.tap();
  await expect(page.locator("html")).toHaveClass(/dark/);
  // Register mode grows the card; the toggle must stay uncovered.
  await page.getByRole("tab", { name: "Crear cuenta" }).tap();
  await expect
    .poll(async () => {
      await page.evaluate(() => {
        (document.activeElement as HTMLElement | null)?.blur();
        window.scrollTo({ top: 0, left: 0, behavior: "instant" });
      });
      return toggle.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const top = document.elementFromPoint(
          r.left + r.width / 2,
          r.top + r.height / 2,
        );
        return !(top === el || el.contains(top));
      });
    })
    .toBe(false);

  // The invite route has its own i18n provider and theme toggle.
  await page.goto("/invite/token-invalido-e2e");
  await expect(
    page.getByRole("heading", { name: "Únete al tablero." }),
  ).toBeVisible({ timeout: 15000 });
  await expect(
    page.getByRole("button", { name: "Cambiar tema" }),
  ).toBeVisible();
});

test("view tabs fit without clipping on a phone", async ({ page }) => {
  await enterDemo(page);
  for (const name of ["Board", "Calendar", "Table", "Timeline", "Swimlanes"]) {
    const tab = page.getByRole("tab", { name });
    const box = await tab.boundingBox();
    if (!box) throw new Error(name);
    expect(box.x, name).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, name).toBeLessThanOrEqual(390);
    expect(box.height, name).toBeGreaterThanOrEqual(40);
  }
  const overflowX = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflowX).toBeLessThanOrEqual(0);
});

test("demo sandbox: create board, delete it, sign out, re-enter pristine", async ({
  page,
}) => {
  await enterDemo(page);
  const stamp = Date.now();
  await page.locator("header").getByRole("button", { name: "New board" }).tap();
  await page.getByLabel("Board name").fill(`Sandbox board ${stamp}`);
  await page.getByRole("button", { name: "Create board" }).tap();
  await expect(
    page.getByRole("heading", { name: `Sandbox board ${stamp}` }),
  ).toBeVisible({ timeout: 15000 });
  // Content is free in the sandbox: the new board can be deleted.
  await page.getByRole("button", { name: "Board menu" }).first().tap();
  await page.getByRole("menuitem", { name: /Delete board/ }).tap();
  await page.getByRole("button", { name: "Delete board", exact: true }).tap();
  await expect(page.getByRole("heading", { name: DEMO_BOARD })).toBeVisible({
    timeout: 15000,
  });
  // Sign out discards the sandbox; re-entering is pristine.
  await page.locator(".avatar-btn").tap();
  await page.getByRole("menuitem", { name: "Sign out" }).tap();
  await expect(
    page.getByRole("button", { name: /Try the live demo/ }),
  ).toBeVisible({ timeout: 15000 });
  await enterDemo(page);
  await expect(page.getByText("22 cards", { exact: true })).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByText(`Sandbox board ${stamp}`)).toHaveCount(0);
});
