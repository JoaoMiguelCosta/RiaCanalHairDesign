#!/usr/bin/env node
// scripts/verifyDeploy.js
// Verificação HTTP de um deployment (Vercel, Netlify ou o `vite preview`
// local): códigos de estado, redirects, tipos MIME, metadados no HTML
// inicial, cache, Range e cabeçalhos de segurança.
// Só faz pedidos GET de leitura; não altera nada. Sem dependências (Node 24).
//
// Uso:
//   node scripts/verifyDeploy.js <baseUrl> [--local] [--domain]
//
//   <baseUrl>  ex.: https://<preview>.vercel.app, https://<site>.netlify.app
//              ou http://127.0.0.1:4173
//   --local    `vite preview`: não exige cabeçalhos da plataforma (cache,
//              segurança), que o servidor local não emite
//   --domain   verifica também apex → www e HTTP → HTTPS do domínio público
//
// A plataforma (Vercel/Netlify) é detetada pelos cabeçalhos da resposta a "/";
// com --local aplica-se o contrato da emulação local. Os requisitos que
// dependem da plataforma estão em scripts/deployRules.js (fonte única); numa
// plataforma não identificada, nenhum desses requisitos é dado como
// comprovado (aviso).
//
// Previews protegidos (Vercel Authentication): definir na sessão do terminal
// VERCEL_AUTOMATION_BYPASS_SECRET e VERCEL_BYPASS_ALLOWED_ORIGINS (origem
// exata do Preview confirmada na Vercel). O segredo só é enviado, por
// cabeçalho, a essa origem (sempre *.vercel.app; nunca a domínios Netlify);
// nunca é mostrado. Ver scripts/protectionBypass.js e docs/RELEASE.md §2.
// Sites Netlify privados (login Netlify, 401): BLOQUEADO; não há bypass.
//
// Códigos de saída: 0 sem falhas; 1 alguma verificação obrigatória falhou;
// 2 uso ou configuração inválidos; 3 sem falhas da aplicação, mas com
// pedidos BLOQUEADOS por proteção de acesso (Vercel ou Netlify) ou
// INDETERMINADOS (401/403).

import {
  BypassConfigError,
  ORIGINS_ENV,
  SECRET_ENV,
  classifyResponse,
  configSensitiveValues,
  createGet,
  describeLocation,
  isNetlify,
  parseAllowedOrigins,
  readBypassSecret,
  redact,
} from "./protectionBypass.js";
import { CONTRACTS, evaluateHsts, redirectTargetProblem } from "./deployRules.js";

const SITE = "https://www.riacanalhairdesign.pt";
const APEX = "riacanalhairdesign.pt";
const NOT_FOUND_TITLE = "Página não encontrada | Ria Canal Hair Design";
const AUDIO = "/audio/IlyaSound_-_Inspiring_Background_Music.mp3";
const PERMANENT = new Set([301, 308]); // só para --domain (apex → www), como antes

const args = process.argv.slice(2);
const base = args.find((a) => !a.startsWith("--"))?.replace(/\/$/, "");
const LOCAL = args.includes("--local");
const DOMAIN = args.includes("--domain");
if (!base) {
  console.error("Uso: node scripts/verifyDeploy.js <baseUrl> [--local] [--domain]");
  process.exit(2);
}
const isProductionHost = new URL(base).host === new URL(SITE).host;
const isHttps = new URL(base).protocol === "https:";

// Leitura da configuração do bypass. As mensagens de BypassConfigError nunca
// reproduzem valores (só nomes das variáveis, posição e motivo); um erro
// inesperado nesta fase mostra apenas o tipo, não a mensagem nem a stack. Por
// precaução, ocultam-se ainda todos os valores das duas variáveis (podem estar
// trocadas, pelo que não basta ocultar o "segredo").
let secret = null;
let allowedOrigins;
try {
  secret = readBypassSecret(process.env);
  allowedOrigins = parseAllowedOrigins(process.env[ORIGINS_ENV]);
} catch (err) {
  const message =
    err instanceof BypassConfigError
      ? `Configuração inválida: ${err.message}`
      : `Configuração inválida: erro inesperado ao ler ${SECRET_ENV}/${ORIGINS_ENV} (${err?.name ?? "Error"})`;
  console.error(redact(message, configSensitiveValues(process.env)));
  process.exit(2);
}
const bypassConfigured = Boolean(secret) || allowedOrigins.size > 0;
const out = (line = "") => console.log(redact(line, secret));

const { get: rawGet, bypass } = createGet({ base, secret, allowedOrigins, local: LOCAL });

// Classificação de cada resposta da origem da base (proteção de acesso vs.
// aplicação). WeakMap: não altera o objeto Response.
const classes = new WeakMap();
const urlOf = (path) => (path.startsWith("http") ? path : base + path);
const get = async (path, init) => {
  const res = await rawGet(path, init);
  classes.set(res, { kind: LOCAL ? "app" : classifyResponse(res, urlOf(path), base), url: urlOf(path) });
  return res;
};

const BLOCKING = new Set(["protection", "netlify-protection"]);
const results = [];
const record = (ok, name, detail = "", { warnOnly = false } = {}) =>
  results.push({ status: ok ? "OK" : warnOnly ? "AVISO" : "FALHA", name, detail });

/**
 * Se a resposta é um bloqueio (confirmado ou ambíguo) de uma proteção de
 * acesso, regista BLOQUEADO/INDETERMINADO em vez de FALHA e devolve true.
 */
const blocked = (res, name) => {
  const info = classes.get(res);
  if (!info || info.kind === "app") return false;
  const where = describeLocation(res, info.url);
  results.push({
    status: BLOCKING.has(info.kind) ? "BLOQUEADO" : "INDETERMINADO",
    name,
    detail: `HTTP ${res.status}${where ? ` → ${where}` : ""}`,
  });
  return true;
};

const header = (res, name) => res.headers.get(name) ?? "";
const count = (html, re) => (html.match(re) ?? []).length;
const attr = (html, re) => html.match(re)?.[1];
const decode = (text) =>
  text
    ?.replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** "local" | "netlify" | "vercel" | "desconhecida" (definida após a pré-verificação). */
let platform = "local";
const detectPlatform = (res) => {
  if (LOCAL) return "local";
  if (isNetlify(res)) return "netlify";
  if (/^vercel$/i.test(header(res, "server")) || res.headers.has("x-vercel-id")) return "vercel";
  return "desconhecida";
};
const PLATFORM_LABEL = { netlify: "Netlify", vercel: "Vercel", desconhecida: "não identificada" };
let contract = CONTRACTS.local;

/**
 * Regista um requisito que depende da plataforma, com o nível do contrato
 * ("require" → FALHA, "warn" → AVISO). Numa plataforma não identificada um
 * resultado aceite nunca é OK: fica AVISO ("não comprovado").
 */
const recordPlatform = (ok, name, detail, level) => {
  if (ok && !contract.confirmed) {
    return record(false, name, [detail, "plataforma não identificada: não comprovado"].filter(Boolean).join("; "), { warnOnly: true });
  }
  record(ok, name, detail, { warnOnly: level === "warn" });
};

async function checkPage(path, { title, canonical, home = false }) {
  const res = await get(path);
  const name = `${path} → 200, HTML e metadados`;
  if (blocked(res, name)) return null;
  const html = await res.text();
  const problems = [];
  if (res.status !== 200) problems.push(`HTTP ${res.status}`);
  if (!/text\/html/.test(header(res, "content-type"))) problems.push(`content-type ${header(res, "content-type")}`);
  if (count(html, /<title>/g) !== 1) problems.push("<title> não único");
  const pageTitle = decode(attr(html, /<title>([^<]*)<\/title>/));
  if (pageTitle !== title) problems.push(`title "${pageTitle}"`);
  if (count(html, /rel="canonical"/g) !== 1) problems.push("canonical não único");
  if (attr(html, /<link rel="canonical" href="([^"]+)"/) !== canonical) problems.push("canonical incorreto");
  if (attr(html, /property="og:url" content="([^"]+)"/) !== canonical) problems.push("og:url incorreto");
  for (const tag of ['property="og:title"', 'property="og:image"', 'name="twitter:card"', 'name="description"']) {
    if (count(html, new RegExp(tag, "g")) !== 1) problems.push(`${tag} ausente/duplicado`);
  }
  if (/name="robots" content="[^"]*noindex/.test(html)) problems.push("noindex numa página indexável");
  const jsonLd = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  if (home) {
    try {
      const data = JSON.parse(jsonLd[0] ?? "");
      if (data["@type"] !== "HairSalon" || jsonLd.length !== 1) problems.push("JSON-LD HairSalon em falta");
    } catch {
      problems.push("JSON-LD inválido");
    }
  } else if (jsonLd.length) {
    problems.push("JSON-LD fora da Home");
  }
  const cache = header(res, "cache-control");
  if (/immutable/.test(cache)) problems.push(`HTML com cache imutável (${cache})`);
  record(!problems.length, name, problems.join("; "));
  return html;
}

/**
 * Valida um redirect permanente já obtido (códigos do contrato da
 * plataforma: 308 na Vercel/local, 301 ou 308 na Netlify); segue para o
 * destino (sempre na origem da base).
 */
async function evaluateRedirect(res, from, to, name, level) {
  const location = header(res, "location");
  // Origem (protocolo, host, porta), caminho e query exatos; sem fragmento.
  // O destino nunca é seguido fora da origem da base (get(to) é relativo).
  const targetProblem = redirectTargetProblem(location, base + from, new URL(to, base).href);
  const ok = contract.redirectStatus.includes(res.status) && targetProblem === null;
  const detail = ok ? `HTTP ${res.status}` : `HTTP ${res.status} location="${location}"${targetProblem ? ` (${targetProblem})` : ""}`;
  recordPlatform(ok, name, detail, level);
  if (ok) {
    const final = await get(to);
    if (blocked(final, `${to} (destino) → 200`)) return;
    record(final.status === 200, `${to} (destino) → 200`, `HTTP ${final.status}`);
  }
}

/** `added`: redirect acrescentado nesta fase (nível contract.newRedirects). */
async function checkRedirect(from, to, { added = false } = {}) {
  const name = `${from} → ${contract.redirectStatus.join("/")} ${to}`;
  const res = await get(from);
  if (blocked(res, name)) return;
  await evaluateRedirect(res, from, to, name, added ? contract.newRedirects : "require");
}

/** Problemas de uma resposta que devia ser o 404.html (exceto o código). */
function notFoundBodyProblems(html) {
  const problems = [];
  if (!html.includes(`<title>${NOT_FOUND_TITLE}</title>`)) problems.push("não é o 404.html");
  if (!/name="robots" content="noindex"/.test(html)) problems.push("sem noindex");
  if (html.includes('"@type":"HairSalon"')) problems.push("devolve o HTML da Home");
  return problems;
}

/** URL que deve devolver o 404.html com HTTP 404 (obrigatório, como antes). */
async function checkNotFound(path) {
  const name = `${path} → 404 (404.html, noindex)`;
  const res = await get(path);
  if (blocked(res, name)) return;
  const problems = notFoundBodyProblems(await res.text());
  if (res.status !== 404) problems.unshift(`HTTP ${res.status}`);
  record(!problems.length, name, problems.join("; "));
}

/**
 * /404: o documento de erro (noindex) é sempre obrigatório; o código 404 tem
 * o nível do contrato (obrigatório na Netlify, aviso na Vercel/local, onde é
 * servido com 200).
 */
async function checkNotFoundPath() {
  const name = "/404 → 404 (404.html, noindex)";
  const res = await get("/404");
  if (blocked(res, name)) return;
  const problems = notFoundBodyProblems(await res.text());
  if (problems.length) return record(false, name, [`HTTP ${res.status}`, ...problems].join("; "));
  recordPlatform(res.status === 404, name, res.status === 404 ? "" : `HTTP ${res.status} com o documento de erro (noindex)`, contract.notFoundPath404);
}

/**
 * Maiúsculas. Vercel/local: 404 obrigatório (rotas sensíveis a maiúsculas),
 * exatamente como antes. Netlify: redirect permanente para minúsculas
 * obrigatório. Plataforma não identificada: qualquer um, como aviso.
 */
async function checkUppercase(from, to) {
  if (contract.uppercase.length === 1 && contract.uppercase[0] === "404") return checkNotFound(from);
  const accepted = contract.uppercase.map((o) => (o === "404" ? "404" : `${contract.redirectStatus.join("/")} ${to}`));
  const name = `${from} → ${accepted.join(" ou ")} (maiúsculas)`;
  const res = await get(from);
  if (blocked(res, name)) return;
  if (res.status >= 300 && res.status < 400 && contract.uppercase.includes("redirect")) {
    return evaluateRedirect(res, from, to, name, "require");
  }
  const problems = notFoundBodyProblems(await res.text());
  if (res.status !== 404 || !contract.uppercase.includes("404")) problems.unshift(`HTTP ${res.status}`);
  recordPlatform(!problems.length, name, problems.length ? problems.join("; ") : "HTTP 404", "require");
}

async function checkFile(path, type, mustContain) {
  const res = await get(path);
  if (blocked(res, `${path} → 200 ${type.source}`)) return;
  const body = await res.text();
  const problems = [];
  if (res.status !== 200) problems.push(`HTTP ${res.status}`);
  if (!type.test(header(res, "content-type"))) problems.push(`content-type ${header(res, "content-type")}`);
  if (/^\s*<!doctype html>/i.test(body)) problems.push("devolve HTML");
  if (mustContain && !body.includes(mustContain)) problems.push(`sem "${mustContain}"`);
  record(!problems.length, `${path} → 200 ${type.source}`, problems.join("; "));
}

async function checkAssets(homeHtml) {
  if (homeHtml === null) {
    // A Home foi bloqueada/indeterminada: sem HTML não há assets a verificar
    // (não é uma falha da aplicação).
    results.push({ status: "INDETERMINADO", name: "assets de entrada referenciados no HTML", detail: "Home sem resposta da aplicação" });
    return;
  }
  const js = attr(homeHtml, /<script type="module" crossorigin src="([^"]+)"/);
  const css = attr(homeHtml, /<link rel="stylesheet" crossorigin href="([^"]+)"/);
  for (const [path, type] of [
    [js, /javascript/],
    [css, /text\/css/],
  ]) {
    if (!path) {
      record(false, "asset de entrada referenciado no HTML", "não encontrado");
      continue;
    }
    const res = await get(path);
    if (blocked(res, `${path} → 200 ${type.source}${LOCAL ? "" : ", cache imutável"}`)) continue;
    const cache = header(res, "cache-control");
    const problems = [];
    if (res.status !== 200) problems.push(`HTTP ${res.status}`);
    if (!type.test(header(res, "content-type"))) problems.push(`content-type ${header(res, "content-type")}`);
    const immutable = /max-age=31536000/.test(cache) && /immutable/.test(cache);
    if (!LOCAL && !immutable) problems.push(`cache-control "${cache}"`);
    record(!problems.length, `${path} → 200 ${type.source}${LOCAL ? "" : ", cache imutável"}`, problems.join("; "));
  }
}

/**
 * Range (vídeo/áudio): dois intervalos sobrepostos do mesmo ficheiro → 206
 * com Content-Range exato, nº de bytes certo, bytes sobrepostos iguais e
 * prefixo MP3; depois um intervalo para lá do fim → 416.
 * Prova a CONSISTÊNCIA dos intervalos servidos, não a integridade face ao
 * ficheiro original (não há bytes de referência; evita-se descarregar o
 * ficheiro completo em cada execução).
 */
async function checkRange() {
  const name = `${AUDIO} Range → 206 (intervalos consistentes)`;
  const a = await get(AUDIO, { headers: { Range: "bytes=0-1023" } });
  if (blocked(a, name)) return;
  const bodyA = Buffer.from(await a.arrayBuffer());
  const b = await get(AUDIO, { headers: { Range: "bytes=512-1535" } });
  if (blocked(b, name)) return;
  const bodyB = Buffer.from(await b.arrayBuffer());
  const rangeA = header(a, "content-range").match(/^bytes 0-1023\/(\d+)$/);
  const rangeB = header(b, "content-range").match(/^bytes 512-1535\/(\d+)$/);
  const problems = [];
  let total = null; // tamanho declarado, só quando válido e coerente
  if (a.status !== 206 || b.status !== 206) problems.push(`HTTP ${a.status}/${b.status}`);
  if (!rangeA || !rangeB) problems.push(`content-range "${header(a, "content-range")}" / "${header(b, "content-range")}"`);
  else if (rangeA[1] !== rangeB[1]) problems.push("tamanho total inconsistente");
  else if (!Number.isSafeInteger(Number(rangeA[1])) || Number(rangeA[1]) <= 1535) {
    // o tamanho tem de ser um inteiro seguro maior do que o último byte pedido (1535)
    problems.push(`tamanho total incompatível com os intervalos (${rangeA[1]})`);
  } else total = Number(rangeA[1]);
  for (const [label, res] of [["0-1023", a], ["512-1535", b]]) {
    if (!/^audio\/mpeg/i.test(header(res, "content-type"))) problems.push(`content-type (${label}) ${header(res, "content-type")}`);
  }
  if (bodyA.length !== 1024 || bodyB.length !== 1024) problems.push(`bytes recebidos ${bodyA.length}/${bodyB.length}`);
  else if (!bodyA.subarray(512).equals(bodyB.subarray(0, 512))) problems.push("bytes sobrepostos diferentes");
  else if (bodyA.subarray(0, 3).toString("latin1") !== "ID3") problems.push("início do ficheiro não é MP3 (ID3)");
  record(!problems.length, name, problems.join("; "));
  if (total !== null) await checkUnsatisfiableRange(total);
}

async function checkUnsatisfiableRange(total) {
  const name = `${AUDIO} Range fora do ficheiro → 416`;
  const res = await get(AUDIO, { headers: { Range: `bytes=${total + 1000}-` } });
  if (blocked(res, name)) return;
  await res.arrayBuffer();
  const contentRange = header(res, "content-range");
  const problems = [];
  if (res.status !== 416) problems.push(`HTTP ${res.status}`);
  if (contentRange && contentRange !== `bytes */${total}`) problems.push(`content-range "${contentRange}"`);
  // A Netlify não envia Content-Range no 416 e não permite configurá-lo
  // (limitação aceite, docs/NETLIFY.md); na Vercel/local é exigido.
  const optional = contract.contentRangeOn416 === "optional";
  if (!contentRange && !optional) problems.push("sem content-range");
  const note = !contentRange && optional ? "sem Content-Range (limitação residual aceite)" : "";
  recordPlatform(!problems.length, name, problems.join("; ") || note, "require");
}

async function checkSecurityHeaders() {
  const res = await get("/");
  const blockedRoot = blocked(res, "cabeçalhos de segurança em /");
  const expected = {
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-frame-options": "SAMEORIGIN",
    "content-security-policy": "frame-ancestors 'self'",
  };
  const missing = Object.entries(expected)
    .filter(([k, v]) => header(res, k).toLowerCase() !== v.toLowerCase())
    .map(([k]) => `${k}="${header(res, k)}"`);
  if (!blockedRoot) {
    record(!missing.length, "cabeçalhos de segurança em /", missing.join("; "));
    if (isHttps) {
      // Obrigatório em HTTPS (Vercel: confirmado na produção e documentado;
      // Netlify: _headers gerado). Regras em deployRules.evaluateHsts.
      const hsts = header(res, "strict-transport-security");
      const { problems, warnings } = evaluateHsts(hsts, { production: isProductionHost });
      const detail = `strict-transport-security="${hsts}"`;
      record(!problems.length, "HSTS em / (max-age ≥ 1 ano)", problems.length ? `${problems.join("; ")}; ${detail}` : detail);
      if (warnings.length) record(false, "HSTS em / (avisos)", warnings.join("; "), { warnOnly: true });
    }
  }
  const asset404 = await get("/assets/nao-existe.js");
  if (blocked(asset404, "nosniff também nas respostas 404")) return;
  record(
    header(asset404, "x-content-type-options") === "nosniff",
    "nosniff também nas respostas 404",
    `x-content-type-options="${header(asset404, "x-content-type-options")}"`
  );
}

/**
 * Um asset inexistente (mesmo com nome no formato com hash) não pode ficar
 * com cache imutável. Falha na Netlify (regras por ficheiro no _headers);
 * aviso noutras plataformas (Vercel: risco aceite, docs/RELEASE.md §3.1).
 */
async function checkMissingAssetCache() {
  for (const path of ["/assets/nao-existe.js", "/assets/index-00000000.js"]) {
    const name = `${path} → 404 sem cache imutável`;
    const res = await get(path);
    if (blocked(res, name)) continue;
    await res.arrayBuffer();
    const cache = header(res, "cache-control");
    const detail = `HTTP ${res.status} cache-control="${cache}"`;
    if (res.status !== 404) record(false, name, detail);
    else recordPlatform(!/immutable/.test(cache), name, detail, contract.immutableOnMissingAsset);
  }
}

async function checkIndexingPolicy() {
  const res = await get("/");
  const name = isProductionHost
    ? "produção indexável (sem X-Robots-Tag: noindex)"
    : "ambiente não oficial não indexável (X-Robots-Tag: noindex)";
  if (blocked(res, name)) return;
  const robotsTag = header(res, "x-robots-tag");
  if (isProductionHost) {
    record(!/noindex/i.test(robotsTag), name, `x-robots-tag="${robotsTag}"`);
  } else {
    // Netlify: o _headers gerado inclui noindex por omissão → obrigatório.
    // Vercel: a plataforma acrescenta-o aos domínios de preview; confirma-se
    // aqui em vez de assumir (aviso).
    recordPlatform(/noindex/i.test(robotsTag), name, `x-robots-tag="${robotsTag}"`, contract.noindexOffProduction);
  }
}

/** Segue redirects manualmente: devolve os saltos (deteta ciclos). */
async function hops(url, max = 6) {
  const chain = [];
  let current = url;
  for (let i = 0; i < max; i++) {
    const res = await get(current);
    chain.push({ url: current, status: res.status });
    const location = header(res, "location");
    if (res.status < 300 || res.status >= 400 || !location) return chain;
    current = new URL(location, current).href;
    if (chain.some((h) => h.url === current)) {
      chain.push({ url: current, status: "CICLO" });
      return chain;
    }
  }
  chain.push({ url: current, status: "DEMASIADOS SALTOS" });
  return chain;
}

async function checkDomain() {
  for (const start of [`http://${APEX}/termos?ref=1`, `https://${APEX}/termos?ref=1`, `http://www.${APEX}/termos?ref=1`]) {
    const chain = await hops(start);
    const last = chain.at(-1);
    const redirects = chain.slice(0, -1);
    const describe = chain.map((h) => `${h.status} ${h.url}`).join(" → ");
    record(
      last.status === 200 && last.url === `${SITE}/termos?ref=1`,
      `${start} termina em ${SITE}/termos?ref=1 (query preservada, sem ciclos)`,
      describe
    );
    record(
      redirects.every((h) => PERMANENT.has(h.status)),
      `${start}: redirects permanentes (301/308)`,
      describe,
      { warnOnly: true } // apex → www 307 → 308 depende do dashboard (autorização)
    );
  }
}

const BYPASS_LABEL = {
  inativo: `inativo (${SECRET_ENV} não definido)`,
  ignorado: "ignorado (--local)",
  ativo: `ativo (origem autorizada: ${bypass.origin})`,
  "não enviado": `não enviado (origem ${bypass.origin} não autorizada em ${ORIGINS_ENV})`,
};

/** Motivo de um bloqueio confirmado da Vercel, conforme o estado do bypass. */
const blockReason = () =>
  ({
    inativo: `sem ${SECRET_ENV}`,
    ignorado: "--local não usa o bypass",
    ativo: "segredo enviado e rejeitado (inválido, revogado ou de outro projeto)",
    "não enviado": `segredo não enviado: origem não autorizada em ${ORIGINS_ENV}`,
  })[bypass.state];

const PROBE_LABEL = {
  protection: "/ → Deployment Protection (Vercel Authentication)",
  "netlify-protection": "/ → autenticação da Netlify (site privado, login Netlify)",
  ambiguous: "/ → resposta 401/403 ou redirect para vercel.com sem indicador de proteção conhecido",
};
const PROBE_REASON = {
  protection: blockReason,
  "netlify-protection": () => "sem bypass na Netlify: validar com o site acessível (ver docs/NETLIFY.md)",
  ambiguous: () => "não é possível validar a aplicação",
};

const printResults = () => {
  const width = Math.max(...results.map((r) => r.name.length));
  const statusWidth = Math.max(6, ...results.map((r) => r.status.length + 1));
  for (const r of results) {
    out(`${r.status.padEnd(statusWidth)} ${r.name.padEnd(width)}  ${r.detail}`);
  }
  const n = (s) => results.filter((r) => r.status === s).length;
  const [failed, warned, blockedN, unknown] = [n("FALHA"), n("AVISO"), n("BLOQUEADO"), n("INDETERMINADO")];
  const ok = results.length - failed - warned - blockedN - unknown;
  const extra = blockedN || unknown ? `, ${blockedN} bloqueados, ${unknown} indeterminados` : "";
  out(`\n${ok} OK, ${warned} avisos, ${failed} falhas${extra}`);
  // exitCode (não process.exit): deixa fechar os sockets do fetch
  process.exitCode = failed ? 1 : blockedN || unknown ? 3 : 0;
};

const main = async () => {
  out(`Base: ${base}${LOCAL ? " (local)" : ""}`);
  if (bypassConfigured) out(`Bypass: ${BYPASS_LABEL[bypass.state]}`);

  // Pré-verificação: se a Home está atrás de uma proteção de acesso, as
  // restantes verificações só produziriam falsas falhas da aplicação.
  const probe = await get("/");
  const probeKind = classes.get(probe).kind;
  platform = detectPlatform(probe);
  contract = CONTRACTS[platform];
  if (!LOCAL) out(`Plataforma: ${PLATFORM_LABEL[platform]}`);
  out();
  if (probeKind !== "app") {
    const where = describeLocation(probe, urlOf("/"));
    results.push({
      status: BLOCKING.has(probeKind) ? "BLOQUEADO" : "INDETERMINADO",
      name: PROBE_LABEL[probeKind],
      detail: `HTTP ${probe.status}${where ? ` → ${where}` : ""}; ${PROBE_REASON[probeKind]()}`,
    });
    out("Verificações da aplicação não executadas: o deployment não respondeu com a aplicação.\n");
    printResults();
    return;
  }

  if (platform === "desconhecida") {
    record(false, "plataforma não identificada (sem cabeçalhos da Vercel ou da Netlify)", "requisitos dependentes da plataforma não comprovados", {
      warnOnly: true,
    });
  }

  const homeHtml = await checkPage("/", { title: "Ria Canal Hair Design", canonical: `${SITE}/`, home: true });
  await checkPage("/termos", { title: "Termos & Condições | Ria Canal Hair Design", canonical: `${SITE}/termos` });
  await checkPage("/privacidade", {
    title: "Política de Privacidade | Ria Canal Hair Design",
    canonical: `${SITE}/privacidade`,
  });
  await checkRedirect("/termos/", "/termos");
  await checkRedirect("/termos/?ref=abc", "/termos?ref=abc");
  await checkRedirect("/termos.html", "/termos");
  await checkRedirect("/termos.html?ref=abc", "/termos?ref=abc", { added: true });
  await checkRedirect("/privacidade/", "/privacidade");
  await checkRedirect("/privacidade.html", "/privacidade", { added: true });
  await checkRedirect("/index.html", "/", { added: true });
  await checkUppercase("/Termos", "/termos");
  await checkNotFound("/pagina-que-nao-existe");
  await checkNotFound("/assets/nao-existe.js");
  await checkNotFoundPath();
  await checkFile("/robots.txt", /text\/plain/, `Sitemap: ${SITE}/sitemap.xml`);
  await checkFile("/sitemap.xml", /xml/, "<urlset");
  await checkFile("/site.webmanifest", /application\/manifest\+json/, '"start_url"');
  await checkAssets(homeHtml);
  await checkRange();
  if (!LOCAL) {
    await checkSecurityHeaders();
    await checkMissingAssetCache();
    await checkIndexingPolicy();
  }
  if (DOMAIN) await checkDomain();

  printResults();
};

main().catch((err) => {
  // Nunca imprimir o segredo, mesmo em erros inesperados (stack/cause).
  console.error(redact(err?.stack ?? err, secret));
  if (err?.cause) console.error(redact(`cause: ${err.cause?.stack ?? err.cause}`, secret));
  process.exitCode = 1;
});
