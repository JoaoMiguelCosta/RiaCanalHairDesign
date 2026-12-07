// Integração de scripts/verifyDeploy.js: executa o script real num processo
// filho contra um servidor HTTP local controlado (127.0.0.1, porta efémera).
// Valida os códigos de saída (0, 2, 3), a deteção da Deployment Protection e a
// ausência de valores sensíveis no stdout/stderr. Só valores fictícios; o
// ambiente do processo filho é construído de raiz (nenhuma variável VERCEL_*
// real é herdada). A política de origens não é alterada: um servidor local em
// HTTP nunca é uma origem autorizada, pelo que o envio efetivo do cabeçalho é
// coberto pelos testes unitários (protectionBypass.test.js).
import { spawn } from "child_process";
import { existsSync } from "fs";
import http from "http";
import path from "path";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { renderRouteHead } from "./routeDocuments.js";
import { NOT_FOUND_META, ROUTES_META } from "../src/app/seo/routeMeta.js";

// No ambiente jsdom do Vitest import.meta.url não é file:; o Vitest corre na
// raiz do projeto (onde está vitest.config.js).
const SCRIPT = path.resolve(process.cwd(), "scripts", "verifyDeploy.js");
if (!existsSync(SCRIPT)) throw new Error(`verifyDeploy.js não encontrado em ${SCRIPT}`);
const SECRET = "fake-integration-secret-0000000000";
const FAKE_PREVIEW = "https://ria-canal-hair-design-abc123xyz-escopo-ficticio.vercel.app";
const TIMEOUT = 30_000;

// ---------------------------------------------------------------------------
// Servidor local: imita o site publicado (modo "app"), a Vercel
// Authentication (302 → vercel.com/sso-api) ou uma resposta ambígua (401).
// ---------------------------------------------------------------------------
const [HOME, TERMS, PRIVACY] = ROUTES_META;
const page = (route, opts) =>
  `<!doctype html><html lang="pt"><head>
  ${renderRouteHead(route, opts)}
  <script type="module" crossorigin src="/assets/app-test.js"></script>
  <link rel="stylesheet" crossorigin href="/assets/app-test.css">
</head><body><div id="root"></div></body></html>`;

const PAGES = new Map([
  [HOME.path, page(HOME, { structuredData: true })],
  [TERMS.path, page(TERMS)],
  [PRIVACY.path, page(PRIVACY)],
]);
const NOT_FOUND = page(NOT_FOUND_META);

// MP3 fictício (começa por "ID3", como o ficheiro real) para os pedidos Range
const AUDIO_PATH = "/audio/IlyaSound_-_Inspiring_Background_Music.mp3";
const AUDIO = Buffer.concat([Buffer.from("ID3"), Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 7) % 256))]);
const MANIFEST = JSON.stringify({ name: "teste", start_url: "/" });

// Perfis de servidor:
// - VERCEL_LIKE: regras do vercel.json / vite preview (308, maiúsculas → 404,
//   416 com Content-Range), sem cabeçalhos de plataforma (usado com --local);
// - VERCEL_REMOTE: o mesmo com os cabeçalhos da Vercel e da aplicação;
// - NETLIFY: comportamento observado na Netlify com o _headers/_redirects
//   gerados (301, maiúsculas → 301, /404 → 404, 416 sem Content-Range,
//   cabeçalhos de segurança, noindex e cache imutável só em assets existentes);
// - UNKNOWN: aplicação correta sem cabeçalhos que identifiquem a plataforma.
// Defeitos simuláveis: skip (caminhos sem redirect), dropHtmlQuery (redirect
// .html perde a query), page404 (código de /404), range ("bad-content-range"
// ou "corrupt-overlap").
const IMMUTABLE = { "Cache-Control": "public, max-age=31536000, immutable" };
const APP_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "SAMEORIGIN",
  "Content-Security-Policy": "frame-ancestors 'self'",
  "Strict-Transport-Security": "max-age=63072000",
  "X-Robots-Tag": "noindex",
  "Cache-Control": "public, max-age=0, must-revalidate",
};
const VERCEL_LIKE = { redirect: 308, uppercase: "404", contentRange416: true, headers: {}, immutable: {} };
const VERCEL_REMOTE = { ...VERCEL_LIKE, headers: { Server: "Vercel", ...APP_HEADERS }, immutable: IMMUTABLE };
const NETLIFY_HEADERS = { Server: "Netlify", "X-Nf-Request-Id": "01TESTEFICTICIO", ...APP_HEADERS };
const NETLIFY = { redirect: 301, uppercase: "redirect", contentRange416: false, headers: NETLIFY_HEADERS, immutable: IMMUTABLE };
const UNKNOWN = { ...VERCEL_LIKE, headers: APP_HEADERS, immutable: IMMUTABLE };

let mode = "app";
let profile = VERCEL_LIKE;
let requests = [];
let server;
let base;

function appResponse(req, res) {
  const url = new URL(req.url, "http://127.0.0.1");
  const send = (status, type, body, headers = {}) => {
    res.writeHead(status, { ...profile.headers, "Content-Type": type, ...headers });
    res.end(body);
  };
  const redirect = (to) => {
    const query = profile.dropHtmlQuery && url.pathname.endsWith(".html") ? "" : url.search;
    const location = {
      relative: to + query,
      absolute: `${base}${to}${query}`, // absoluto para a origem esperada (válido)
      "other-host": `http://outro-host.invalid:${new URL(base).port}${to}${query}`,
      fragment: `${to}${query}#fragmento`,
    }[profile.location ?? "relative"];
    res.writeHead(profile.redirect, { ...profile.headers, Location: location });
    res.end();
  };
  const redirects = {
    "/termos/": "/termos",
    "/termos.html": "/termos",
    "/privacidade/": "/privacidade",
    "/privacidade.html": "/privacidade",
    "/index.html": "/",
  };
  if (PAGES.has(url.pathname)) return send(200, "text/html; charset=utf-8", PAGES.get(url.pathname));
  if (redirects[url.pathname] && !profile.skip?.includes(url.pathname)) return redirect(redirects[url.pathname]);
  if (url.pathname === "/Termos" && profile.uppercase === "redirect") return redirect("/termos");
  if (url.pathname === "/404" && profile.page404) return send(profile.page404, "text/html; charset=utf-8", NOT_FOUND);
  if (url.pathname === "/robots.txt")
    return send(200, "text/plain; charset=utf-8", "User-agent: *\nSitemap: https://www.riacanalhairdesign.pt/sitemap.xml\n");
  if (url.pathname === "/sitemap.xml") return send(200, "application/xml", "<?xml version=\"1.0\"?><urlset></urlset>");
  if (url.pathname === "/site.webmanifest") return send(200, "application/manifest+json", MANIFEST);
  if (url.pathname === "/assets/app-test.js") return send(200, "text/javascript", "export {};", profile.immutable);
  if (url.pathname === "/assets/app-test.css") return send(200, "text/css", "body{}", profile.immutable);
  if (url.pathname === AUDIO_PATH) {
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
    if (!range) return send(200, "audio/mpeg", AUDIO);
    const start = Number(range[1]);
    const end = Math.min(range[2] ? Number(range[2]) : AUDIO.length - 1, AUDIO.length - 1);
    if (start >= AUDIO.length) {
      return send(416, "text/html", "", profile.contentRange416 ? { "Content-Range": `bytes */${AUDIO.length}` } : {});
    }
    let body = AUDIO.subarray(start, end + 1);
    if (profile.range === "corrupt-overlap" && start === 512) body = Buffer.from(body).fill(0xff, 0, 16);
    const first = profile.range === "bad-content-range" ? start + 1 : start;
    const total = { "total-too-small": "1000", "total-unsafe": "99999999999999999999" }[profile.range] ?? AUDIO.length;
    const type = profile.range === "mime-second" && start === 512 ? "text/html" : "audio/mpeg";
    return send(206, type, body, { "Content-Range": `bytes ${first}-${end}/${total}` });
  }
  return send(404, "text/html; charset=utf-8", NOT_FOUND);
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers });
    if (mode === "netlify-private") {
      // Visibilidade privada da Netlify (resposta observada, valores fictícios)
      res.writeHead(401, { Server: "Netlify", "X-Nf-Request-Id": "01TESTEFICTICIO", "Content-Type": "text/html; charset=utf-8" });
      return res.end("<!DOCTYPE html><title>Login Redirect</title>");
    }
    if (mode === "protected") {
      res.writeHead(302, {
        Location: `https://vercel.com/sso-api?url=${encodeURIComponent(`${base}${req.url}`)}&nonce=ficticio`,
        "X-Robots-Tag": "noindex",
      });
      return res.end();
    }
    if (mode === "ambiguous") {
      res.writeHead(401, { "Content-Type": "text/plain" });
      return res.end("Unauthorized");
    }
    return appResponse(req, res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  mode = "app";
  profile = VERCEL_LIKE;
  requests = [];
});

// ---------------------------------------------------------------------------
// Execução isolada do script
// ---------------------------------------------------------------------------
/** Ambiente mínimo para o Node correr (Windows e Linux), sem VERCEL_* herdadas. */
function isolatedEnv(extra = {}) {
  const keep = ["PATH", "Path", "SystemRoot", "windir", "TEMP", "TMP", "HOME", "USERPROFILE"];
  const env = Object.fromEntries(keep.filter((k) => process.env[k] != null).map((k) => [k, process.env[k]]));
  return { ...env, NO_COLOR: "1", ...extra };
}

function runVerify(args, extraEnv) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env: isolatedEnv(extraEnv), windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`verifyDeploy.js excedeu ${TIMEOUT} ms`));
    }, TIMEOUT - 2_000);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, output: stdout + stderr });
    });
  });
}

const bypassHeaderSeen = () => requests.some((r) => "x-vercel-protection-bypass" in r.headers);

/** Nenhum dos valores (nem fragmentos com ≥ 8 caracteres) aparece na saída. */
const expectNoLeak = (output, values) => {
  for (const value of values) {
    expect(output).not.toContain(value);
    expect(output).not.toContain(value.slice(0, 8));
    expect(output).not.toContain(value.slice(-8));
  }
};

// ---------------------------------------------------------------------------
describe("verifyDeploy.js (integração)", { timeout: TIMEOUT }, () => {
  test("sem bypass: site válido em --local → código 0 e saída como antes (sem linha Bypass)", async () => {
    const { code, stdout, stderr } = await runVerify([base, "--local"]);
    expect(stderr).toBe("");
    expect(stdout).toContain(`Base: ${base} (local)`);
    expect(stdout).not.toContain("Bypass:");
    expect(stdout).not.toMatch(/^(FALHA|BLOQUEADO|INDETERMINADO)/m);
    expect(stdout).toMatch(/\d+ OK, 0 avisos, 0 falhas\n/);
    expect(code).toBe(0);
    expect(bypassHeaderSeen()).toBe(false);
  });

  test("segredo e lista fictícios em --local: código 0, 'Bypass: ignorado', sem cabeçalho nem valores na saída", async () => {
    const { code, output } = await runVerify([base, "--local"], {
      VERCEL_AUTOMATION_BYPASS_SECRET: SECRET,
      VERCEL_BYPASS_ALLOWED_ORIGINS: FAKE_PREVIEW,
    });
    expect(output).toContain("Bypass: ignorado (--local)");
    expect(code).toBe(0);
    expect(bypassHeaderSeen()).toBe(false);
    expectNoLeak(output, [SECRET]);
  });

  test("falha real da aplicação continua a ser FALHA (código 1), não bloqueio", async () => {
    // Sem --local exigem-se os cabeçalhos da Vercel (cache, segurança), que o
    // servidor local não emite: falha real da aplicação, não proteção.
    const { code, stdout } = await runVerify([base]);
    expect(stdout).toMatch(/^FALHA/m);
    expect(stdout).not.toMatch(/^(BLOQUEADO|INDETERMINADO)/m);
    expect(code).toBe(1);
  });

  test("Deployment Protection (302 → vercel.com/sso-api): BLOQUEADO e código 3, sem falsas falhas", async () => {
    mode = "protected";
    const { code, stdout } = await runVerify([base]);
    expect(stdout).toMatch(/^BLOQUEADO +\/ → Deployment Protection \(Vercel Authentication\) +HTTP 302 → https:\/\/vercel\.com\/sso-api; sem VERCEL_AUTOMATION_BYPASS_SECRET/m);
    expect(stdout).not.toMatch(/^FALHA/m);
    expect(stdout).not.toContain("nonce");
    expect(stdout).toContain("0 OK, 0 avisos, 0 falhas, 1 bloqueados, 0 indeterminados");
    expect(code).toBe(3);
  });

  test("Deployment Protection com segredo definido mas origem local não autorizada: não envia e não mostra o segredo", async () => {
    mode = "protected";
    const { code, output } = await runVerify([base], { VERCEL_AUTOMATION_BYPASS_SECRET: SECRET });
    expect(output).toContain(`Bypass: não enviado (origem ${base} não autorizada em VERCEL_BYPASS_ALLOWED_ORIGINS)`);
    expect(output).toContain("segredo não enviado: origem não autorizada");
    expect(code).toBe(3);
    expect(bypassHeaderSeen()).toBe(false);
    expectNoLeak(output, [SECRET]);
  });

  test("resposta ambígua (401): INDETERMINADO e código 3, nunca OK", async () => {
    mode = "ambiguous";
    const { code, stdout } = await runVerify([base]);
    expect(stdout).toMatch(/^INDETERMINADO +\/ → resposta 401\/403/m);
    expect(stdout).toContain("0 OK, 0 avisos, 0 falhas, 0 bloqueados, 1 indeterminados");
    expect(code).toBe(3);
  });

  const lines = (stdout, status) => stdout.split("\n").filter((l) => l.startsWith(status));

  describe("Netlify", () => {
    test("site conforme (301, maiúsculas → 301, /404 → 404, 416 sem Content-Range): código 0", async () => {
      profile = NETLIFY;
      const { code, stdout } = await runVerify([base]);
      expect(stdout).toContain("Plataforma: Netlify");
      expect(lines(stdout, "FALHA")).toEqual([]);
      expect(lines(stdout, "AVISO")).toEqual([]);
      expect(stdout).toMatch(/^OK +\/termos\.html\?ref=abc → 301\/308 \/termos\?ref=abc +HTTP 301/m);
      expect(stdout).toMatch(/^OK +\/Termos → 301\/308 \/termos \(maiúsculas\) +HTTP 301/m);
      expect(stdout).toMatch(/^OK +\/404 → 404/m);
      expect(stdout).toMatch(/^OK +.+ Range fora do ficheiro → 416 +sem Content-Range \(limitação residual aceite\)/m);
      expect(stdout).toMatch(/^OK +ambiente não oficial não indexável/m);
      expect(code).toBe(0);
    });

    test("308 também é permanente: aceite", async () => {
      profile = { ...NETLIFY, redirect: 308 };
      const { code, stdout } = await runVerify([base]);
      expect(lines(stdout, "FALHA")).toEqual([]);
      expect(stdout).toMatch(/^OK +\/termos\/ → 301\/308 \/termos +HTTP 308/m);
      expect(code).toBe(0);
    });

    test.each([302, 307])("redirect temporário %i: FALHA", async (status) => {
      profile = { ...NETLIFY, redirect: status };
      const { code, stdout } = await runVerify([base]);
      expect(lines(stdout, "FALHA").join("\n")).toContain(`/termos/ → 301/308 /termos`);
      expect(code).toBe(1);
    });

    test("/404 servido com 200 (regra 404! em falta): FALHA", async () => {
      profile = { ...NETLIFY, page404: 200 };
      const { code, stdout } = await runVerify([base]);
      expect(stdout).toMatch(/^FALHA +\/404 → 404 \(404\.html, noindex\) +HTTP 200/m);
      expect(code).toBe(1);
    });

    test("maiúsculas com 404 (sem a normalização observada): FALHA", async () => {
      profile = { ...NETLIFY, uppercase: "404" };
      const { code, stdout } = await runVerify([base]);
      expect(stdout).toMatch(/^FALHA +\/Termos → 301\/308 \/termos \(maiúsculas\) +HTTP 404/m);
      expect(code).toBe(1);
    });

    test("sem noindex e com cache imutável genérica (inclui 404 em /assets): FALHA (código 1)", async () => {
      // Regra genérica /assets/* (o defeito corrigido na Fase C.3.1), aqui em
      // todas as respostas, e _headers sem X-Robots-Tag
      const headers = Object.fromEntries(Object.entries(NETLIFY_HEADERS).filter(([k]) => k !== "X-Robots-Tag"));
      profile = { ...NETLIFY, headers: { ...headers, "Cache-Control": "public, max-age=31536000, immutable" } };
      const { code, stdout } = await runVerify([base]);
      const failed = lines(stdout, "FALHA").join("\n");
      expect(failed).toContain("ambiente não oficial não indexável");
      expect(failed).toContain("/assets/nao-existe.js → 404 sem cache imutável");
      expect(failed).toContain("HTML com cache imutável");
      expect(code).toBe(1);
    });

    test("site privado (401 da Netlify): BLOQUEADO e código 3, nunca OK; o segredo da Vercel nunca é enviado", async () => {
      mode = "netlify-private";
      const { code, stdout, output } = await runVerify([base], { VERCEL_AUTOMATION_BYPASS_SECRET: SECRET });
      expect(stdout).toContain("Plataforma: Netlify");
      expect(stdout).toMatch(/^BLOQUEADO +\/ → autenticação da Netlify \(site privado, login Netlify\) +HTTP 401; sem bypass na Netlify/m);
      expect(stdout).toContain("0 OK, 0 avisos, 0 falhas, 1 bloqueados, 0 indeterminados");
      expect(code).toBe(3);
      expect(bypassHeaderSeen()).toBe(false);
      expectNoLeak(output, [SECRET]);
    });
  });

  describe("Vercel: contrato anterior mantido (as diferenças da Netlify não se aplicam)", () => {
    test("site conforme: 308, maiúsculas → 404, código 0", async () => {
      profile = VERCEL_REMOTE;
      const { code, stdout } = await runVerify([base]);
      expect(stdout).toContain("Plataforma: Vercel");
      expect(lines(stdout, "FALHA")).toEqual([]);
      expect(lines(stdout, "AVISO")).toEqual([]);
      expect(stdout).toMatch(/^OK +\/termos\/ → 308 \/termos +HTTP 308/m);
      expect(stdout).toMatch(/^OK +\/Termos → 404 \(404\.html, noindex\)/m);
      expect(code).toBe(0);
    });

    test("301 em vez de 308: FALHA", async () => {
      profile = { ...VERCEL_REMOTE, redirect: 301 };
      const { code, stdout } = await runVerify([base]);
      expect(stdout).toMatch(/^FALHA +\/termos\/ → 308 \/termos +HTTP 301/m);
      expect(code).toBe(1);
    });

    test("maiúsculas com redirect em vez de 404: FALHA", async () => {
      profile = { ...VERCEL_REMOTE, uppercase: "redirect" };
      const { code, stdout } = await runVerify([base]);
      expect(stdout).toMatch(/^FALHA +\/Termos → 404 \(404\.html, noindex\) +HTTP 308/m);
      expect(code).toBe(1);
    });

    test("redirects acrescentados ainda não confirmados na Vercel: AVISO, não FALHA", async () => {
      profile = { ...VERCEL_REMOTE, skip: ["/index.html", "/privacidade.html"], dropHtmlQuery: true };
      const { code, stdout } = await runVerify([base]);
      const warned = lines(stdout, "AVISO").join("\n");
      expect(warned).toContain("/index.html → 308 /");
      expect(warned).toContain("/privacidade.html → 308 /privacidade");
      expect(warned).toContain("/termos.html?ref=abc → 308 /termos?ref=abc");
      expect(stdout).toMatch(/^OK +\/termos\.html → 308 \/termos +HTTP 308/m); // preexistente: continua obrigatório
      expect(lines(stdout, "FALHA")).toEqual([]);
      expect(code).toBe(0);
    });
  });

  describe("destino dos redirects: origem, caminho, query e sem fragmento", () => {
    test("Location absoluto para a origem esperada: aceite (como o relativo)", async () => {
      profile = { ...VERCEL_LIKE, location: "absolute" };
      const { code, stdout } = await runVerify([base, "--local"]);
      expect(stdout).toMatch(/^OK +\/termos\/\?ref=abc → 308 \/termos\?ref=abc +HTTP 308/m);
      expect(lines(stdout, "FALHA")).toEqual([]);
      expect(code).toBe(0);
    });

    test.each([
      ["outro hostname com o mesmo caminho e query", "other-host", /origem http:\/\/outro-host\.invalid/],
      ["fragmento inesperado", "fragment", /fragmento inesperado/],
    ])("%s: FALHA, sem seguir o redirect externo", async (_label, location, detail) => {
      profile = { ...VERCEL_LIKE, location };
      const { code, stdout } = await runVerify([base, "--local"]);
      const failed = lines(stdout, "FALHA").join("\n");
      expect(failed).toContain("/termos/?ref=abc → 308 /termos?ref=abc");
      expect(failed).toMatch(detail);
      expect(code).toBe(1);
      expect(requests.some((r) => r.headers.host?.startsWith("outro-host"))).toBe(false);
    });
  });

  describe("local (vite preview): mesmo contrato da Vercel", () => {
    test.each([302, 307])("redirect temporário %i: FALHA", async (status) => {
      profile = { ...VERCEL_LIKE, redirect: status };
      const { code, stdout } = await runVerify([base, "--local"]);
      expect(stdout).toMatch(new RegExp(`^FALHA +/termos/ → 308 /termos +HTTP ${status}`, "m"));
      expect(code).toBe(1);
    });

    test("416 sem Content-Range: FALHA (aceite só na Netlify)", async () => {
      profile = { ...VERCEL_LIKE, contentRange416: false };
      const { code, stdout } = await runVerify([base, "--local"]);
      expect(stdout).toMatch(/^FALHA +.+ Range fora do ficheiro → 416 +sem content-range/m);
      expect(code).toBe(1);
    });

    test.each([
      ["Content-Range incorreto no 206", "bad-content-range", /content-range "bytes 1-1023/],
      ["bytes sobrepostos diferentes", "corrupt-overlap", /bytes sobrepostos diferentes/],
      ["tamanho total menor do que os intervalos (/1000)", "total-too-small", /tamanho total incompatível com os intervalos \(1000\)/],
      ["tamanho total que não é inteiro seguro", "total-unsafe", /tamanho total incompatível/],
      ["MIME errado na segunda resposta 206", "mime-second", /content-type \(512-1535\) text\/html/],
    ])("Range: %s → FALHA", async (_label, range, detail) => {
      profile = { ...VERCEL_LIKE, range };
      const { code, stdout } = await runVerify([base, "--local"]);
      const failed = lines(stdout, "FALHA").join("\n");
      expect(failed).toContain("Range → 206 (intervalos consistentes)");
      expect(failed).toMatch(detail);
      expect(code).toBe(1);
    });
  });

  test("plataforma não identificada: AVISO explícito e nenhum requisito dependente da plataforma dado como OK", async () => {
    profile = UNKNOWN;
    const { code, stdout } = await runVerify([base]);
    expect(stdout).toContain("Plataforma: não identificada");
    expect(stdout).toMatch(/^AVISO +plataforma não identificada/m);
    expect(stdout).toMatch(/^AVISO +\/termos\/ → 301\/308 \/termos +HTTP 308; plataforma não identificada: não comprovado/m);
    expect(stdout).toMatch(/^AVISO +\/Termos → 404 ou 301\/308 \/termos \(maiúsculas\)/m);
    expect(stdout).toMatch(/^AVISO +.+ Range fora do ficheiro → 416/m);
    expect(stdout).toMatch(/^AVISO +ambiente não oficial não indexável/m);
    expect(stdout).not.toMatch(/^OK +\/(termos\/|Termos|404) /m);
    expect(stdout).toMatch(/^OK +\/ → 200, HTML e metadados/m); // verificações comuns mantêm-se
    expect(lines(stdout, "FALHA")).toEqual([]);
    expect(code).toBe(0); // avisos não alteram a semântica dos códigos de saída
  });

  describe("configuração inválida → código 2, sem pedidos e sem valores na saída", () => {
    test.each([
      ["lista com http://", { VERCEL_BYPASS_ALLOWED_ORIGINS: "http://ria-canal-hair-design-abc123xyz-escopo.vercel.app" }, "entrada n.º 1 rejeitada — não é HTTPS", []],
      ["lista com domínio de produção", { VERCEL_BYPASS_ALLOWED_ORIGINS: `${FAKE_PREVIEW},https://www.riacanalhairdesign.pt` }, "entrada n.º 2 rejeitada — domínio ou alias de produção", []],
      ["segredo colado na lista", { VERCEL_BYPASS_ALLOWED_ORIGINS: SECRET }, "entrada n.º 1 rejeitada — não é um URL válido", [SECRET]],
      [
        "variáveis trocadas",
        { VERCEL_AUTOMATION_BYPASS_SECRET: FAKE_PREVIEW, VERCEL_BYPASS_ALLOWED_ORIGINS: SECRET },
        "entrada n.º 1 rejeitada — não é um URL válido",
        [SECRET, FAKE_PREVIEW.replace("https://", "")],
      ],
      [
        "segredo repetido nas duas variáveis",
        { VERCEL_AUTOMATION_BYPASS_SECRET: SECRET, VERCEL_BYPASS_ALLOWED_ORIGINS: `${FAKE_PREVIEW},${SECRET}` },
        "entrada n.º 2 rejeitada — não é um URL válido",
        [SECRET],
      ],
      [
        "URL com credenciais",
        { VERCEL_BYPASS_ALLOWED_ORIGINS: `https://utilizador-ficticio:${SECRET}@ria-canal-hair-design-abc123xyz-escopo.vercel.app` },
        "entrada n.º 1 rejeitada — contém credenciais",
        [SECRET, "utilizador-ficticio"],
      ],
      [
        "entrada com segredo no caminho e na query",
        { VERCEL_BYPASS_ALLOWED_ORIGINS: `${FAKE_PREVIEW}/${SECRET}?token=${SECRET}` },
        "entrada n.º 1 rejeitada — não é uma origem pura",
        [SECRET],
      ],
      ["segredo com espaços", { VERCEL_AUTOMATION_BYPASS_SECRET: `${SECRET} parte-dois-ficticia` }, "VERCEL_AUTOMATION_BYPASS_SECRET contém espaços", [SECRET, "parte-dois-ficticia"]],
    ])("%s", async (_label, env, expectedMessage, sensitive) => {
      const { code, stdout, stderr } = await runVerify([base], env);
      expect(code).toBe(2);
      expect(stdout).toBe("");
      expect(stderr).toContain("Configuração inválida:");
      expect(stderr).toContain(expectedMessage);
      expect(requests).toHaveLength(0);
      expectNoLeak(stdout + stderr, sensitive);
    });
  });
});
