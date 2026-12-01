import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { mockLearningHabits } from "./helpers/learning-habits-backend";
import { waitForAccountReady } from "./helpers/account-backend";
import { FREE_MEMBERSHIP } from "../lib/membership";
import { profileInitial } from "../lib/profile-avatar";

type PhotoUser = { id: string; name: string; email: string; avatarUrl: string; hasCustomAvatar: boolean };
type PhotoWrite = { owner: string; image: string; contentType?: string };
const providerPhoto = (id: string) => `https://identity.example.test/photos/${id}.png`;
function learner(id = "avatar-alice", name = "Alice Learner"): PhotoUser {
  return { id, name, email: `${id}@example.test`, avatarUrl: providerPhoto(id), hasCustomAvatar: false };
}

async function mockAvatars(page: Page, options: { guest?: boolean; brokenProvider?: boolean } = {}) {
  const first = learner();
  const habits = await mockLearningHabits(page, { account: { user: first.id } });
  const providerImage = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = 32;
    const context = canvas.getContext("2d")!; context.fillStyle = "#d5a427"; context.fillRect(0, 0, 32, 32);
    return canvas.toDataURL("image/png").split(",")[1];
  }), "base64");
  const service = {
    current: options.guest ? null as PhotoUser | null : first as PhotoUser | null,
    users: new Map([[first.id, first]]),
    photos: new Map<string, string>(),
    puts: [] as PhotoWrite[],
    deletes: [] as string[],
    imageReads: [] as { account: string | null; version: string | null }[],
    failPut: false,
    failDelete: false,
    delayPut: null as Promise<void> | null,
    revision: 0,
  };
  await page.route("https://identity.example.test/**", route => options.brokenProvider
    ? route.abort("failed")
    : route.fulfill({ contentType: "image/png", body: providerImage }));

  async function installProfileRoutes() {
    await page.route("**/account-api/session", route => route.fulfill({ json: {
      enabled: true, registrationEnabled: true, user: service.current, membership: FREE_MEMBERSHIP,
    } }));
    await page.route(/\/account-api\/profile\/avatar(?:\?.*)?$/, async route => {
      const request = route.request(), url = new URL(request.url()), method = request.method();
      if (method === "GET") {
        const account = url.searchParams.get("account"), version = url.searchParams.get("v");
        service.imageReads.push({ account, version });
        const image = account && account === service.current?.id ? service.photos.get(account) : null;
        return image ? route.fulfill({ contentType: "image/jpeg", body: Buffer.from(image.split(",")[1], "base64") })
          : route.fulfill({ status: 404 });
      }
      const owner = request.headers()["x-fitlab-account"];
      if (!owner || owner !== service.current?.id) return route.fulfill({ status: 409, json: {} });
      const original = service.users.get(owner)!;
      if (method === "PUT") {
        const body = request.postDataJSON();
        expect(Object.keys(body)).toEqual(["image"]);
        service.puts.push({ owner, image: body.image, contentType: request.headers()["content-type"] });
        const delay = service.delayPut; service.delayPut = null;
        if (delay) await delay;
        if (service.failPut) return route.fulfill({ status: 503, json: { detail: "Photo storage is temporarily unavailable." } });
        const saved = { ...original, avatarUrl: `/account-api/profile/avatar?account=${encodeURIComponent(owner)}&v=${++service.revision}`, hasCustomAvatar: true };
        service.photos.set(owner, body.image); service.users.set(owner, saved);
        if (service.current?.id === owner) service.current = saved;
        return route.fulfill({ json: { user: saved } });
      }
      if (method === "DELETE") {
        service.deletes.push(owner);
        if (service.failDelete) return route.fulfill({ status: 503, json: {} });
        const saved = { ...original, avatarUrl: providerPhoto(owner), hasCustomAvatar: false };
        service.photos.delete(owner); service.users.set(owner, saved); service.current = saved;
        return route.fulfill({ json: { user: saved } });
      }
      return route.fulfill({ status: 405 });
    });
  }
  await installProfileRoutes();
  return {
    service,
    async switchAccount(next: PhotoUser) {
      await habits.switchAccount({ account: { user: next.id } });
      service.current = next; service.users.set(next.id, next);
      await installProfileRoutes();
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    },
  };
}

const headerAvatar = (page: Page) => page.getByTestId("account-sync");
const photoEditor = (page: Page) => page.getByRole("region", { name: "Profile photo", exact: true });
async function openAccount(page: Page) {
  await page.goto("/account"); await waitForAccountReady(page);
  await expect(photoEditor(page).getByRole("button", { name: "Upload photo", exact: true })).toBeEnabled();
}
async function widePng(page: Page, info: TestInfo) {
  // The square center is green, while the outer quarters are red and blue.
  // A centered square crop stays green; stretching the full image would not.
  const data = await page.evaluate(() => {
    const canvas = document.createElement("canvas"); canvas.width = 600; canvas.height = 300;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#ff0000"; context.fillRect(0, 0, 150, 300);
    context.fillStyle = "#00ff00"; context.fillRect(150, 0, 300, 300);
    context.fillStyle = "#0000ff"; context.fillRect(450, 0, 150, 300);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  const folder = path.join(process.cwd(), ".practice-checks", "account-avatar-fixtures", createHash("sha256").update(info.testId).digest("hex").slice(0, 12));
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, "wide-profile.png"); await writeFile(file, Buffer.from(data, "base64")); return file;
}
async function choosePhoto(page: Page, file: string) {
  await expect(photoEditor(page).getByLabel("Choose a profile photo", { exact: true })).toHaveCount(1);
  const chooser = page.waitForEvent("filechooser");
  await photoEditor(page).getByRole("button", { name: "Upload photo", exact: true }).click();
  await (await chooser).setFiles(file);
  await expect(photoEditor(page).getByRole("img", { name: "Profile photo preview", exact: true })).toBeVisible();
  await expect(photoEditor(page).getByRole("button", { name: "Save photo", exact: true })).toBeEnabled();
  return photoEditor(page).getByTestId("avatar-preview").locator("img");
}
async function expectLoadedHeader(page: Page, source: string) {
  const image = headerAvatar(page).locator("img");
  await expect.poll(async () => {
    const value = await image.getAttribute("src");
    return value ? new URL(value, page.url()).href : null;
  }).toBe(new URL(source, page.url()).href);
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0)).toBe(true);
}
async function decodedImage(page: Page, data: string) {
  return page.evaluate(async source => {
    const image = new Image(); image.src = source; await image.decode();
    const canvas = document.createElement("canvas"); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d")!; context.drawImage(image, 0, 0);
    return { width: image.naturalWidth, height: image.naturalHeight, pixels: [8, 128, 247].map(x => [...context.getImageData(x, 128, 1, 1).data]) };
  }, data);
}

test("the guest account icon opens account access while XP remains a readout", async ({ page }) => {
  await mockAvatars(page, { guest: true });
  await page.goto("/"); await waitForAccountReady(page);
  const avatar = headerAvatar(page), xp = page.getByTestId("rewards-chip");
  await expect(avatar).toHaveAttribute("href", "/account");
  await expect(avatar).toHaveAccessibleName(/Your account.*Sign in/i);
  await expect(avatar.locator("svg")).toBeVisible();
  await expect(avatar.locator("img")).toHaveCount(0);
  await expect(xp).toContainText("0 XP");
  expect(await xp.evaluate(element => element.closest("a, button, [role=button], [role=link]") === null && (element as HTMLElement).tabIndex < 0)).toBe(true);
  await xp.click(); await expect(page).toHaveURL(/\/$/);
  await avatar.click(); await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await expect(photoEditor(page)).toHaveCount(0);
});

for (const width of [1280, 320]) {
  test(`theme and avatar stay ordered and usable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockAvatars(page);
    await page.goto("/"); await waitForAccountReady(page);
    await expectLoadedHeader(page, providerPhoto("avatar-alice"));
    const theme = page.getByRole("button", { name: /Switch to the .* theme/ });
    const a = await headerAvatar(page).boundingBox(), t = await theme.boundingBox();
    expect(a).not.toBeNull(); expect(t).not.toBeNull();
    expect(t!.x + t!.width).toBeLessThanOrEqual(a!.x);
    expect(Math.abs(t!.y + t!.height / 2 - a!.y - a!.height / 2)).toBeLessThan(2);
    expect(a!.x + a!.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const before = await page.locator("html").getAttribute("data-theme");
    await theme.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", before === "dark" ? "light" : "dark");
    await headerAvatar(page).click(); await expect(page).toHaveURL(/\/account$/);
  });
}

test("without a photo the avatar shows the first letter of the username, then of the email", () => {
  expect(profileInitial({ name: "alice_learner", email: "zed@example.test" })).toBe("A");
  expect(profileInitial({ name: "Alice Learner", email: null })).toBe("A");
  expect(profileInitial({ name: "_42ndstreet", email: null })).toBe("4");
  expect(profileInitial({ name: "  émile", email: null })).toBe("É");
  expect(profileInitial({ name: "", email: "ruth@example.test" })).toBe("R");
  expect(profileInitial({ name: "---", email: "." })).toBe("?");
});

test("an unavailable provider photo falls back to the username's first letter without hiding account access", async ({ page }) => {
  await mockAvatars(page, { brokenProvider: true });
  await page.goto("/"); await waitForAccountReady(page);
  await expect(headerAvatar(page).locator("img")).toHaveCount(0);
  await expect(headerAvatar(page).locator("[data-profile-avatar]")).toHaveText("A");
  await headerAvatar(page).click(); await expect(page).toHaveURL(/\/account$/);
  await expect(photoEditor(page).getByRole("button", { name: "Upload photo", exact: true })).toBeEnabled();
  await expect(photoEditor(page).getByRole("button", { name: "Remove photo", exact: true })).toHaveCount(0);
});

test("a real PNG is center-cropped to a 256px JPEG, saved to the account, and removable back to SSO", async ({ page }, info) => {
  const { service } = await mockAvatars(page);
  await openAccount(page);
  await expectLoadedHeader(page, providerPhoto("avatar-alice"));
  const preview = await choosePhoto(page, await widePng(page, info));
  const data = await preview.getAttribute("src");
  expect(data).toMatch(/^data:image\/jpeg;base64,/);
  const decoded = await decodedImage(page, data!);
  expect(decoded.width).toBe(256); expect(decoded.height).toBe(256);
  for (const [red, green, blue] of decoded.pixels) { expect(green).toBeGreaterThan(230); expect(red).toBeLessThan(25); expect(blue).toBeLessThan(25); }
  expect(service.puts).toHaveLength(0);
  await expectLoadedHeader(page, providerPhoto("avatar-alice"));
  await photoEditor(page).getByRole("button", { name: "Save photo", exact: true }).click();
  await expect(photoEditor(page).getByRole("status")).toHaveText("Photo saved.");
  expect(service.puts).toHaveLength(1);
  expect(service.puts[0]).toMatchObject({ owner: "avatar-alice", image: data, contentType: "application/json" });
  const savedUrl = service.current!.avatarUrl;
  await expectLoadedHeader(page, savedUrl);
  expect(service.imageReads).toContainEqual({ account: "avatar-alice", version: "1" });
  await page.reload(); await waitForAccountReady(page);
  await expectLoadedHeader(page, savedUrl);
  await photoEditor(page).getByRole("button", { name: "Remove photo", exact: true }).click();
  await expect(photoEditor(page).getByRole("status")).toContainText("Photo removed.");
  await expectLoadedHeader(page, providerPhoto("avatar-alice"));
  expect(service.deletes).toEqual(["avatar-alice"]);
  await expect(photoEditor(page).getByRole("button", { name: "Remove photo", exact: true })).toHaveCount(0);
});

test("cancel discards the preview and the same file can be selected again", async ({ page }, info) => {
  const { service } = await mockAvatars(page); await openAccount(page);
  const file = await widePng(page, info); await choosePhoto(page, file);
  await photoEditor(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(photoEditor(page).getByTestId("avatar-preview")).toHaveCount(0);
  await expectLoadedHeader(page, providerPhoto("avatar-alice"));
  expect(service.puts).toHaveLength(0);
  await choosePhoto(page, file);
});

test("a failed save preserves the current avatar and preview for retry", async ({ page }, info) => {
  const { service } = await mockAvatars(page); service.failPut = true;
  await openAccount(page); await choosePhoto(page, await widePng(page, info));
  await photoEditor(page).getByRole("button", { name: "Save photo", exact: true }).click();
  await expect(photoEditor(page).getByRole("alert")).toContainText("Your photo could not be saved.");
  await expectLoadedHeader(page, providerPhoto("avatar-alice"));
  await expect(photoEditor(page).getByTestId("avatar-preview")).toBeVisible();
  service.failPut = false;
  await photoEditor(page).getByRole("button", { name: "Save photo", exact: true }).click();
  await expect(photoEditor(page).getByRole("status")).toHaveText("Photo saved.");
  await expect(photoEditor(page).getByRole("alert")).toHaveCount(0);
  await expectLoadedHeader(page, service.current!.avatarUrl);
  expect(service.puts).toHaveLength(2); expect(service.puts[0].image).toBe(service.puts[1].image);
});

test("failed removal leaves the custom photo available and can be retried", async ({ page }, info) => {
  const { service } = await mockAvatars(page); await openAccount(page);
  await choosePhoto(page, await widePng(page, info));
  await photoEditor(page).getByRole("button", { name: "Save photo", exact: true }).click();
  await expect(photoEditor(page).getByRole("status")).toHaveText("Photo saved.");
  const custom = service.current!.avatarUrl; service.failDelete = true;
  await photoEditor(page).getByRole("button", { name: "Remove photo", exact: true }).click();
  await expect(photoEditor(page).getByRole("alert")).toBeVisible();
  await expectLoadedHeader(page, custom);
  service.failDelete = false;
  await photoEditor(page).getByRole("button", { name: "Remove photo", exact: true }).click();
  await expectLoadedHeader(page, providerPhoto("avatar-alice"));
  await expect(photoEditor(page).getByRole("alert")).toHaveCount(0);
  expect(service.deletes).toEqual(["avatar-alice", "avatar-alice"]);
});

test("a delayed upload cannot replace another account's photo or report success there", async ({ page }, info) => {
  const { service, switchAccount } = await mockAvatars(page); await openAccount(page);
  let release!: () => void; service.delayPut = new Promise<void>(resolve => { release = resolve; });
  await choosePhoto(page, await widePng(page, info));
  await photoEditor(page).getByRole("button", { name: "Save photo", exact: true }).click();
  await expect.poll(() => service.puts.length).toBe(1);
  const bob = learner("avatar-bob", "Bob Learner"); await switchAccount(bob);
  await expect(photoEditor(page)).toContainText("Bob Learner"); await waitForAccountReady(page);
  await expectLoadedHeader(page, bob.avatarUrl);
  const oldResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/account-api/profile/avatar" && response.request().method() === "PUT");
  release(); await (await oldResponse).finished();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await expectLoadedHeader(page, bob.avatarUrl);
  await expect(photoEditor(page).getByTestId("avatar-preview")).toHaveCount(0);
  await expect(photoEditor(page).getByRole("alert")).toHaveCount(0);
  await expect(photoEditor(page).getByText("Photo saved.", { exact: true })).toHaveCount(0);
  expect(service.puts[0].owner).toBe("avatar-alice");
  expect(service.users.get("avatar-bob")).toEqual(bob); expect(service.photos.has("avatar-bob")).toBe(false);
});
