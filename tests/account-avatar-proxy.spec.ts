import { test, expect } from "@playwright/test";
import { NextRequest } from "next/server";
import { GET, PUT, POST, DELETE } from "../app/account-api/[...path]/route";

const ORIGIN = "https://perceptronlab.example";
const ACCOUNT = "53fb8541-f7ac-441d-8470-d1a6550b19e7";
const OTHER = "2d18d3f8-e3af-4ec0-b728-4238b58377b4";
const PATH = { params: Promise.resolve({ path: ["profile", "avatar"] }) };
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);

function request(method = "GET", query = `?account=${ACCOUNT}&v=0123456789abcdef`, headers?: Record<string, string>, body?: string) {
  return new NextRequest(`${ORIGIN}/account-api/profile/avatar${query}`, { method,
    headers: { cookie: "fitlab_session=opaque-signed-session", ...headers }, ...(body === undefined ? {} : { body }),
  });
}

async function withBackend(fetcher: typeof fetch, run: () => Promise<void>) {
  const previous = process.env.OOP_ML_ACCOUNTS_URL, original = globalThis.fetch;
  process.env.OOP_ML_ACCOUNTS_URL = "https://accounts.example.test";
  globalThis.fetch = fetcher;
  try { await run(); }
  finally {
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.OOP_ML_ACCOUNTS_URL;
    else process.env.OOP_ML_ACCOUNTS_URL = previous;
  }
}

test("avatar reads retain session ownership and version while returning a private JPEG", async () => {
  let calls = 0;
  await withBackend(async (input, init) => {
    calls++;
    expect(String(input)).toBe(`https://accounts.example.test/profile/avatar?account=${ACCOUNT}&v=0123456789abcdef`);
    const headers = new Headers(init?.headers);
    expect(headers.get("cookie")).toBe("fitlab_session=opaque-signed-session");
    expect(headers.get("authorization")).toBeNull();
    expect(headers.get("x-fitlab-account")).toBeNull();
    expect(init?.redirect).toBe("manual");
    expect(init?.cache).toBe("no-store");
    return new Response(JPEG, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "unsafe", "Location": "https://unrelated.example/photo" } });
  }, async () => {
    const response = await GET(request("GET", undefined, { authorization: "Bearer must-not-forward" }), PATH);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(JPEG);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("vary")).toBe("Cookie");
    expect(response.headers.get("location")).toBeNull();
    expect(calls).toBe(1);
  });
});

test("upload and removal preserve CSRF and account headers and the updated user response", async () => {
  const image = "data:image/jpeg;base64,/9j/2Q==";
  const user = { id: ACCOUNT, name: "Reader", email: null, avatarUrl: `https://lh3.googleusercontent.com/photo`, hasCustomAvatar: false };
  const calls: { method: string; body: string }[] = [];
  await withBackend(async (input, init) => {
    expect(String(input)).toBe("https://accounts.example.test/profile/avatar");
    const headers = new Headers(init?.headers);
    expect(headers.get("origin")).toBe(ORIGIN);
    expect(headers.get("x-fitlab-account")).toBe(ACCOUNT);
    expect(headers.get("cookie")).toBe("fitlab_session=opaque-signed-session");
    expect(headers.get("authorization")).toBeNull();
    calls.push({ method: init?.method ?? "", body: new TextDecoder().decode(init?.body as Uint8Array | undefined) });
    return Response.json({ user });
  }, async () => {
    const headers = { origin: ORIGIN, "x-fitlab-account": ACCOUNT, "content-type": "application/json; charset=utf-8" };
    const uploaded = await PUT(request("PUT", "", headers, JSON.stringify({ image })), PATH);
    const removed = await DELETE(request("DELETE", "", headers), PATH);
    expect(uploaded.status).toBe(200);
    expect(removed.status).toBe(200);
    expect(await uploaded.json()).toEqual({ user });
    expect(await removed.json()).toEqual({ user });
    expect(calls).toEqual([{ method: "PUT", body: JSON.stringify({ image }) }, { method: "DELETE", body: "" }]);
  });
});

test("avatar mutations reject missing or cross-origin CSRF context, missing owners and non-JSON uploads", async () => {
  let calls = 0;
  await withBackend(async () => { calls++; return Response.json({}); }, async () => {
    const valid = { origin: ORIGIN, "x-fitlab-account": ACCOUNT, "content-type": "application/json" };
    for (const method of ["PUT", "DELETE"] as const) {
      const handler = method === "PUT" ? PUT : DELETE;
      const missingOrigin = { "x-fitlab-account": ACCOUNT, "content-type": "application/json" };
      expect((await handler(request(method, "", missingOrigin, "{}"), PATH)).status).toBe(403);
      expect((await handler(request(method, "", { ...valid, origin: "https://unrelated.example" }, "{}"), PATH)).status).toBe(403);
      expect((await handler(request(method, "", { ...valid, "x-fitlab-account": "" }, "{}"), PATH)).status).toBe(409);
      expect((await handler(request(method, "?account=" + OTHER, valid, "{}"), PATH)).status).toBe(400);
    }
    expect((await PUT(request("PUT", "", { ...valid, "content-type": "image/svg+xml" }, "<svg/>"), PATH)).status).toBe(415);
    expect(calls).toBe(0);
  });
});

test("avatar reads require one account binding and accept only the version query", async () => {
  let calls = 0;
  await withBackend(async () => { calls++; return new Response(JPEG, { headers: { "Content-Type": "image/jpeg" } }); }, async () => {
    for (const query of ["", "?account=", `?account=${ACCOUNT}&account=${OTHER}`, `?account=${ACCOUNT}&url=https://unrelated.example/photo`, `?account=${ACCOUNT}&v=one&v=two`, `?account=${ACCOUNT}&v=bad%2Fpath`]) {
      expect((await GET(request("GET", query), PATH)).status).toBe(400);
    }
    expect((await POST(request("POST", "", { origin: ORIGIN, "x-fitlab-account": ACCOUNT }), PATH)).status).toBe(404);
    expect(calls).toBe(0);
  });
});

test("avatar ownership failures are preserved rather than falling back to another account's image", async () => {
  await withBackend(async (input, init) => {
    const url = new URL(String(input));
    expect(new Headers(init?.headers).get("cookie")).toBe("fitlab_session=opaque-signed-session");
    return Response.json({ detail: "Account changed" }, { status: url.searchParams.get("account") === OTHER ? 409 : 401 });
  }, async () => {
    expect((await GET(request("GET", `?account=${OTHER}`), PATH)).status).toBe(409);
    expect((await GET(request(), PATH)).status).toBe(401);
  });
});

test("oversized upload bodies are rejected before backend contact even with a false declared length", async () => {
  let calls = 0;
  await withBackend(async () => { calls++; return Response.json({}); }, async () => {
    const response = await PUT(request("PUT", "", { origin: ORIGIN, "x-fitlab-account": ACCOUNT, "content-type": "application/json", "content-length": "1" }, "x".repeat(131073)), PATH);
    expect(response.status).toBe(413);
    expect(calls).toBe(0);
  });
});

test("avatar responses reject redirects, non-JPEG success and oversized stored images", async () => {
  for (const answer of [
    () => new Response(null, { status: 302, headers: { Location: "https://unrelated.example/photo" } }),
    () => new Response("<svg/>", { headers: { "Content-Type": "image/svg+xml" } }),
    () => new Response(new Uint8Array(48 * 1024 + 1), { headers: { "Content-Type": "image/jpeg" } }),
    () => new Response(null, { headers: { "Content-Type": "image/jpeg" } }),
  ]) {
    let calls = 0;
    await withBackend(async () => { calls++; return answer(); }, async () => {
      const response = await GET(request(), PATH);
      expect(response.status).toBe(502);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(calls).toBe(1);
    });
  }
});

test("session provider avatars are passed through without fetching the provider URL", async () => {
  const calls: string[] = [];
  const user = { id: ACCOUNT, name: "Reader", email: null, avatarUrl: "https://lh3.googleusercontent.com/verified-claim-photo", hasCustomAvatar: false };
  await withBackend(async input => { calls.push(String(input)); return Response.json({ enabled: true, user }); }, async () => {
    const response = await GET(new NextRequest(`${ORIGIN}/account-api/session`), { params: Promise.resolve({ path: ["session"] }) });
    expect((await response.json()).user).toEqual(user);
    expect(calls).toEqual(["https://accounts.example.test/session"]);
  });
});
