import { test, expect } from "@playwright/test";
import { boot } from "./fixture";

// A looping animation at idle keeps the webview restyling, painting and
// compositing every frame. Idle Velum marks alone used ~70% of a core.
test("idle app runs no endless animations or per-frame layout", async ({ page }) => {
  await boot(page);
  await page.waitForTimeout(500);
  const looping = await page.evaluate(() => document.getAnimations()
    .filter(a => a.playState === "running" && a.effect?.getTiming().iterations === Infinity)
    .map(a => `${(a as CSSAnimation).animationName} on .${((a.effect as KeyframeEffect).target as Element | null)?.getAttribute("class")}`));
  expect(looping).toEqual([]);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const layouts = async () => (await cdp.send("Performance.getMetrics")).metrics.find(m => m.name === "LayoutCount")!.value;
  const before = await layouts();
  await page.waitForTimeout(1000);
  expect(await layouts() - before).toBeLessThan(5);
});
