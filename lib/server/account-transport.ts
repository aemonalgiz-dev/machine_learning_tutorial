// Same-origin transport. Authentication and database access live in backend.
import { NextRequest } from "next/server";
import { canonicalQuery, lambdaUrlRegion, runtimeCredentials, signedRequestHeaders } from "@/lib/aws-request-signing";
const routes: Record<string, string[]> = {
    session: ["GET"], progress: ["GET", "PUT"], "learner-state": ["GET", "PUT"],
    "auth/login": ["GET"], "auth/register": ["GET"], "auth/callback": ["GET"], "auth/logout": ["POST"],
    billing: ["GET"], "billing/checkout": ["POST"], "billing/portal": ["POST"], "billing/webhook": ["POST"],
    streak: ["GET"], activity: ["POST"], "learning-preferences": ["GET", "PUT"], "reminders/unsubscribe": ["GET", "POST"],
    "profile/avatar": ["GET", "PUT", "DELETE"],
};
const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const AVATAR_BYTES = 48 * 1024;
function avatarUnavailable(responseHeaders: Headers) {
    const safeHeaders = new Headers(responseHeaders);
    safeHeaders.set("Content-Type", "application/json");
    return Response.json({ detail: "Avatar unavailable" }, { status: 502, headers: safeHeaders });
}
function unavailable(path: string) {
    if (["auth/login", "auth/register", "auth/callback"].includes(path)) {
        const intent = path === "auth/register" ? "registration" : "sign-in";
        return new Response(null, { status: 303, headers: { ...headers, Location: `/account?error=${intent}-unavailable` } });
    }
    return Response.json({ detail: "Accounts temporarily unavailable" }, { status: 503, headers });
}
export async function accountProxy(request: NextRequest, context: {
    params: Promise<{
        path: string[];
    }>;
}) {
    const path = (await context.params).path.join("/");
    if (!Object.hasOwn(routes, path) || !routes[path].includes(request.method))
        return new Response(null, { status: 404, headers });
    const avatar = path === "profile/avatar";
    if (avatar) {
        // The backend authenticates the session and compares this account with its owner.
        // Images cannot send X-FitLab-Account, so their URL carries that binding instead.
        const query = request.nextUrl.searchParams;
        if (request.method === "GET") {
            const account = query.get("account"), version = query.get("v");
            if (query.getAll("account").length !== 1 || !account || account.length > 64
                || query.getAll("v").length > 1 || (version !== null && !/^[a-zA-Z0-9_-]{1,128}$/.test(version))
                || [...query.keys()].some(key => key !== "account" && key !== "v"))
                return Response.json({ detail: "Invalid avatar request" }, { status: 400, headers });
        } else {
            if (request.headers.get("origin") !== request.nextUrl.origin)
                return Response.json({ detail: "Origin refused" }, { status: 403, headers });
            if (!request.headers.get("x-fitlab-account")?.trim())
                return Response.json({ detail: "Account required" }, { status: 409, headers });
            if (request.method === "PUT" && request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json")
                return Response.json({ detail: "Use a JSON avatar upload" }, { status: 415, headers });
            if (query.size)
                return Response.json({ detail: "Invalid avatar request" }, { status: 400, headers });
        }
    }
    if (path === "reminders/unsubscribe" && request.nextUrl.search.length > 4096)
        return new Response(null, { status: 413, headers });
    const base = process.env.OOP_ML_ACCOUNTS_URL?.trim();
    if (!base)
        return path === "session"
            ? Response.json({ enabled: false, user: null }, { headers })
            : unavailable(path);
    try {
        const url = new URL(base);
        if (url.username || url.password || url.search || url.hash || !["http:", "https:"].includes(url.protocol))
            throw new Error("Invalid backend origin");
        if (process.env.NODE_ENV === "production" && url.protocol !== "https:")
            throw new Error("Production backend requires HTTPS");
        // A Lambda function URL with AWS_IAM auth checks a signature over the query it receives, so the query
        // is sent in the canonical form that was signed.
        const region = lambdaUrlRegion(url), query = region ? canonicalQuery(request.nextUrl.searchParams) : "";
        const target = `${base.replace(/\/$/, "")}/${path}${region ? query && `?${query}` : request.nextUrl.search}`;
        const forwarded = new Headers();
        const webhook = path === "billing/webhook";
        const unsubscribe = path === "reminders/unsubscribe";
        for (const name of webhook ? ["content-type", "stripe-signature"] : unsubscribe ? ["origin", "content-type"] : ["cookie", "origin", "content-type", "x-fitlab-account"]) {
            const value = request.headers.get(name);
            if (value)
                forwarded.set(name, value);
        }
        let body: Uint8Array | undefined;
        if (request.method !== "GET") {
            const chunks: Uint8Array[] = [];
            const reader = request.body?.getReader();
            let size = 0;
            if (reader)
                while (true) {
                    const chunk = await reader.read();
                    if (chunk.done)
                        break;
                    size += chunk.value.length;
                    if (size > (unsubscribe ? 4096 : path === "learner-state" || webhook ? 1048576 : 131072)) {
                        await reader.cancel();
                        return new Response(null, { status: 413, headers });
                    }
                    chunks.push(chunk.value);
                }
            body = new Uint8Array(size);
            let offset = 0;
            for (const chunk of chunks) {
                body.set(chunk, offset);
                offset += chunk.length;
            }
        }
        if (region) {
            const credentials = await runtimeCredentials();
            if (!credentials) {
                console.error("fitlab-accounts-proxy: no AWS credentials in the server runtime");
                return unavailable(path);
            }
            const signed = signedRequestHeaders({ method: request.method, url: new URL(target), body, credentials, region, service: "lambda", now: new Date() });
            for (const [name, value] of Object.entries(signed))
                forwarded.set(name, value);
        }
        const upstream = await fetch(target, {
            method: request.method, headers: forwarded, body: body as BodyInit | undefined,
            redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(15000),
        });
        // Lambda's own refusal (a bad signature or a missing permission) carries x-amzn-ErrorType; the backend's does not.
        const refusal = region && upstream.status === 403 ? upstream.headers.get("x-amzn-errortype") : null;
        if (refusal) {
            console.error(`fitlab-accounts-proxy: Lambda refused the request with ${upstream.status} ${refusal}`);
            await upstream.body?.cancel();
            return unavailable(path);
        }
        if (upstream.status >= 400 && ["auth/login", "auth/register", "auth/callback"].includes(path)) {
            const response = unavailable(path);
            for (const cookie of upstream.headers.getSetCookie())
                response.headers.append("set-cookie", cookie);
            await upstream.body?.cancel();
            return response;
        }
        const resultHeaders = new Headers(headers);
        if (avatar) {
            resultHeaders.set("Cache-Control", "private, no-store");
            resultHeaders.set("X-Content-Type-Options", "nosniff");
            resultHeaders.set("Cross-Origin-Resource-Policy", "same-origin");
            resultHeaders.set("Vary", "Cookie");
            // A profile image endpoint never redirects to a provider or a client-supplied URL.
            if (upstream.status >= 300 && upstream.status < 400) {
                await upstream.body?.cancel();
                return avatarUnavailable(resultHeaders);
            }
            if (request.method === "GET" && upstream.status === 200 && upstream.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "image/jpeg") {
                await upstream.body?.cancel();
                return avatarUnavailable(resultHeaders);
            }
        }
        for (const name of avatar ? ["content-type"] : ["content-type", "location"]) {
            const value = upstream.headers.get(name);
            if (value)
                resultHeaders.set(name, value);
        }
        let resultBody = upstream.body;
        if (avatar && request.method === "GET" && upstream.status === 200) {
            // Uploads are decoded and reencoded by the backend. Keep that stored-image
            // limit here too, including responses without a Content-Length header.
            const chunks: Uint8Array[] = [];
            const reader = resultBody?.getReader();
            let size = 0;
            if (reader) while (true) {
                const chunk = await reader.read();
                if (chunk.done) break;
                size += chunk.value.length;
                if (size > AVATAR_BYTES) {
                    await reader.cancel();
                    return avatarUnavailable(resultHeaders);
                }
                chunks.push(chunk.value);
            }
            if (!size)
                return avatarUnavailable(resultHeaders);
            const image = new Uint8Array(size);
            let offset = 0;
            for (const chunk of chunks) {
                image.set(chunk, offset);
                offset += chunk.length;
            }
            resultBody = new Response(image).body;
        }
        if (!unsubscribe) for (const cookie of upstream.headers.getSetCookie())
            resultHeaders.append("set-cookie", cookie);
        return new Response(resultBody, { status: upstream.status, headers: resultHeaders });
    }
    catch {
        return unavailable(path);
    }
}
