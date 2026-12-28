/**
 * Plat Game API — Cloudflare Worker
 * Requires a KV namespace binding named SESSIONS.
 * Configure the environment variables described in README-FA.txt.
 */
const COOKIE_SESSION = "platgame_session";
const COOKIE_STATE = "platgame_oauth_state";
const SESSION_TTL = 7 * 24 * 60 * 60;

function corsHeaders(env) {
  return {
    "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Vary": "Origin"
  };
}
function json(data, status, env, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(env),
      ...extra
    }
  });
}
function getCookie(request, name) {
  const raw = request.headers.get("Cookie") || "";
  const found = raw.split(";").map(x => x.trim()).find(x => x.startsWith(name + "="));
  return found ? decodeURIComponent(found.slice(name.length + 1)) : "";
}
function cookie(name, value, maxAge, sameSite = "None") {
  return `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=${sameSite}`;
}
function slug(value) {
  return String(value || "game").toLowerCase()
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70) || "game";
}
function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
async function getAdminSession(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const sid = bearer || getCookie(request, COOKIE_SESSION);
  if (!sid) return null;
  const raw = await env.SESSIONS.get("session:" + sid);
  if (!raw) return null;
  try {
    const session = JSON.parse(raw);
    if (session.login !== String(env.GITHUB_ADMIN_LOGIN).toLowerCase()) return null;
    return { sid, ...session };
  } catch {
    return null;
  }
}
async function githubRequest(path, token, init = {}) {
  return fetch("https://api.github.com" + path, {
    ...init,
    headers: {
      "Accept": "application/vnd.github+json",
      "Authorization": "Bearer " + token,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "PlatGame-Catalog",
      ...(init.headers || {})
    }
  });
}
async function commitFile(env, token, path, contentBase64, message) {
  const apiPath = `/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/contents/${path.split("/").map(encodeURIComponent).join("/")}`;
  let sha;
  const current = await githubRequest(apiPath + "?ref=" + encodeURIComponent(env.GITHUB_BRANCH || "main"), token);
  if (current.ok) {
    const info = await current.json();
    sha = info.sha;
  } else if (current.status !== 404) {
    const detail = await current.text();
    throw new Error("GitHub read failed: " + current.status + " " + detail.slice(0, 300));
  }
  const body = {
    message,
    content: contentBase64,
    branch: env.GITHUB_BRANCH || "main"
  };
  if (sha) body.sha = sha;
  const saved = await githubRequest(apiPath, token, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!saved.ok) {
    const detail = await saved.text();
    throw new Error("GitHub save failed: " + saved.status + " " + detail.slice(0, 500));
  }
  return await saved.json();
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    if (path === "/auth/login" && request.method === "GET") {
      const state = crypto.randomUUID();
      const callback = `${url.origin}/auth/callback`;
      const authorize = new URL("https://github.com/login/oauth/authorize");
      authorize.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
      authorize.searchParams.set("redirect_uri", callback);
      authorize.searchParams.set("scope", "public_repo");
      authorize.searchParams.set("state", state);
      return new Response(null, {
        status: 302,
        headers: {
          "Location": authorize.toString(),
          "Set-Cookie": cookie(COOKIE_STATE, state, 600, "Lax"),
          "Cache-Control": "no-store"
        }
      });
    }

    if (path === "/auth/callback" && request.method === "GET") {
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");
      const savedState = getCookie(request, COOKIE_STATE);
      const clearState = cookie(COOKIE_STATE, "", 0, "Lax");
      if (!code || !state || !savedState || state !== savedState) {
        return new Response("درخواست ورود معتبر نیست. دوباره تلاش کن.", { status: 400, headers: { "Set-Cookie": clearState } });
      }
      const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { "Accept": "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({
          client_id: env.GITHUB_CLIENT_ID,
          client_secret: env.GITHUB_CLIENT_SECRET,
          code
        })
      });
      const tokenData = await tokenResponse.json();
      if (!tokenData.access_token) {
        return new Response("ورود GitHub انجام نشد. تنظیمات OAuth را بررسی کن.", { status: 401, headers: { "Set-Cookie": clearState } });
      }
      const userResponse = await fetch("https://api.github.com/user", {
        headers: {
          "Authorization": "Bearer " + tokenData.access_token,
          "Accept": "application/vnd.github+json",
          "User-Agent": "PlatGame-Catalog"
        }
      });
      if (!userResponse.ok) {
        return new Response("تأیید حساب GitHub ناموفق بود.", { status: 401, headers: { "Set-Cookie": clearState } });
      }
      const user = await userResponse.json();
      if (String(user.login).toLowerCase() !== String(env.GITHUB_ADMIN_LOGIN).toLowerCase()) {
        return new Response("این حساب اجازه مدیریت پلات گیم را ندارد.", { status: 403, headers: { "Set-Cookie": clearState } });
      }
      const sid = crypto.randomUUID();
      await env.SESSIONS.put("session:" + sid, JSON.stringify({
        login: user.login,
        accessToken: tokenData.access_token
      }), { expirationTtl: SESSION_TTL });
      const destination = new URL(env.SITE_URL);
      destination.hash = "platgame_session=" + encodeURIComponent(sid);
      const headers = new Headers({
        "Location": destination.toString(),
        "Cache-Control": "no-store",
        "Set-Cookie": clearState
      });
      return new Response(null, { status: 302, headers });
    }

    if (path === "/auth/logout" && request.method === "POST") {
      const auth = request.headers.get("Authorization") || "";
      const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      const sid = bearer || getCookie(request, COOKIE_SESSION);
      if (sid) await env.SESSIONS.delete("session:" + sid);
      return json({ ok: true }, 200, env, {
        "Set-Cookie": cookie(COOKIE_SESSION, "", 0, "None")
      });
    }

    if (path.startsWith("/api/")) {
      const origin = request.headers.get("Origin") || "";
      if (origin !== env.ALLOWED_ORIGIN) return json({ error: "Origin not allowed" }, 403, env);
    }

    if (path === "/api/me" && request.method === "GET") {
      const session = await getAdminSession(request, env);
      return json({ isAdmin: !!session, login: session?.login || null }, 200, env);
    }

    if (path === "/api/catalog" && request.method === "GET") {
      const rawUrl = `https://raw.githubusercontent.com/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/${env.GITHUB_BRANCH || "main"}/data/catalog.json`;
      const response = await fetch(rawUrl, { headers: { "Cache-Control": "no-cache" } });
      if (response.status === 404) return json({ error: "Catalog not created yet" }, 404, env);
      if (!response.ok) return json({ error: "Could not read catalog from GitHub" }, 502, env);
      const body = await response.text();
      return new Response(body, {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders(env) }
      });
    }

    if (path === "/api/catalog" && request.method === "POST") {
      const session = await getAdminSession(request, env);
      if (!session) return json({ error: "Admin login required" }, 401, env);
      let data;
      try { data = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400, env); }
      if (!Array.isArray(data.games)) return json({ error: "games array required" }, 400, env);
      const bytes = new TextEncoder().encode(JSON.stringify(data, null, 2));
      const encoded = bytesToBase64(bytes);
      try {
        await commitFile(env, session.accessToken, "data/catalog.json", encoded, "Update Plat Game catalog");
        return json({ ok: true, games: data.games.length }, 200, env);
      } catch (e) {
        return json({ error: e.message }, 502, env);
      }
    }

    if (path === "/api/image" && request.method === "POST") {
      const session = await getAdminSession(request, env);
      if (!session) return json({ error: "Admin login required" }, 401, env);
      let data;
      try { data = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400, env); }
      const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(data.dataUrl || ""));
      if (!match) return json({ error: "Only JPEG, PNG and WebP images are accepted" }, 400, env);
      const mime = match[1], base64 = match[2];
      if (base64.length > 6_500_000) return json({ error: "Image is too large (maximum about 4.8 MB)" }, 413, env);
      const ext = mime === "image/jpeg" ? "jpg" : mime === "image/png" ? "png" : "webp";
      const file = `${slug(data.name)}-${Date.now()}.${ext}`;
      try {
        await commitFile(env, session.accessToken, "images/" + file, base64, "Add Plat Game cover: " + String(data.name || "game").slice(0, 80));
        return json({ ok: true, path: "./images/" + file }, 200, env);
      } catch (e) {
        return json({ error: e.message }, 502, env);
      }
    }

    return new Response("Not found", { status: 404 });
  }
};
