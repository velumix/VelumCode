import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { boot } from "./fixture";

test("conversation toolbar is streamlined, informative, and accessible", async ({ page }) => {
  await boot(page);

  // 1. Toolbar structure and heading
  const toolbar = page.locator(".conversation-toolbar");
  await expect(toolbar).toBeVisible();
  const heading = toolbar.locator(".conversation-heading h1");
  await expect(heading).toBeVisible();
  await expect(heading).toContainText("New conversation");

  // Verify redundant static text is gone
  await expect(toolbar.locator(".section-label")).toHaveCount(0);

  // 2. Toolbar controls
  await expect(toolbar.getByRole("group", { name: "Tab mode" })).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "Memory" })).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "Git branches and diff" })).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "Restart" })).toBeVisible();

  // 3. Accessibility check
  const axe = await new AxeBuilder({ page }).include(".conversation-toolbar").analyze();
  expect(axe.violations).toEqual([]);
});

test("statusbar footer displays tray pill, notification toggle, and passes accessibility", async ({ page }) => {
  await boot(page);

  const statusbar = page.locator(".statusbar");
  await expect(statusbar).toBeVisible();

  // Tray pill
  const trayPill = statusbar.locator(".footer-tray-pill");
  await expect(trayPill).toBeVisible();
  await expect(trayPill).toContainText("Tray");
  await expect(trayPill).toHaveAttribute("title", /system tray/i);

  // Notification toggle
  const notifToggle = statusbar.getByRole("button", { name: "Background notifications", exact: true });
  await expect(notifToggle).toBeVisible();
  await expect(notifToggle).toHaveText(/Alerts|Muted/);

  // Accessibility check
  const axe = await new AxeBuilder({ page }).include(".statusbar").analyze();
  expect(axe.violations).toEqual([]);
});

test("tool execution cards show duration telemetry and 1-click copy action", async ({ page }) => {
  await boot(page);

  // Send a prompt so the conversation begins
  await page.locator(".composer textarea").fill("Show diff");
  await page.locator(".composer textarea").press("Enter");

  // Simulate a tool execution with output
  await page.evaluate(() => {
    const q = (window as any).qa;
    q.agent({ kind: "tool_start", task_id: "task-test-1", name: "git_diff" });
    q.agent({ kind: "tool_delta", task_id: "task-test-1", text: "diff --git a/file.ts b/file.ts\n+console.log('polished');" });
    q.agent({ kind: "tool_end", task_id: "task-test-1", status: "completed" });
    q.agent({ kind: "turn_end", status: "completed", text: "Here is the diff." });
  });

  // Expand agent activity to reveal the tool card
  await page.locator(".activity-toggle").click();

  const toolCard = page.locator(".tool-card");
  await expect(toolCard).toBeVisible();

  // Check tool name and status
  await expect(toolCard.locator(".tool-name")).toContainText(/Git [Dd]iff/);
  await expect(toolCard.locator(".tool-status")).toHaveText("completed");

  // Check duration badge
  const duration = toolCard.locator(".tool-duration");
  await expect(duration).toBeVisible();
  await expect(duration).toHaveText(/ms|s/);

  // Click to open tool output
  await toolCard.locator(".tool-head").click();
  const output = toolCard.locator(".tool-output");
  await expect(output).toBeVisible();
  await expect(output).toContainText("diff --git a/file.ts");

  // Check copy button
  const copyBtn = toolCard.locator(".tool-output-copy");
  await expect(copyBtn).toBeVisible();
  await expect(copyBtn).toContainText("Copy");

  // Click copy and verify feedback
  await copyBtn.click();
  await expect(copyBtn).toContainText("Copied");

  // Accessibility check on tool card
  const axe = await new AxeBuilder({ page }).include(".tool-card").analyze();
  expect(axe.violations).toEqual([]);
});

test("unified header hierarchy, assistant summary pill, and chat view mode toggle pass accessibility", async ({ page }) => {
  await boot(page);

  // 1. Assistant summary pill bar
  const assistantSummary = page.locator(".assistant-summary");
  await expect(assistantSummary).toBeVisible();
  await expect(assistantSummary.locator(".assistant-summary-provider")).toBeVisible();
  await expect(assistantSummary.locator(".assistant-summary-model")).toBeVisible();

  // 2. Chat view header with bot pill and mode toggle
  const chatHeader = page.locator(".chat-view-header");
  await expect(chatHeader).toBeVisible();
  await expect(chatHeader.locator(".cv-bot-pill")).toBeVisible();

  const modeToggle = chatHeader.locator(".cv-mode-toggle");
  await expect(modeToggle).toBeVisible();
  const streamBtn = modeToggle.getByRole("button", { name: "Stream" });
  const splitBtn = modeToggle.getByRole("button", { name: "Split" });
  const dashBtn = modeToggle.getByRole("button", { name: "Dashboard" });

  await expect(streamBtn).toBeVisible();
  await expect(splitBtn).toBeVisible();
  await expect(dashBtn).toBeVisible();

  // 3. Switch to Split mode
  await splitBtn.click();
  await expect(splitBtn).toHaveClass(/active/);
  await expect(page.locator(".chat-main-area")).toHaveClass(/mode-split/);

  // Switch back to Stream mode
  await streamBtn.click();
  await expect(streamBtn).toHaveClass(/active/);

  // 4. Accessibility check
  const axe = await new AxeBuilder({ page }).include(".assistant-summary").include(".chat-view-header").analyze();
  expect(axe.violations).toEqual([]);
});

test("mission dashboard tools log tab provides category filters, command search, and copy", async ({ page }) => {
  await boot(page);

  // Send a prompt
  await page.locator(".composer textarea").fill("Run build and test");
  await page.locator(".composer textarea").press("Enter");

  // Push several tool events (shell, file, git) with detail
  await page.evaluate(() => {
    const q = (window as any).qa;
    q.agent({ kind: "tool_start", task_id: "t-1", name: "run_command", detail: "npm run build" });
    q.agent({ kind: "tool_delta", task_id: "t-1", text: "vite v8.3.1 building client\nbuilt in 450ms" });
    q.agent({ kind: "tool_end", task_id: "t-1", status: "completed" });

    q.agent({ kind: "tool_start", task_id: "t-2", name: "inspect_file", detail: "src/App.tsx" });
    q.agent({ kind: "tool_delta", task_id: "t-2", text: "import React from 'react';" });
    q.agent({ kind: "tool_end", task_id: "t-2", status: "completed" });

    q.agent({ kind: "tool_start", task_id: "t-3", name: "git_diff", detail: "package.json" });
    q.agent({ kind: "tool_delta", task_id: "t-3", text: "diff --git a/package.json" });
    q.agent({ kind: "tool_end", task_id: "t-3", status: "completed" });

    q.agent({ kind: "turn_end", status: "completed", text: "Done running build." });
  });

  // Switch to Split mode to reveal SessionDashboard
  const splitBtn = page.locator(".chat-view-header .cv-mode-toggle").getByRole("button", { name: "Split" });
  await splitBtn.click();
  const dashboard = page.locator(".session-dashboard");
  await expect(dashboard).toBeVisible();

  // Switch to Tools Log tab
  const toolsTabBtn = dashboard.getByRole("tab", { name: /Tools Log/ });
  await toolsTabBtn.click();

  // Verify activity toolbar & filter pills
  const toolbar = dashboard.locator(".sd-activity-toolbar");
  await expect(toolbar).toBeVisible();
  const filterPills = toolbar.locator(".sd-filter-pill");
  await expect(filterPills.first()).toContainText("All");

  // Verify tool items have category badges and command chips
  const items = dashboard.locator(".sd-activity-item");
  await expect(items).toHaveCount(3);
  await expect(items.first().locator(".sd-tool-type-badge")).toContainText("CMD");
  await expect(items.first().locator(".sd-tool-cmd-chip")).toHaveText("npm run build");

  // Search filter test
  const searchInput = dashboard.locator(".sd-activity-search-input");
  await searchInput.fill("App.tsx");
  await expect(items).toHaveCount(1);
  await expect(items.first().locator(".sd-tool-cmd-chip")).toHaveText("src/App.tsx");
  await searchInput.fill("");
  await expect(items).toHaveCount(3);

  // Expand item and check target row
  await items.first().locator(".sd-activity-toggle-btn").click();
  await expect(dashboard.locator(".sd-activity-target-row")).toBeVisible();
  await expect(dashboard.locator(".sd-target-code")).toHaveText("npm run build");

  // Check 1-click copy action inside activity item
  const copyBtn = items.first().locator(".sd-copy-btn");
  await expect(copyBtn).toBeVisible();
  await copyBtn.click();
  await expect(copyBtn).toContainText("Copied");

  // Accessibility check on tools pane
  const axe = await new AxeBuilder({ page }).include(".sd-activity-pane").analyze();
  expect(axe.violations).toEqual([]);
});

test("minimal chat shows no turn scorecard across turns", async ({ page }) => {
  await boot(page);

  // Send turn 1
  await page.locator(".composer textarea").fill("First message");
  await page.locator(".composer textarea").press("Enter");

  await page.evaluate(() => {
    const q = (window as any).qa;
    q.agent({ kind: "tool_start", task_id: "t-turn1", name: "inspect_file", detail: "src/first.ts" });
    q.agent({ kind: "tool_delta", task_id: "t-turn1", text: "ok" });
    q.agent({ kind: "tool_end", task_id: "t-turn1", status: "completed" });
    q.agent({ kind: "turn_end", status: "completed", text: "First reply." });
  });

  // Minimal chat (9579ef9): turn metadata renders as activity cards, never a scorecard
  await expect(page.locator(".turn-scorecard")).toHaveCount(0);

  // Send turn 2
  await page.locator(".composer textarea").fill("Second message");
  await page.locator(".composer textarea").press("Enter");

  await page.evaluate(() => {
    const q = (window as any).qa;
    q.agent({ kind: "turn_end", status: "completed", text: "Second reply." });
  });

  // No scorecard on any turn of the conversation
  await expect(page.locator(".turn-scorecard")).toHaveCount(0);

  // Verify older assistant message does not have repetitive handoff buttons
  const assistantMsgs = page.locator(".msg.assistant");
  await expect(assistantMsgs).toHaveCount(2);
  await expect(assistantMsgs.first().locator(".turn-handoff-row")).toHaveCount(0);

  // Message header action buttons use .msg-action-btn with accessible labels
  const rememberBtns = page.locator(".msg-action-btn");
  await expect(rememberBtns.first()).toBeVisible();
  await expect(rememberBtns.first()).toHaveAttribute("aria-label", /Remember/);

  // Accessibility check on chat scroll with multiple turns
  const axe = await new AxeBuilder({ page }).include(".chat-scroll").analyze();
  expect(axe.violations).toEqual([]);
});

test("user can attach photo in chat, preview it, remove it, send it, and inspect in lightbox modal", async ({ page }) => {
  await boot(page);

  // 1. Verify "Attach photo" button is present and accessible
  const attachBtn = page.getByRole("button", { name: "Attach photo" });
  await expect(attachBtn).toBeVisible();

  // 2. Set an image file via the hidden input
  const fileInput = page.locator(".composer input[type='file']");
  await fileInput.setInputFiles({
    name: "screenshot.png",
    mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
  });

  // 3. Verify composer preview appears with filename and thumbnail
  const preview = page.locator(".composer-attachment-preview");
  await expect(preview).toBeVisible();
  await expect(preview.locator(".attachment-name")).toHaveText("screenshot.png");
  await expect(preview.locator(".attachment-thumb")).toBeVisible();

  // Test remove attachment
  const removeBtn = preview.locator(".attachment-remove-btn");
  await expect(removeBtn).toBeVisible();
  await removeBtn.click();
  await expect(preview).not.toBeVisible();

  // Attach again to send
  await fileInput.setInputFiles({
    name: "diagram.png",
    mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
  });
  await expect(preview).toBeVisible();
  await expect(preview.locator(".attachment-name")).toHaveText("diagram.png");

  // Type a prompt and send
  await page.locator(".composer textarea").fill("Analyze this architecture diagram");
  await page.locator(".composer textarea").press("Enter");

  // Verify attachment preview clears from composer
  await expect(preview).not.toBeVisible();

  // 4. Verify user message bubble renders attachment card with thumbnail
  const userMsg = page.locator(".msg.user");
  await expect(userMsg).toBeVisible();
  const attachmentCard = userMsg.locator(".msg-attachment-card");
  await expect(attachmentCard).toBeVisible();
  await expect(attachmentCard.locator(".msg-attachment-thumb")).toBeVisible();
  await expect(attachmentCard.locator(".msg-attachment-name")).toHaveText("diagram.png");

  // Verify message text doesn't display raw bracket metadata
  const msgBody = userMsg.locator("pre");
  await expect(msgBody).toHaveText("Analyze this architecture diagram");

  // 5. Click the image card thumbnail to open lightbox modal
  await attachmentCard.locator(".msg-attachment-thumb-btn").click();
  const lightbox = page.locator(".image-lightbox-scrim");
  await expect(lightbox).toBeVisible();
  await expect(lightbox.locator(".image-lightbox-img")).toBeVisible();

  // Close lightbox modal
  const closeBtn = lightbox.locator(".image-lightbox-close");
  await expect(closeBtn).toBeVisible();
  await closeBtn.click();
  await expect(lightbox).not.toBeVisible();

  // 6. Accessibility check
  const axe = await new AxeBuilder({ page }).include(".composer").include(".msg.user").analyze();
  expect(axe.violations).toEqual([]);
});

test("interactive chat renders syntax highlighting, file chips, collapsed activity pills, swarm cards, and inline prompt edit", async ({ page }) => {
  await boot(page);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);

  await page.locator(".composer textarea").fill("Update App and run swarm");
  await page.locator(".composer textarea").press("Enter");

  await page.evaluate(() => {
    const q = (window as any).qa;
    q.agent({
      kind: "tool_start",
      task_id: "t-edit",
      name: "edit_file",
      detail: "src/App.tsx",
      input: { path: "src/App.tsx", old_text: "const a = 1;", new_text: "const a = 2;\nconst b = 3;" },
    });
    q.agent({ kind: "tool_end", task_id: "t-edit", status: "completed" });
    q.agent({
      kind: "tool_start",
      task_id: "t-swarm",
      name: "run_swarm",
      detail: "2 workers",
    });
    q.agent({
      kind: "tool_result",
      task_id: "t-swarm",
      text: JSON.stringify({
        swarm_id: "swarm-1",
        workers: [
          { name: "auditor", provider: "bonsai-fast", status: "completed", elapsed_sec: 1.2, response: "No issues found." },
          { name: "reviewer", provider: "claude", status: "completed", elapsed_sec: 2.1, response: "Approved cleanly." },
        ],
      }),
    });
    q.agent({ kind: "tool_end", task_id: "t-swarm", status: "completed" });
    q.agent({
      kind: "assistant_delta",
      text: "Updated `src/App.tsx`.\n\n```ts\nconst answer = 42;\n```\n\n> [!TIP] Verified both files.",
    });
    q.agent({ kind: "turn_end", status: "completed" });
  });

  // Collapsed activity shows touched file pill & swarm badge while .tool-card count remains 0
  const activity = page.getByRole("region", { name: "Agent activity" });
  await expect(activity.locator(".activity-file-pill")).toContainText("App.tsx");
  await expect(activity.locator(".activity-swarm-pill")).toContainText("Swarm");
  await expect(page.locator(".tool-card")).toHaveCount(0);

  // Expand activity and check Swarm Worker cards
  await activity.locator(".activity-toggle").click();
  await expect(page.locator(".swarm-worker-card")).toHaveCount(2);
  await expect(page.locator(".swarm-worker-card").first()).toContainText("bonsai-fast");

  // Syntax highlight token rendered while Copy still copies exact raw code
  await expect(page.locator(".md-code .tok-kw").first()).toHaveText("const");
  await page.locator(".md-copy").click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("const answer = 42;");

  // Inline file chip opens Split Studio Diff
  await page.locator(".msg.assistant .md-file-chip").first().click();
  await expect(page.locator(".chat-main-area")).toHaveClass(/mode-split/);
  await expect(page.locator(".session-dashboard")).toBeVisible();

  // Inline prompt edit & resend on user message
  await page.getByRole("button", { name: "Edit and resend message", exact: true }).click();
  await page.getByLabel("Edit prompt", { exact: true }).fill("Edited follow-up prompt");
  await page.getByRole("button", { name: "Send updated prompt", exact: true }).click();
  await page.evaluate(() => (window as any).qa.agent({ kind: "turn_end", status: "completed", text: "Second reply" }));
  await expect(page.locator(".msg.user").last()).toContainText("Edited follow-up prompt");

  // Axe WCAG 2.1 AA verification across chat stream + composer
  const axe = await new AxeBuilder({ page })
    .include(".chat-scroll")
    .include(".composer")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(axe.violations).toEqual([]);
});

test("multi-step turns deduplicate assistant headers, response actions, and tool card chrome", async ({ page }) => {
  await boot(page);

  await page.locator(".composer textarea").fill("Run the tests and apply the fix");
  await page.locator(".composer textarea").press("Enter");

  await page.evaluate(() => {
    const q = (window as any).qa;
    q.agent({ kind: "assistant_delta", text: "Running the build and test suites now." });
    q.agent({ kind: "tool_start", task_id: "t-sh1", name: "run_command", detail: "npm run build" });
    q.agent({ kind: "tool_end", task_id: "t-sh1", status: "completed" });
    q.agent({ kind: "tool_start", task_id: "t-sh2", name: "run_command", detail: "cargo test" });
    q.agent({ kind: "tool_end", task_id: "t-sh2", status: "completed" });
    q.agent({ kind: "assistant_delta", text: "All unit tests passed. Checking final lint." });
    q.agent({
      kind: "tool_start",
      task_id: "t-edit1",
      name: "edit_file",
      detail: "src/App.tsx",
      input: { path: "src/App.tsx", old_text: "const a = 1;", new_text: "const a = 2;" },
    });
    q.agent({ kind: "tool_end", task_id: "t-edit1", status: "completed" });
    q.agent({ kind: "assistant_delta", text: "Done — all checks passed." });
    q.agent({ kind: "turn_end", status: "completed" });
  });

  // Three assistant segments inside one turn share a single header and one trailing action bar.
  await expect(page.locator(".msg.assistant")).toHaveCount(3);
  await expect(page.locator(".msg.assistant .message-header")).toHaveCount(1);
  await expect(page.locator(".msg.assistant.continuation")).toHaveCount(2);
  await expect(page.locator(".msg.assistant .response-actions")).toHaveCount(1);
  await expect(page.locator(".msg.assistant").last().locator(".response-actions")).toBeVisible();

  // Shell-only activity stays a single compact row; no redundant per-card Dashboard buttons.
  const activities = page.getByRole("region", { name: "Agent activity" });
  await expect(activities).toHaveCount(2);
  await expect(activities.first().locator(".activity-preview-strip")).toHaveCount(0);
  await expect(activities.first()).toContainText("Shell 2");
  await expect(activities.nth(1).locator(".activity-file-pill")).toContainText("App.tsx");
  await expect(page.locator(".activity-dashboard-btn")).toHaveCount(0);

  const axe = await new AxeBuilder({ page })
    .include(".chat-scroll")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(axe.violations).toEqual([]);
});
