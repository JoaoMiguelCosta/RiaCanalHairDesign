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

let mode = "app";
let requests = [];
let server;
let base;

function appResponse(req, res) {
  const url = new URL(req.url, "http://127.0.0.1");
  const send = (status, type, body, headers = {}) => {
    res.writeHead(status, { "Content-Type": type, ...headers });
    res.end(body);
  };
  const redirect = (to) => {
    res.writeHead(308, { Location: to + url.search });
    res.end();
  };
  if (PAGES.has(url.pathname)) return send(200, "text/html; charset=utf-8", PAGES.get(url.pathname));
  if (url.pathname === "/termos/" || url.pathname === "/termos.html") return redirect("/termos");
  if (url.pathname === "/privacidade/") return redirect("/privacidade");
  if (url.pathname === "/robots.txt")
    return send(200, "text/plain; charset=utf-8", "User-agent: *\nSitemap: https://www.riacanalhairdesign.pt/sitemap.xml\n");
  if (url.pathname === "/sitemap.xml") return send(200, "application/xml", "<?xml version=\"1.0\"?><urlset></urlset>");
  if (url.pathname === "/assets/app-test.js") return send(200, "text/javascript", "export {};");
  if (url.pathname === "/assets/app-test.css") return send(200, "text/css", "body{}");
  return send(404, "text/html; charset=utf-8", NOT_FOUND);
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers });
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
