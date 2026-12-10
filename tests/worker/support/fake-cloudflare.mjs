// テスト用：Cloudflare API の代わり（scripts/cloudflare.mjs を node --import で動かすときに fetch を差し替える）。
// 状態は FAKE_CF_STATE のファイルに保存し、呼び出しの記録も残す。
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const file = process.env.FAKE_CF_STATE;
const load = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {
  workers: [], apps: [], policies: [], tokens: [{ id: "tok1", name: "yt-playlist-sync", client_id: "cid.access" }], secrets: {}, calls: [], n: 0,
});

globalThis.fetch = async (url, init = {}) => {
  const st = load();
  const path = new URL(url).pathname.replace("/client/v4", "");
  const method = init.method || "GET";
  const body = init.body ? JSON.parse(init.body) : undefined;
  st.calls.push(`${method} ${path}`);
  const ok = (result) => {
    writeFileSync(file, JSON.stringify(st));
    return new Response(JSON.stringify({ success: true, result }), { status: 200 });
  };
  let m;
  if (new URL(url).hostname !== "api.cloudflare.com") {
    st.calls.push(`PROBE ${url}`);
    writeFileSync(file, JSON.stringify(st));
    // Access のログイン画面へのリダイレクト（保護されている Worker）
    return new Response(null, { status: 302, headers: { location: "https://team.cloudflareaccess.com/cdn-cgi/access/login/x" } });
  }
  if (path === "/accounts") return ok([{ id: "acc1" }]);
  if (path === "/accounts/acc1/access/organizations") return ok({ auth_domain: "team.cloudflareaccess.com" });
  if (path === "/accounts/acc1/access/identity_providers") {
    if (st.noIdpPermission) {
      writeFileSync(file, JSON.stringify(st));
      return new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: "Authentication error" }] }), { status: 403 });
    }
    return ok(st.idps ?? [{ id: "idp-otp", name: "One-time PIN", type: "onetimepin" }, { id: "idp-cf", name: "Cloudflare", type: "cloudflare" }]);
  }
  if (path === "/accounts/acc1/workers/workers") return ok(st.workers);
  if (path === "/accounts/acc1/workers/subdomain") return ok({ subdomain: "me" });
  if (path === "/accounts/acc1/access/apps" && method === "GET") return ok(st.apps);
  if (path === "/accounts/acc1/access/apps" && method === "POST") {
    const app = { ...body, id: `app${++st.n}`, aud: `aud-${st.n}` };
    st.apps.push(app);
    return ok(app);
  }
  if ((m = /^\/accounts\/acc1\/access\/apps\/(\w+)$/.exec(path)) && method === "DELETE") {
    st.apps = st.apps.filter((a) => a.id !== m[1]);
    return ok({ id: m[1] });
  }
  if ((m = /^\/accounts\/acc1\/access\/apps\/(\w+)$/.exec(path)) && method === "PUT") {
    const prev = st.apps.find((a) => a.id === m[1]) || {};
    // アプリの中に書いた（レガシーの）ポリシーは、ID の一覧で置き換えても残るものとして扱う（消すのは DELETE）
    const legacy = (prev.policies || []).filter((p) => p.name);
    const app = { ...body, aud: prev.aud || "aud-old", policies: [...(body.policies || []), ...legacy] };
    st.apps = st.apps.map((a) => (a.id === m[1] ? app : a));
    return ok(app);
  }
  // 再利用できるポリシー
  if (path === "/accounts/acc1/access/policies" && method === "GET") return ok(st.policies || []);
  if (path === "/accounts/acc1/access/policies" && method === "POST") {
    const p = { ...body, id: `pol${++st.n}`, reusable: true };
    st.policies = [...(st.policies || []), p];
    return ok(p);
  }
  if ((m = /^\/accounts\/acc1\/access\/policies\/(\w+)$/.exec(path)) && method === "PUT") {
    const p = { ...body, id: m[1], reusable: true };
    st.policies = (st.policies || []).map((x) => (x.id === m[1] ? p : x));
    return ok(p);
  }
  // アプリのポリシー（再利用できるものは ID で付く。中に書いたもの＝レガシー）
  if ((m = /^\/accounts\/acc1\/access\/apps\/(\w+)\/policies$/.exec(path)) && method === "GET") {
    const app = st.apps.find((a) => a.id === m[1]) || {};
    return ok((app.policies || []).map((p) => (p.id && !p.name ? { ...(st.policies || []).find((x) => x.id === p.id), reusable: true }
      : { ...p, reusable: false })));
  }
  if ((m = /^\/accounts\/acc1\/access\/apps\/(\w+)\/policies\/(\w+)$/.exec(path)) && method === "DELETE") {
    st.apps = st.apps.map((a) => (a.id === m[1] ? { ...a, policies: (a.policies || []).filter((p) => p.id !== m[2]) } : a));
    return ok({ id: m[2] });
  }
  if (path === "/accounts/acc1/access/service_tokens" && method === "POST") {
    const t = { id: `tok${++st.n}`, name: body.name, client_id: "cid.access", client_secret: "csecret" };
    st.tokens.push(t);
    return ok(t);
  }
  if (path === "/accounts/acc1/access/service_tokens") return ok(st.tokens);
  if ((m = /^\/accounts\/acc1\/access\/service_tokens\/(\w+)$/.exec(path)) && method === "DELETE") {
    st.tokens = st.tokens.filter((t) => t.id !== m[1]);
    return ok({ id: m[1] });
  }
  if ((m = /^\/accounts\/acc1\/workers\/scripts\/([\w-]+)\/secrets$/.exec(path)) && method === "PUT") {
    st.secrets[body.name] = body.text;
    return ok({});
  }
  if ((m = /^\/accounts\/acc1\/workers\/scripts\/([\w-]+)\/secrets\/(\w+)$/.exec(path)) && method === "DELETE") {
    delete st.secrets[m[2]];
    return ok({});
  }
  writeFileSync(file, JSON.stringify(st));
  return new Response(JSON.stringify({ success: false, errors: [{ code: 1, message: "not found" }] }), { status: 404 });
};
