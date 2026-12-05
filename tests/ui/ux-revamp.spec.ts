import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { boot } from "./fixture";

test("sidebar navigation is grouped and every destination stays reachable", async ({ page }) => {
  await boot(page, 0, false);

  const workspaceNav = page.getByRole("navigation", { name: "Workspace tools" });
  await expect(workspaceNav).toBeVisible();
  await expect(workspaceNav.getByRole("button", { name: "Bot Dashboard" })).toBeVisible();
  await expect(workspaceNav.getByRole("button", { name: "Bots" })).toBeVisible();
  await expect(workspaceNav.getByRole("button", { name: "Plugins" })).toBeVisible();
  await expect(workspaceNav.getByRole("button", { name: "Skills" })).toBeVisible();

  const systemNav = page.getByRole("navigation", { name: "System" });
  await expect(systemNav.getByRole("button", { name: "Settings" })).toBeVisible();
  await expect(systemNav.getByRole("button", { name: "Command menu" })).toBeVisible();

  const axe = await new AxeBuilder({ page }).include(".sidebar").analyze();
  expect(axe.violations).toEqual([]);
});

test("conversation chrome reads as one flat header stack", async ({ page }) => {
  await boot(page, 0, false);

  const toolbar = page.locator(".conversation-toolbar");
  const sessionHeader = page.locator(".chat-view-header");
  await expect(toolbar).toBeVisible();
  await expect(sessionHeader).toBeVisible();

  const heights = await page.evaluate(() => ({
    toolbar: document.querySelector(".conversation-toolbar")!.getBoundingClientRect().height,
    session: document.querySelector(".chat-view-header")!.getBoundingClientRect().height,
  }));
  expect(heights.toolbar).toBeLessThanOrEqual(48);
  expect(heights.session).toBeLessThanOrEqual(44);

  const backgrounds = await page.evaluate(() => [
    getComputedStyle(document.querySelector(".conversation-toolbar")!).backgroundColor,
    getComputedStyle(document.querySelector(".chat-view-header")!).backgroundColor,
  ]);
  expect(backgrounds[0]).toBe(backgrounds[1]);
});

test("empty-state starters are a scannable list, not a card grid", async ({ page }) => {
  await boot(page, 0, false);

  const starters = page.locator(".starter-btn");
  await expect(starters).toHaveCount(3);
  const boxes = await starters.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width };
    }),
  );
  // Stacked vertically and sharing the same left edge / width.
  expect(boxes[1].y).toBeGreaterThan(boxes[0].y + 20);
  expect(boxes[2].y).toBeGreaterThan(boxes[1].y + 20);
  expect(Math.abs(boxes[1].x - boxes[0].x)).toBeLessThan(2);
  expect(boxes[0].width).toBeGreaterThan(300);
});

test("user turns are right-aligned bubbles and assistant replies stay flat", async ({ page }) => {
  await boot(page, 0, false);

  await page.locator(".composer textarea").fill("Revamp the UX please");
  await page.locator(".composer textarea").press("Enter");
  await page.evaluate(() => {
    const q = (window as any).qa;
    q.agent({ kind: "turn_end", status: "completed", text: "Done — shell revamped." });
  });

  const user = page.locator(".msg.user");
  const assistant = page.locator(".msg.assistant");
  await expect(user).toBeVisible();
  await expect(assistant).toBeVisible();

  const geometry = await page.evaluate(() => {
    const u = document.querySelector(".msg.user")!.getBoundingClientRect();
    const aEl = document.querySelector(".msg.assistant")!;
    const a = aEl.getBoundingClientRect();
    const cs = getComputedStyle(document.querySelector(".msg.user")!);
    return {
      userRight: u.right,
      userLeft: u.left,
      userWidth: u.width,
      assistantLeft: a.left,
      assistantWidth: a.width,
      borderLeft: cs.borderLeftWidth,
      assistantBg: getComputedStyle(aEl).backgroundColor,
    };
  });
  // Bubble sits in the right-hand part of the column and is narrower than it.
  expect(geometry.userRight - geometry.assistantLeft).toBeGreaterThan(geometry.assistantWidth * 0.75);
  expect(geometry.userLeft - geometry.assistantLeft).toBeGreaterThan(geometry.assistantWidth * 0.15);
  expect(geometry.userWidth).toBeLessThan(geometry.assistantWidth * 0.85);
  expect(geometry.borderLeft).toBe("1px");
  expect(geometry.assistantBg).toBe("rgba(0, 0, 0, 0)");

  const send = page.getByRole("button", { name: "Send", exact: true });
  const sendBox = await send.evaluate((el) => el.getBoundingClientRect().height);
  expect(sendBox).toBeGreaterThanOrEqual(34);

  const axe = await new AxeBuilder({ page }).include(".chat-scroll").include(".composer").analyze();
  expect(axe.violations).toEqual([]);
});

test("revamped shell has no horizontal overflow on a narrow window", async ({ page }) => {
  await boot(page, 0, false);
  await page.setViewportSize({ width: 760, height: 560 });
  expect(
    await page.locator(".conversation-pane").evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await expect(page.locator(".composer textarea")).toBeInViewport();
});
