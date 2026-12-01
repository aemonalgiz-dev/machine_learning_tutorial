import { expect, test, type Page } from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import catalog from "../lib/rewards/catalog.json";
import { expandedLessonById } from "../lib/lessons";
import { newJourneyProgress, updateJourneyProgress } from "../lib/journey-progress";
import { waitForAccountReady, waitForAccountSync } from "./helpers/account-backend";
import { mockLearningHabits } from "./helpers/learning-habits-backend";

const statistics = catalog.lessons.find(lesson => lesson.id === "statistics")!;
const quiz = statistics.quizzes[0];
async function openPreferences(page: Page) {
  await page.goto("/account#learning-reminders");
  await waitForAccountReady(page);
  await expect(page.getByTestId("learning-reminders").getByRole("checkbox", { name: "Email me a reminder", exact: true })).toBeVisible();
}
async function connectGuide(page: Page) {
  await page.locator('[data-piece="reading"] [data-socket="output"]').click();
  await page.locator('[data-piece="multiplier"] [data-input-port="0"]').click();
  await page.getByRole("button", { name: "Test all examples", exact: true }).click();
  await expect(page.getByTestId("construction-counter")).toHaveText("3 passed · 0 failed · 0 not run");
}
async function noHabitStorage(page: Page) {
  expect(await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter(key => /streak|reminder|learning-habit|learning-activity/i.test(key)))).toEqual([]);
}

test("guests can build without streak requests, reminder controls or invented day counts", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", request => { if (/\/account-api\/(streak|activity|learning-preferences)/.test(request.url())) requests.push(request.method()); });
  await page.route("**/account-api/**", route => route.fulfill({ json: { enabled: true, registrationEnabled: true, user: null } }));
  await page.goto("/lab/workshop-guide");
  await expect(page.getByTestId("learning-restore-guard")).toHaveCount(0);
  await connectGuide(page);
  await page.goto("/account#learning-streak");
  await expect(page.getByTestId("learning-streak")).toContainText("Sign in to save your streak.");
  await expect(page.getByTestId("learning-streak").getByText("Current streak", { exact: true })).toHaveCount(0);
  await expect(page.getByTestId("learning-reminders").getByRole("checkbox")).toHaveCount(0);
  expect(requests).toEqual([]);
  await noHabitStorage(page);
});

test("restored quiz, code and workshop progress adds no past or present learning day on visits", async ({ page }) => {
  const guide = updateJourneyProgress(newJourneyProgress("workshop-guide", "Getting started with Botie", "/lab/workshop-guide"), { type: "connected" }, 1_700_000_000_000);
  const backend = await mockLearningHabits(page, { activeDates: ["2026-10-27", "2026-10-28"], account: { progress: { done: { [statistics.href]: [quiz, ...statistics.practice] }, required: {} }, records: [{ key: "journey-progress:workshop-guide:v1", value: guide }] } });
  await page.goto("/account#learning-streak");
  await waitForAccountReady(page);
  const card = page.getByTestId("learning-streak");
  await expect(card.getByText("No activity recorded today.", { exact: true })).toBeVisible();
  await expect(card.locator("dl").getByText("0", { exact: true })).toBeVisible();
  await expect(card.locator('time[datetime="2026-10-28"]')).toHaveAttribute("aria-label", "October 28, 2026: activity recorded");
  for (const href of [`${statistics.href}#${quiz}`, `${statistics.href}#${statistics.practice[0]}`, "/lab/workshop-guide"]) {
    await page.goto(href); await waitForAccountReady(page);
  }
  expect(backend.state.activities).toEqual([]);
  expect([...backend.state.activeDates].sort()).toEqual(["2026-10-27", "2026-10-28"]);
  await noHabitStorage(page);
});

test("a real checked connection records today once even when the checks are run again", async ({ page }) => {
  const backend = await mockLearningHabits(page, { preferences: { timezone: "UTC", timezoneSet: false } });
  await page.goto("/lab/workshop-guide"); await waitForAccountReady(page);
  await connectGuide(page);
  await expect.poll(() => backend.state.activities.length).toBeGreaterThan(0);
  expect(backend.state.activities[0]).toMatchObject({ kind: "workshop", activityId: "workshop:workshop-guide:connected" });
  await page.getByRole("button", { name: "Test all examples", exact: true }).click();
  await expect(page.getByTestId("construction-counter")).toHaveText("3 passed · 0 failed · 0 not run");
  await page.goto("/account#learning-streak"); await waitForAccountReady(page);
  await expect(page.getByTestId("learning-streak")).toContainText("Activity recorded today.");
  expect(backend.snapshot()).toMatchObject({ currentDays: 1, longestDays: 1, activeToday: true });
  expect([...backend.state.activeDates]).toEqual(["2026-10-30"]);
  expect(backend.state.preferences.timezoneSet).toBe(true);
  await noHabitStorage(page);
});

test("a freshly worked quiz records a day and reopening its saved summary does not", async ({ page }) => {
  const backend = await mockLearningHabits(page);
  await page.goto(`${statistics.href}#${quiz}`); await waitForAccountReady(page);
  const section = page.locator(`section[id="${quiz}"]`);
  for (let index = 0; index < 5; index++) {
    await section.locator('div[role="radiogroup"], div[role="group"]').getByRole("button").first().click();
    const submit = section.getByRole("button", { name: "Submit this answer", exact: true });
    if (await submit.count()) await submit.click();
    await section.getByRole("button", { name: index === 4 ? "See how you did" : "Next question", exact: true }).click();
  }
  await expect.poll(() => backend.state.activities.filter(activity => activity.kind === "quiz").length).toBe(1);
  await waitForAccountSync(page);
  await page.reload(); await waitForAccountReady(page);
  await expect(section.getByRole("status", { name: "Botie's quiz summary" })).toBeVisible();
  expect(backend.state.activities.filter(activity => activity.kind === "quiz")).toHaveLength(1);
  expect(backend.snapshot().currentDays).toBe(1);
});

test("account A's fresh-answer flag cannot turn account B's restored quiz into a new learning day", async ({ page }) => {
  const backend = await mockLearningHabits(page, { account: { user: "reader-a" } });
  await page.goto(`${statistics.href}#${quiz}`); await waitForAccountReady(page);
  const section = page.locator(`section[id="${quiz}"]`);
  for (let index = 0; index < 5; index++) {
    await section.locator('div[role="radiogroup"], div[role="group"]').getByRole("button").first().click();
    const submit = section.getByRole("button", { name: "Submit this answer", exact: true });
    if (await submit.count()) await submit.click();
    if (index < 4) await section.getByRole("button", { name: "Next question", exact: true }).click();
  }
  await waitForAccountSync(page);
  const records = [...backend.account.records.values()].filter(record => record.key.startsWith(`quiz:${statistics.href}:${quiz}:`)).map(record => ({ key: record.key, value: structuredClone(record.value) }));
  expect(records).toHaveLength(1);
  expect(backend.state.activities).toEqual([]);
  await backend.switchAccount({ account: { user: "reader-b", records } });
  const switched = page.waitForResponse(response => new URL(response.url()).pathname === "/account-api/learning-preferences" && response.request().headers()["x-fitlab-account"] === "reader-b");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await (await switched).finished();
  await waitForAccountReady(page);
  await expect(section.getByRole("button", { name: "See how you did", exact: true })).toBeVisible();
  await section.getByRole("button", { name: "See how you did", exact: true }).click();
  await expect(section.getByRole("status", { name: "Botie's quiz summary" })).toBeVisible();
  await waitForAccountSync(page);
  expect(backend.state.activities).toEqual([]);
});

test("an unsynced activity retries with the same event ID and restores only the saved server day", async ({ page }) => {
  const backend = await mockLearningHabits(page); backend.state.activityFailure = true;
  await page.goto("/lab/workshop-guide"); await waitForAccountReady(page);
  await connectGuide(page);
  await expect.poll(() => backend.state.activityRequests.length).toBe(1);
  expect(backend.state.activities).toEqual([]);
  await page.getByTestId("account-sync").click();
  const card = page.getByTestId("learning-streak");
  await expect(card).toContainText("has not synced");
  backend.state.activityFailure = false;
  // A ready-account notification may finish recovery while the click is being
  // dispatched. Accept a disappearing button only when the saved day is shown.
  try { await card.getByRole("button", { name: "Try again", exact: true }).click({ timeout: 2_000 }); }
  catch { await expect(card).toContainText("Activity recorded today."); }
  await expect(card).toContainText("Activity recorded today.");
  expect(backend.state.activities).toHaveLength(1);
  // A ready-account notification can retry before the explicit button. Every
  // attempt must keep the original identity, with one accepted server day.
  expect(backend.state.activityRequests.length).toBeGreaterThanOrEqual(2);
  expect([...new Set(backend.state.activityRequests.map(activity => activity.eventId))]).toEqual([backend.state.activityRequests[0].eventId]);
  const settledRequests = backend.state.activityRequests.length;
  await page.reload(); await waitForAccountReady(page);
  await expect(card).toContainText("Activity recorded today.");
  expect(backend.state.activityRequests).toHaveLength(settledRequests);
  await noHabitStorage(page);
});

test("real Python failure and solution viewing give no day; a passing check does", async ({ page, context }) => {
  test.setTimeout(240_000);
  const backend = await mockLearningHabits(page);
  await context.route("https://cdn.jsdelivr.net/pyodide/v314.0.7/full/*.whl", async route => {
    try { const body = await readFile(path.join(process.cwd(), ".practice-checks", path.basename(new URL(route.request().url()).pathname))); await route.fulfill({ body, contentType: "application/zip", headers: { "access-control-allow-origin": "*" } }); }
    catch { await route.continue(); }
  });
  const lesson = expandedLessonById["numerical-stable-normalisation"];
  const metadata = catalog.lessons.find(entry => entry.id === lesson.id)!;
  const practiceId = metadata.practice[0];
  await page.goto(`${metadata.href}#${practiceId}`); await waitForAccountReady(page);
  const section = page.locator(`section[id="${practiceId}"]`), run = section.getByRole("button", { name: "Run tests", exact: true });
  await expect(section.locator(".cm-content")).toBeVisible();
  await run.click();
  await expect(section.getByLabel("Test counts")).toContainText(/[1-9]\d* failed/, { timeout: 120_000 });
  expect(backend.state.activities).toEqual([]);
  await section.getByRole("button", { name: "Show the worked solution", exact: true }).click();
  await section.getByRole("button", { name: "Replace editor with this solution", exact: true }).click();
  expect(backend.state.activities).toEqual([]);
  await run.click();
  await expect(section.getByText("All tests passed", { exact: true })).toBeVisible({ timeout: 120_000 });
  await expect.poll(() => backend.state.activities.filter(activity => activity.kind === "code").length).toBe(1);
  await waitForAccountSync(page);
  await page.reload(); await waitForAccountReady(page);
  await expect(section.locator(".cm-content")).toBeVisible();
  expect(backend.state.activities.filter(activity => activity.kind === "code")).toHaveLength(1);
  await noHabitStorage(page);
});

test("reminders stay off until the user toggles them, then save defaults and persist", async ({ page }) => {
  const backend = await mockLearningHabits(page, { preferences: { timezone: "UTC", timezoneSet: false } });
  await openPreferences(page);
  const card = page.getByTestId("learning-reminders"), toggle = card.getByRole("checkbox", { name: "Email me a reminder", exact: true });
  await expect(toggle).not.toBeChecked();
  await expect(card.getByLabel("Reminder hour")).toHaveCount(0);
  await expect(card.getByLabel("Time zone", { exact: true })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Save preferences", exact: true })).toHaveCount(0);
  expect(backend.state.preferenceRequests).toEqual([]);
  const browserZone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(card.getByText("Email reminders are on.", { exact: true })).toBeVisible();
  expect(backend.state.preferenceWrites).toEqual([{ remindersEnabled: true, timezone: browserZone, reminderHour: 18 }]);
  await page.reload(); await waitForAccountReady(page);
  await expect(toggle).toBeChecked();
  expect(backend.state.preferenceRequests).toHaveLength(1);
  await noHabitStorage(page);
});

test("toggling reminders preserves a previously saved time zone and hour", async ({ page }) => {
  const browserZone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const savedZone = browserZone === "Europe/London" ? "Asia/Tokyo" : "Europe/London";
  const backend = await mockLearningHabits(page, { preferences: { timezone: savedZone, timezoneSet: true, reminderHour: 9 } });
  await openPreferences(page);
  const toggle = page.getByTestId("learning-reminders").getByRole("checkbox", { name: "Email me a reminder", exact: true });
  expect(backend.state.preferenceRequests).toEqual([]);
  await toggle.click(); await expect(toggle).toBeChecked();
  await toggle.click(); await expect(toggle).not.toBeChecked();
  await expect.poll(() => backend.state.preferenceWrites).toEqual([
    { remindersEnabled: true, timezone: savedZone, reminderHour: 9 },
    { remindersEnabled: false, timezone: savedZone, reminderHour: 9 },
  ]);
});

for (const limitation of ["delivery", "verification"] as const) test(`${limitation} must be available before an off reminder can be enabled`, async ({ page }) => {
  const backend = await mockLearningHabits(page, { preferences: limitation === "delivery" ? { deliveryAvailable: false } : { emailVerified: false } });
  await openPreferences(page);
  const card = page.getByTestId("learning-reminders"), toggle = card.getByRole("checkbox", { name: "Email me a reminder", exact: true });
  await expect(toggle).toBeDisabled(); await expect(toggle).not.toBeChecked();
  expect(backend.state.preferenceRequests).toEqual([]);
});

test("an existing reminder turns off immediately even when delivery and email verification are unavailable", async ({ page }) => {
  const backend = await mockLearningHabits(page, { preferences: { remindersEnabled: true, deliveryAvailable: false, emailVerified: false } });
  await openPreferences(page);
  const card = page.getByTestId("learning-reminders"), toggle = card.getByRole("checkbox", { name: "Email me a reminder", exact: true });
  await expect(toggle).toBeChecked(); await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(card.getByText("Email reminders are off.", { exact: true })).toBeVisible();
  expect(backend.state.preferenceWrites).toEqual([{ remindersEnabled: false, timezone: "UTC", reminderHour: 18 }]);
});

test("a failed toggle restores the saved choice and can retry without duplicate pending writes", async ({ page }) => {
  const backend = await mockLearningHabits(page); backend.state.putFailure = true;
  await openPreferences(page);
  const card = page.getByTestId("learning-reminders"), toggle = card.getByRole("checkbox", { name: "Email me a reminder", exact: true });
  await toggle.click();
  await expect(card.getByRole("alert")).toContainText("Your preferences could not be saved right now.");
  await expect(toggle).not.toBeChecked(); await expect(toggle).toBeEnabled();
  expect(backend.state.preferenceWrites).toEqual([]);
  let release!: () => void;
  backend.state.putFailure = false; backend.state.delayPut = new Promise<void>(resolve => { release = resolve; });
  await toggle.click();
  await expect.poll(() => backend.state.preferenceRequests.length).toBe(2);
  await expect(toggle).toBeDisabled();
  expect(backend.state.preferences.remindersEnabled).toBe(false);
  release();
  await expect(toggle).toBeChecked(); await expect(toggle).toBeEnabled();
  await expect(card.getByRole("alert")).toHaveCount(0);
  await expect(card.getByText("Email reminders are on.", { exact: true })).toBeVisible();
  expect(backend.state.preferenceWrites).toEqual([{ remindersEnabled: true, timezone: "UTC", reminderHour: 18 }]);
});

test("invalid saved preferences do not invent a consent value and can be reloaded", async ({ page }) => {
  const backend = await mockLearningHabits(page);
  let invalid = true;
  await page.route("**/account-api/learning-preferences", route => invalid && route.request().method() === "GET"
    ? route.fulfill({ json: { account: backend.state.owner, preferences: { ...backend.state.preferences, reminderHour: 24 } } })
    : route.fallback());
  await page.goto("/account#learning-reminders"); await waitForAccountReady(page);
  const card = page.getByTestId("learning-reminders");
  await expect(card.getByRole("checkbox")).toHaveCount(0);
  await expect(card.getByRole("status")).toContainText("Your reminder settings could not be read.");
  expect(backend.state.preferenceRequests).toEqual([]);
  invalid = false; await card.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(card.getByRole("checkbox", { name: "Email me a reminder", exact: true })).not.toBeChecked();
  expect(backend.state.preferenceRequests).toEqual([]);
});

test("failed loading shows a retry and no zero-day placeholders", async ({ page }) => {
  const backend = await mockLearningHabits(page); backend.state.getFailure = true;
  await page.goto("/account#learning-streak"); await waitForAccountReady(page);
  const card = page.getByTestId("learning-streak");
  await expect(card).toContainText("Your learning days could not be loaded right now.");
  await expect(card.getByText("Current streak", { exact: true })).toHaveCount(0);
  backend.state.getFailure = false;
  await card.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(card.getByText("Current streak", { exact: true })).toBeVisible();
});

test("opting out finishes while the initial streak request is still pending", async ({ page }) => {
  const backend = await mockLearningHabits(page, { preferences: { remindersEnabled: true } });
  let release!: () => void;
  backend.state.delayStreak = new Promise<void>(resolve => { release = resolve; });
  try {
    await openPreferences(page);
    const streak = page.getByTestId("learning-streak"), reminders = page.getByTestId("learning-reminders");
    const toggle = reminders.getByRole("checkbox", { name: "Email me a reminder", exact: true });
    await expect(streak).toContainText("Loading streak");
    await expect(toggle).toBeChecked(); await expect(toggle).toBeEnabled();
    await toggle.click();
    await expect(reminders.getByText("Email reminders are off.", { exact: true })).toBeVisible();
    await expect(toggle).not.toBeChecked(); await expect(toggle).toBeEnabled();
    await expect(streak).toContainText("Loading streak");
    expect(backend.state.preferenceWrites).toEqual([{ remindersEnabled: false, timezone: "UTC", reminderHour: 18 }]);
  } finally {
    release();
  }
  await expect(page.getByTestId("learning-streak").getByText("Current streak", { exact: true })).toBeVisible();
});

test("a streak outage leaves reminder preferences available for opting out", async ({ page }) => {
  const backend = await mockLearningHabits(page, { preferences: { remindersEnabled: true } });
  await page.route("**/account-api/streak", route => route.request().method() === "GET"
    ? route.fulfill({ status: 503, json: { detail: "The streak service is temporarily unavailable." } })
    : route.fallback());
  await openPreferences(page);
  const streak = page.getByTestId("learning-streak"), reminders = page.getByTestId("learning-reminders");
  await expect(streak.getByRole("status")).toContainText("The streak service is temporarily unavailable.");
  await expect(streak.getByText("Current streak", { exact: true })).toHaveCount(0);
  const toggle = reminders.getByRole("checkbox", { name: "Email me a reminder", exact: true });
  await expect(toggle).toBeChecked(); await expect(toggle).toBeEnabled();
  await toggle.click(); await expect(toggle).not.toBeChecked();
  await expect(reminders.getByText("Email reminders are off.", { exact: true })).toBeVisible();
  expect(backend.state.preferences.remindersEnabled).toBe(false);
});

for (const status of [503, 404]) test(`a preferences ${status} response does not hide server-recorded streak days`, async ({ page }) => {
  await mockLearningHabits(page, { activeDates: ["2026-10-29", "2026-10-30"] });
  await page.route("**/account-api/learning-preferences", route => route.request().method() === "GET"
    ? route.fulfill({ status, json: { detail: "Reminder preferences are temporarily unavailable." } })
    : route.fallback());
  await page.goto("/account#learning-streak"); await waitForAccountReady(page);
  const streak = page.getByTestId("learning-streak"), reminders = page.getByTestId("learning-reminders");
  await expect(streak.getByText("Current streak", { exact: true })).toBeVisible();
  await expect(streak.getByRole("definition").first()).toHaveText("2 days");
  await expect(streak).toContainText("Activity recorded today.");
  await expect(reminders.getByRole("status")).toContainText(status === 404 ? "Email reminder settings are not available yet." : "Reminder preferences are temporarily unavailable.");
  await expect(reminders.getByRole("checkbox")).toHaveCount(0);
  await expect(reminders.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
});

test("a late account A read cannot replace account B's learning days or reminder choice", async ({ page }) => {
  const backend = await mockLearningHabits(page, { account: { user: "reader-a" }, activeDates: ["2026-10-29", "2026-10-30"], preferences: { remindersEnabled: true, timezone: "Asia/Tokyo" } });
  const first = backend.state;
  let release!: () => void, preferencesStarted = false;
  const delay = new Promise<void>(resolve => { release = resolve; }); first.delayStreak = delay;
  await page.route("**/account-api/learning-preferences", async route => {
    if (route.request().method() === "GET" && route.request().headers()["x-fitlab-account"] === "reader-a") {
      preferencesStarted = true; await delay;
      return route.fulfill({ json: { account: "reader-a", preferences: first.preferences } });
    }
    return route.fallback();
  });
  await page.goto("/account#learning-streak"); await waitForAccountReady(page);
  await expect.poll(() => preferencesStarted).toBe(true);
  await expect(page.getByTestId("learning-streak")).toContainText("Loading streak");
  await backend.switchAccount({ account: { user: "reader-b" }, preferences: { remindersEnabled: false, timezone: "Europe/London" } });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator('section[aria-label="Account"] strong')).toHaveText("reader-b");
  const toggle = page.getByTestId("learning-reminders").getByRole("checkbox", { name: "Email me a reminder", exact: true });
  await expect(toggle).not.toBeChecked();
  const oldResponses = ["streak", "learning-preferences"].map(endpoint => page.waitForResponse(response => new URL(response.url()).pathname === `/account-api/${endpoint}` && response.request().headers()["x-fitlab-account"] === "reader-a"));
  release(); await Promise.all(oldResponses.map(async response => (await response).finished()));
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(page.getByTestId("learning-streak").getByRole("definition").first()).toHaveText("0 days");
  await expect(page.getByTestId("learning-streak").locator('time[datetime="2026-10-29"]')).toHaveAttribute("aria-label", "October 29, 2026: no activity recorded");
  await expect(toggle).not.toBeChecked();
  expect(backend.state.preferenceWrites).toEqual([]);
});

test("a late account A toggle never changes account B's reminder choice or shows A's success", async ({ page }) => {
  const backend = await mockLearningHabits(page, { account: { user: "reader-a" } });
  await openPreferences(page);
  const card = page.getByTestId("learning-reminders"), toggle = card.getByRole("checkbox", { name: "Email me a reminder", exact: true });
  let release!: () => void; backend.state.delayPut = new Promise<void>(resolve => { release = resolve; });
  await toggle.click();
  await expect.poll(() => backend.state.preferenceRequests.length).toBe(1);
  await backend.switchAccount({ account: { user: "reader-b" }, preferences: { remindersEnabled: false, timezone: "Europe/London", reminderHour: 9 } });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator('section[aria-label="Account"] strong')).toHaveText("reader-b");
  await expect(toggle).not.toBeChecked(); await expect(toggle).toBeEnabled();
  const oldResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/account-api/learning-preferences" && response.request().method() === "PUT" && response.request().headers()["x-fitlab-account"] === "reader-a");
  release(); await (await oldResponse).finished();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(toggle).not.toBeChecked();
  await expect(card.getByText("Email reminders are on.", { exact: true })).toHaveCount(0);
  await expect(card.getByRole("alert")).toHaveCount(0);
  expect(backend.state.preferenceWrites).toEqual([]);
  expect(backend.state.preferences).toMatchObject({ remindersEnabled: false, timezone: "Europe/London", reminderHour: 9 });
});

test("server civil dates stay unchanged across browser time zones and cards fit at 320 pixels", async ({ page }) => {
  await mockLearningHabits(page, { activeDates: ["2026-10-29", "2026-10-30"], preferences: { timezone: "Pacific/Kiritimati" } });
  await openPreferences(page);
  const card = page.getByTestId("learning-streak");
  const screenshots = path.join(process.cwd(), ".practice-checks", "learning-habits-visual");
  await mkdir(screenshots, { recursive: true });
  await card.screenshot({ path: path.join(screenshots, "streak-account-desktop-test-data.png") });
  await page.getByTestId("learning-reminders").screenshot({ path: path.join(screenshots, "reminders-account-desktop-test-data.png") });
  await page.setViewportSize({ width: 320, height: 900 });
  await expect(card.locator('time[datetime="2026-10-30"]')).toHaveAttribute("aria-label", "October 30, 2026: activity recorded, today");
  await expect(card.locator('time[aria-current="date"]')).toHaveAttribute("datetime", "2026-10-30");
  for (const section of [card, page.getByTestId("learning-reminders")]) {
    const bounds = await section.boundingBox(); expect(bounds).not.toBeNull(); expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(321);
  }
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await card.screenshot({ path: path.join(screenshots, "streak-account-320-test-data.png") });
  await page.getByTestId("learning-reminders").screenshot({ path: path.join(screenshots, "reminders-account-320-test-data.png") });
  await page.goto("/"); await waitForAccountReady(page);
  const chip = page.getByTestId("rewards-chip");
  await expect(chip).toHaveCount(1);
  await expect(chip).toBeVisible();
  await expect(page.getByTestId("learning-rewards")).toHaveCount(0);
  await expect(page.getByTestId("learning-streak-compact")).toHaveCount(0);
  await expect(page.getByText("Next award", { exact: true })).toHaveCount(0);
  const bounds = await chip.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(321);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: path.join(screenshots, "home-compact-320-test-data.png") });
});

test("a streak error replaces the account count and offers a working retry", async ({ page }) => {
  const backend = await mockLearningHabits(page, { activeDates: ["2026-10-29"] });
  await page.goto("/account#learning-streak"); await waitForAccountReady(page);
  const card = page.getByTestId("learning-streak");
  await expect(card.getByText("Current streak", { exact: true })).toBeVisible();
  await expect(card).toContainText("No activity recorded today.");
  backend.state.getFailure = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(card.getByText("Current streak", { exact: true })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
  backend.state.getFailure = false;
  await card.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(card.getByText("Current streak", { exact: true })).toBeVisible();
  await expect(card).toContainText("No activity recorded today.");
});

test("an unsubscribe GET only checks the link; the explicit confirmation sends the POST", async ({ page }) => {
  const calls: { method: string; body: string | null }[] = [];
  await page.route("**/account-api/**", route => route.fulfill({ json: { enabled: false, user: null } }));
  await page.route("**/account-api/reminders/unsubscribe?*", route => {
    const request = route.request(); calls.push({ method: request.method(), body: request.postData() });
    return route.fulfill({ json: request.method() === "GET" ? { canUnsubscribe: true } : { ok: true } });
  });
  await page.goto("/account/reminders/unsubscribe?token=fixture-token");
  const stop = page.getByRole("button", { name: "Stop reminder emails", exact: true });
  await expect(stop).toBeEnabled();
  expect(calls.filter(call => call.method === "POST")).toEqual([]);
  await stop.click();
  await expect(page.getByRole("status")).toContainText("Reminder emails are off.");
  expect(calls.filter(call => call.method === "POST")).toEqual([{ method: "POST", body: "confirm=unsubscribe" }]);
});

test("an invalid unsubscribe link offers the account fallback and cannot send a POST", async ({ page }) => {
  const methods: string[] = [];
  await page.route("**/account-api/**", route => route.fulfill({ json: { enabled: false, user: null } }));
  await page.route("**/account-api/reminders/unsubscribe?*", route => { methods.push(route.request().method()); return route.fulfill({ status: 400, json: {} }); });
  await page.goto("/account/reminders/unsubscribe?token=invalid-fixture");
  await expect(page.getByRole("alert").filter({ hasText: "This link could not be checked" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open your account", exact: true })).toHaveAttribute("href", "/account");
  await expect(page.getByRole("button", { name: "Stop reminder emails", exact: true })).toBeDisabled();
  expect(methods.every(method => method === "GET")).toBe(true);
});
