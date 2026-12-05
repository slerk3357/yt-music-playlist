// テスト用：Cloudflare API の代わり（scripts/cloudflare.mjs を node --import で動かすときに fetch を差し替える）。
// 状態は FAKE_CF_STATE のファイルに保存し、呼び出しの記録も残す。
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const file = process.env.FAKE_CF_STATE;
const load = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {
  workers: [], apps: [], tokens: [{ id: "tok1", name: "yt-playlist-sync", client_id: "cid.access" }], secrets: {}, calls: [], n: 0,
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
    const app = { ...body, aud: prev.aud || "aud-old" };
    st.apps = st.apps.map((a) => (a.id === m[1] ? app : a));
    return ok(app);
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
