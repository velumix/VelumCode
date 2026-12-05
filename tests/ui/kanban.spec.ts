import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { boot } from "./fixture";
test("planning flags overdue and blocked tasks, then restores deleted prerequisites", async ({page}) => {
  await boot(page);
  await page.getByRole("button",{name:"Kanban",exact:true}).click();
  await add(page,"Build API");
  await add(page,"Review API","Review");
  await page.getByRole("button",{name:"Review API",exact:true}).click();
  await page.getByLabel("Due date").fill("2020-01-01");
  await page.getByRole("checkbox",{name:/Build API/}).check();
  await page.getByRole("button",{name:"Save task",exact:true}).click();
  await expect(page.locator(".kanban-triage")).toContainText("Needs you:");
  await expect(page.locator(".kanban-triage")).toContainText("1 in review");
  await expect(page.locator(".kanban-triage")).toContainText("1 overdue");
  await page.getByRole("button",{name:/Open Needs attention/}).click();
  await expect(page.locator(".kanban-card")).toHaveCount(1);
  await expect(page.locator(".kanban-card")).toContainText("Overdue");
  await expect(page.getByRole("button",{name:/Work on this/})).toBeDisabled();
  await expect(page.getByRole("button",{name:/Mark done/})).toBeDisabled();
  await page.getByRole("button",{name:"Board",exact:true}).click();
  await page.getByRole("button",{name:"Build API",exact:true}).click();
  await page.getByRole("button",{name:"Delete task",exact:true}).click();
  await page.getByRole("button",{name:"Move to Trash",exact:true}).click();
  await page.getByRole("button",{name:/Trash 1/}).click();
  await expect(page.getByText("Restoring keeps their details",{exact:false})).toBeVisible();
  await page.getByRole("button",{name:"Restore Build API",exact:true}).click();
  await page.getByRole("button",{name:"Board",exact:true}).click();
  await page.getByLabel("Move Build API",{exact:true}).selectOption("done");
  await page.locator(".kanban-views").getByRole("button",{name:/Needs attention/}).click();
  await expect(page.getByRole("button",{name:/Mark done/})).toBeEnabled();
  await page.getByRole("button",{name:/Mark done/}).click();
  await expect(page.getByText("Nothing needs attention right now.")).toBeVisible();
  expect((await new AxeBuilder({page}).include(".kanban-panel").analyze()).violations).toEqual([]);
});
test("Trash survives reopening and requires confirmation for permanent deletion",async({page})=>{
  await boot(page);await page.getByRole("button",{name:"Kanban",exact:true}).click();
  await add(page,"Recoverable task");
  await page.getByRole("button",{name:"Recoverable task",exact:true}).click();
  await page.getByRole("button",{name:"Delete task",exact:true}).click();
  await page.getByRole("button",{name:"Move to Trash",exact:true}).click();
  await page.getByRole("button",{name:"Close Kanban"}).click();await page.reload();
  await page.getByRole("button",{name:"Kanban",exact:true}).click();
  await page.getByRole("button",{name:/Trash 1/}).click();
  await expect(page.getByRole("heading",{name:"Recoverable task"})).toBeVisible();
  await page.getByRole("button",{name:"Delete permanently",exact:true}).click();
  await page.getByRole("button",{name:"Keep in Trash",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Recoverable task"})).toBeVisible();
  await page.getByRole("button",{name:"Delete permanently",exact:true}).click();
  await page.getByRole("button",{name:"Confirm permanent deletion",exact:true}).click();
  await expect(page.getByText("Trash is empty.")).toBeVisible();
});
async function add(page: Page, title: string, column = "Backlog") {
  await page
    .getByRole("button", { name: `Add task to ${column}`, exact: true })
    .click();
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page
    .getByLabel("Details", { exact: true })
    .fill("Acceptance criteria and useful context.");
  await page.getByRole("button", { name: "Save task", exact: true }).click();
  await expect(
    page.getByRole("button", { name: title, exact: true }),
  ).toBeVisible();
}
test("Kanban creates, edits, moves, reorders, searches and persists tasks", async ({
  page,
}) => {
  await boot(page);
  expect(
    await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .some((r) => r.name.includes("KanbanPanel")),
    ),
  ).toBe(false);
  await page.getByRole("button", { name: "Kanban", exact: true }).click();
  await add(page, "Improve onboarding");
  await add(page, "Fix reconnect");
  await page
    .getByRole("button", { name: "Move Fix reconnect up", exact: true })
    .click();
  await expect(page.locator(".backlog .kanban-card-title").first()).toHaveText(
    "Fix reconnect",
  );
  await page
    .getByLabel("Move Fix reconnect", { exact: true })
    .selectOption("progress");
  await expect(page.locator(".progress .kanban-card-title")).toHaveText(
    "Fix reconnect",
  );
  await page
    .getByRole("button", { name: "Fix reconnect", exact: true })
    .click();
  await page.getByLabel("Task priority").selectOption("high");
  await page.getByRole("button", { name: "Save task", exact: true }).click();
  await page.getByLabel("Search tasks").fill("reconnect");
  await expect(page.locator(".kanban-card")).toHaveCount(1);
  await page.getByLabel("Search tasks").fill("");
  expect(
    (await new AxeBuilder({ page }).include(".kanban-panel").analyze())
      .violations,
  ).toEqual([]);
  await page.screenshot({
    path: ".qa/kanban-desktop.png",
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Close Kanban" }).click();
  await page.reload();
  await page.getByRole("button", { name: "Kanban", exact: true }).click();
  await expect(page.locator(".progress .kanban-priority")).toHaveText(
    "High priority",
  );
  await page.locator(".progress .kanban-card").dragTo(page.locator(".done"));
  await expect(page.locator(".done .kanban-card-title")).toHaveText(
    "Fix reconnect",
  );
  await page
    .getByRole("button", { name: "Fix reconnect", exact: true })
    .click();
  await page.getByRole("button", { name: "Delete task", exact: true }).click();
  await page.getByRole("button", { name: "Move to Trash", exact:true }).click();
  await expect(page.locator(".kanban-card")).toHaveCount(1);
});
test("Kanban preserves unsaved edits through a conflict and protects dismissal", async ({
  page,
}) => {
  await boot(page);
  await page.getByRole("button", { name: "Kanban", exact: true }).click();
  await add(page, "Keep edits");
  await page.getByRole("button", { name: "Keep edits", exact: true }).click();
  await page.getByLabel("Title", { exact: true }).fill("New title");
  await page.evaluate(() => ((window as any).qa.boardConflict = true));
  await page.getByRole("button", { name: "Save task", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(
    "changed on another screen",
  );
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "New title",
  );
  await page.keyboard.press("Escape");
  await expect(
    page.getByText("Discard your unsaved card changes?"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Keep editing" }).click();
  await page.evaluate(() => ((window as any).qa.boardConflict = false));
  await page.getByRole("button", { name: "Save task", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "New title", exact: true }),
  ).toBeVisible();
});
test("Work on this opens a fresh draft without sending or changing the old one", async ({
  page,
}) => {
  await boot(page);
  await page
    .locator(".chat-wrap:not(.hidden) textarea")
    .fill("Existing conversation draft");
  await page.getByRole("button", { name: "Kanban", exact: true }).click();
  await add(page, "Implement search");
  await page
    .getByRole("button", { name: "Work on this", exact: false })
    .click();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.locator(".chat-wrap:not(.hidden) textarea")).toHaveValue(
    /Work on this task: Implement search/,
  );
  expect(
    await page.evaluate(() =>
      (window as any).qa.calls.some((c: any) => c.cmd === "agent_send"),
    ),
  ).toBe(false);
  await page.getByRole("tab").first().click();
  await expect(page.locator(".chat-wrap:not(.hidden) textarea")).toHaveValue(
    "Existing conversation draft",
  );
});
test("Quick-add, priority filter, and card-body click refine board flow", async ({
  page,
}) => {
  await boot(page);
  await page.getByRole("button", { name: "Kanban", exact: true }).click();
  await expect(
    page.getByRole("button", { name: /Sun City/ }),
  ).toHaveCount(0);
  await page.getByLabel("Quick add to Backlog").fill("Quick win");
  await page
    .getByRole("button", { name: "Quick add task to Backlog", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Quick win", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Title", { exact: true })).toHaveCount(0);
  await add(page, "Urgent fix");
  await page.getByRole("button", { name: "Urgent fix", exact: true }).click();
  await page.getByLabel("Task priority").selectOption("high");
  await page.getByRole("button", { name: "Save task", exact: true }).click();
  await page.getByLabel("Filter by priority").selectOption("high");
  await expect(page.locator(".kanban-card")).toHaveCount(1);
  await expect(page.locator(".kanban-card")).toContainText("Urgent fix");
  await page.getByLabel("Filter by priority").selectOption("");
  await expect(page.locator(".kanban-card")).toHaveCount(2);
  await page.locator(".backlog .kanban-card p").first().click();
  await expect(page.getByLabel("Title", { exact: true })).toBeVisible();
  expect(
    (await new AxeBuilder({ page }).include(".kanban-panel").analyze())
      .violations,
  ).toEqual([]);
});
test("Bulk actions clear done tasks, clear all tasks, and empty trash with confirmation", async ({
  page,
}) => {
  await boot(page);
  await page.getByRole("button", { name: "Kanban", exact: true }).click();
  await add(page, "Shipped task", "Done");
  await add(page, "Open task one");
  await add(page, "Open task two");
  await page.getByRole("button", { name: "Clear done", exact: true }).click();
  await page.getByRole("button", { name: "Move Done to Trash", exact: true }).click();
  await expect(page.locator(".kanban-card")).toHaveCount(2);
  await expect(page.getByRole("button", { name: /Trash 1/ })).toBeVisible();

  await page.getByRole("button", { name: "Clear all", exact: true }).click();
  await page.getByRole("button", { name: "Keep tasks", exact: true }).click();
  await expect(page.locator(".kanban-card")).toHaveCount(2);

  await page.getByRole("button", { name: "Clear all", exact: true }).click();
  await page.getByRole("button", { name: "Move all to Trash", exact: true }).click();
  await expect(page.locator(".kanban-card")).toHaveCount(0);
  await page.getByRole("button", { name: /Trash 3/ }).click();
  await page.getByRole("button", { name: "Empty trash", exact: true }).click();
  expect(
    (await new AxeBuilder({ page }).include(".kanban-panel").analyze()).violations,
  ).toEqual([]);
  await page.getByRole("button", { name: "Confirm empty trash", exact: true }).click();
  await expect(page.getByText("Trash is empty.")).toBeVisible();
});
