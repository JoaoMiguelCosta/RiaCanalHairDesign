// scripts/netlifyConfig.js
// Geração da configuração estática da Netlify (_headers e _redirects) dentro
// do diretório publicado, a partir do output REAL do build e das rotas
// centrais (src/app/seo/routeMeta.js). Só a lógica: importar este módulo não
// tem efeitos secundários. O ponto de entrada é scripts/generateNetlifyConfig.js
// (`npm run build:netlify`, ver netlify.toml); o `npm run build` usado pela
// Vercel não é afetado. Sem dependências (Node 24), determinístico (mesmo
// input → mesmos bytes, LF, ordenação por código e não por locale).
//
// _redirects
//   /<rota>.html → /<rota> 301! (e /index.html → /): com Pretty URLs ativos a
//   Netlify serviria os ficheiros .html com 200 (URL duplicado, soft-404 na
//   aplicação); "!" é obrigatório porque os ficheiros existem.
//   /404 → 404.html com HTTP 404 (sem "!" o ficheiro seria servido com 200).
//
// _headers
//   - cabeçalhos de segurança em todas as respostas (os mesmos do vercel.json,
//     confirmado por teste) + HSTS igual ao servido hoje no domínio oficial;
//   - Content-Type do manifest (a Netlify servia application/octet-stream);
//   - cache imutável APENAS para cada ficheiro gerado pelo build em assets/
//     (uma regra por ficheiro: um 404 em /assets/* não fica imutável);
//   - X-Robots-Tag: noindex por omissão (ver resolveIndexing).
//
// Ficheiros inesperados fazem falhar a geração (nunca são ignorados nem
// recebem regras por omissão): ver classifyFiles.
import fs from "fs";
import path from "path";
import { NOT_FOUND_META, ROUTES_META, SITE_URL } from "../src/app/seo/routeMeta.js";
import { permalinkExperimentRule, renderExperimentRule } from "./permalinkRedirectExperiment.js";

export const GENERATED_MARK = "# Gerado por scripts/netlifyConfig.js (build da Netlify). Não editar.";
export const GENERATED_FILES = ["_headers", "_redirects"];
export const INDEXING_ENV = "ALLOW_SEARCH_INDEXING";
export const MANIFEST = "site.webmanifest";
export const IMMUTABLE = "public, max-age=31536000, immutable";
/** build.assetsDir do Vite (valor por omissão; confirmado por teste). Reservado ao build. */
export const ASSETS_DIR = "assets";

/** Em todas as respostas. As 4 primeiras são as do vercel.json (teste). */
export const SECURITY_HEADERS = [
  ["X-Content-Type-Options", "nosniff"],
  ["Referrer-Policy", "strict-origin-when-cross-origin"],
  ["X-Frame-Options", "SAMEORIGIN"],
  ["Content-Security-Policy", "frame-ancestors 'self'"],
  // Política atual do domínio oficial (servida pela Vercel). Sem
  // includeSubDomains nem preload: exigem decisão explícita do proprietário.
  ["Strict-Transport-Security", "max-age=63072000"],
];

/** Nome gerado pelo Vite com hash do conteúdo (condição necessária, não suficiente). */
export const HASHED_ASSET = /^[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/;
/**
 * Caracteres aceites num caminho escrito numa regra (_headers/_redirects):
 * sem espaços, "*", ":", "#", "!" ou outros com significado na sintaxe.
 */
const RULE_PATH = /^\/[A-Za-z0-9._~/-]+$/;
/** Nunca aceites em nenhum caminho: caracteres de controlo e "\". */
const isUnsafePath = (file) => [...file].some((c) => c < " " || c === "\u007f" || c === "\\");
const NETLIFY_FILES = new Set([...GENERATED_FILES, "netlify.toml"]);

/**
 * Indexação: só a produção oficial pode ser indexável, e só com as TRÊS
 * condições — opção explícita (ALLOW_SEARCH_INDEXING=true), deploy de
 * produção (CONTEXT=production) e URL principal do site igual ao domínio
 * oficial (SITE_URL). CONTEXT=production sozinho nunca basta (o projeto
 * experimental e qualquer outro site também têm deploys de produção).
 * Um valor diferente de "true"/"false"/vazio é um erro (sem eco do valor).
 * Limite: a decisão é tomada no build e vale para todos os endereços que
 * servem esse deploy (ver docs/NETLIFY.md §4).
 */
export function resolveIndexing(env) {
  const value = (env[INDEXING_ENV] ?? "").trim();
  if (value !== "" && value !== "true" && value !== "false") {
    throw new Error(`${INDEXING_ENV} inválido: valores aceites "true" ou "false"`);
  }
  if (value !== "true") return { indexable: false, reason: `${INDEXING_ENV} não está a "true"` };
  if (env.CONTEXT !== "production") return { indexable: false, reason: "CONTEXT não é production" };
  let origin = null;
  try {
    origin = new URL(env.URL).origin;
  } catch {
    // URL ausente ou inválido: nunca indexável
  }
  if (origin !== new URL(SITE_URL).origin) {
    return { indexable: false, reason: `URL do site não é ${SITE_URL}` };
  }
  return { indexable: true, reason: "produção oficial" };
}

/**
 * Classifica os ficheiros do output (caminhos relativos POSIX). Devolve os
 * assets versionados (os únicos com cache imutável) e os inesperados.
 *
 * - assets/ é reservado ao build: um ficheiro aí só é asset versionado se
 *   NÃO vier de public/ (origem pelo inventário de public/, comparado sem
 *   distinguir maiúsculas, e não pelo nome), estiver diretamente em assets/,
 *   tiver hash no nome e caracteres seguros para uma regra do _headers;
 * - os documentos das rotas e os ficheiros de public/ (qualquer nome sem
 *   caracteres de controlo, "\" ou segmentos ocultos) não geram regras;
 * - inesperados: nomes que só diferem em maiúsculas (a Netlify não os
 *   distingue), ocultos, configuração da Netlify manual, HTML fora das rotas,
 *   ficheiros que não vêm de public/ nem do build, documentos em falta.
 */
export function classifyFiles(files, publicFiles) {
  const documents = new Set([...ROUTES_META, NOT_FOUND_META].map((r) => r.document));
  const fromPublic = new Set(publicFiles);
  const fromPublicLower = new Set(publicFiles.map((f) => f.toLowerCase()));
  const assets = [];
  const unexpected = [];
  const byLowercase = new Map();

  for (const file of files) {
    const reject = (reason) => unexpected.push({ file, reason });
    const lower = file.toLowerCase();
    if (byLowercase.has(lower)) {
      reject(`só difere em maiúsculas de ${byLowercase.get(lower)}`);
      continue;
    }
    byLowercase.set(lower, file);
    const segments = file.split("/");
    if (segments.some((s) => s.startsWith("."))) reject("ficheiro ou pasta oculto");
    else if (isUnsafePath(file)) reject("caracteres de controlo ou \"\\\" no caminho");
    else if (segments.length === 1 && NETLIFY_FILES.has(lower)) reject("configuração da Netlify não gerada por este script (nome reservado)");
    else if (segments[0].toLowerCase() === ASSETS_DIR) {
      if (fromPublicLower.has(lower) || segments[0] !== ASSETS_DIR) {
        reject(`vem de public/: ${ASSETS_DIR}/ é reservado aos ficheiros gerados pelo build`);
      } else if (segments.length !== 2) reject(`subpasta em ${ASSETS_DIR}/`);
      else if (!RULE_PATH.test(`/${file}`)) reject("nome inseguro para uma regra do _headers (renomear a origem)");
      else if (!HASHED_ASSET.test(segments[1])) reject("asset sem hash no nome");
      else assets.push(file);
    } else if (documents.has(file)) continue;
    else if (file.endsWith(".html")) reject("documento HTML fora das rotas (routeMeta.js)");
    else if (!fromPublic.has(file)) reject("não provém de public/ nem do build");
  }

  for (const document of documents) {
    if (!files.includes(document)) unexpected.push({ file: document, reason: "documento de rota em falta" });
  }
  return { assets, unexpected };
}

/** Conteúdo do _headers (LF, ordem estável). */
export function renderHeaders({ assets, hasManifest, indexing }) {
  const lines = [
    GENERATED_MARK,
    "# Netlify _headers: segurança em todas as respostas, MIME do manifest e cache",
    "# imutável só para os assets versionados presentes neste build.",
    indexing.indexable
      ? "# Indexação: permitida (produção oficial; ver docs/NETLIFY.md)."
      : "# Indexação: bloqueada (X-Robots-Tag: noindex em todas as respostas).",
    "",
    "/*",
    ...SECURITY_HEADERS.map(([name, value]) => `  ${name}: ${value}`),
  ];
  if (!indexing.indexable) lines.push("  X-Robots-Tag: noindex");
  if (hasManifest) lines.push("", `/${MANIFEST}`, "  Content-Type: application/manifest+json");
  lines.push("", `# ${assets.length} assets versionados (nome com hash do conteúdo)`);
  for (const asset of [...assets].sort(byCodeUnit)) {
    lines.push(`/${asset}`, `  Cache-Control: ${IMMUTABLE}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Regras do _redirects derivadas das rotas centrais. */
export function redirectRules(routes = ROUTES_META, notFound = NOT_FOUND_META) {
  const rules = routes.map((route) => {
    if (!route.document.endsWith(".html") || !RULE_PATH.test(`/${route.document}`)) {
      throw new Error(`[netlify-config] documento de rota inválido: ${route.document}`);
    }
    if (route.path !== "/" && route.path !== route.path.toLowerCase()) {
      throw new Error(`[netlify-config] rota com maiúsculas: ${route.path}`);
    }
    return { from: `/${route.document}`, to: route.path, status: "301!" };
  });
  rules.push({ from: `/${notFound.document.slice(0, -".html".length)}`, to: `/${notFound.document}`, status: "404!" });
  return rules;
}

/**
 * Conteúdo do _redirects (LF, colunas alinhadas). `experimentRule` (D.2.1,
 * experimental) só existe num Deploy Preview da branch de ensaio: fica em
 * primeiro lugar, antes das regras por caminho; sem ela o output é o anterior.
 */
export function renderRedirects(rules = redirectRules(), experimentRule = null) {
  const width = Math.max(...rules.map((r) => r.from.length));
  const toWidth = Math.max(...rules.map((r) => r.to.length));
  const line = (r) => `${r.from.padEnd(width)}  ${r.to.padEnd(toWidth)}  ${r.status}`;
  const experiment = experimentRule
    ? ["# EXPERIMENTAL (D.2.1): permalink deste Deploy Preview → alias do mesmo preview.", renderExperimentRule(experimentRule), ""]
    : [];
  return [
    GENERATED_MARK,
    ...experiment,
    "# Netlify _redirects. Com Pretty URLs, /<rota>.html seria servido com 200:",
    "# 301 forçado (\"!\": o ficheiro existe) para o URL público; query preservada.",
    ...rules.filter((r) => r.status === "301!").map(line),
    "",
    "# /404 devolve o 404.html com HTTP 404 (sem \"!\" seria servido com 200).",
    ...rules.filter((r) => r.status !== "301!").map(line),
    "",
  ].join("\n");
}

function byCodeUnit(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Lista recursiva (caminhos relativos POSIX, ordem por código). Ligações
 * simbólicas, junctions e tipos especiais são devolvidos em `special`.
 */
export function listFiles(root) {
  const files = [];
  const special = [];
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
      else if (entry.isFile()) files.push(rel);
      else special.push(rel);
    }
  };
  walk(root, "");
  return { files: files.sort(byCodeUnit), special: special.sort(byCodeUnit) };
}

/** Remove _headers/_redirects gerados numa execução anterior (só os que têm a marca). */
export function removeGenerated(outDir) {
  for (const name of GENERATED_FILES) {
    const file = path.join(outDir, name);
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8").startsWith(GENERATED_MARK)) fs.rmSync(file);
  }
}

/**
 * Validação final dos ficheiros escritos: iguais aos produzidos nesta
 * execução e estruturalmente coerentes com o output (regras de cache só para
 * ficheiros existentes, cabeçalhos de segurança e noindex conforme a
 * política, origens e destinos dos redirects existentes).
 */
export function verifyGenerated(outDir, { headers, redirects, assets, indexing, experimentRule = null }) {
  const problems = [];
  const read = (name) => (fs.existsSync(path.join(outDir, name)) ? fs.readFileSync(path.join(outDir, name), "utf8") : null);
  const exists = (rulePath) => fs.existsSync(path.join(outDir, ...rulePath.slice(1).split("/")));
  const [writtenHeaders, writtenRedirects] = GENERATED_FILES.map(read);
  if (writtenHeaders !== headers) problems.push("_headers ausente ou diferente do gerado nesta execução");
  if (writtenRedirects !== redirects) problems.push("_redirects ausente ou diferente do gerado nesta execução");

  const rules = new Map();
  let current = null;
  for (const line of (writtenHeaders ?? "").split("\n")) {
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("  ")) rules.get(current)?.push(line.trim());
    else rules.set((current = line), []);
  }
  const global = rules.get("/*") ?? [];
  for (const [name, value] of SECURITY_HEADERS) {
    if (!global.includes(`${name}: ${value}`)) problems.push(`/* sem ${name}`);
  }
  if (global.includes("X-Robots-Tag: noindex") === indexing.indexable) problems.push("X-Robots-Tag não corresponde à política de indexação");
  const cached = [...rules].filter(([, values]) => values.some((v) => v.includes("immutable"))).map(([p]) => p);
  const expected = assets.map((a) => `/${a}`);
  if (cached.length !== expected.length || cached.some((p) => !expected.includes(p))) problems.push("regras de cache imutável ≠ assets versionados");
  for (const p of rules.keys()) {
    if (p !== "/*" && (!RULE_PATH.test(p) || !exists(p))) problems.push(`regra para caminho inexistente ou inseguro: ${p}`);
  }
  for (const line of (writtenRedirects ?? "").split("\n")) {
    if (!line || line.startsWith("#")) continue;
    // Regra por hostname (experimental): aceite só por igualdade exata com a gerada.
    if (/^https?:\/\//i.test(line)) {
      if (!experimentRule || line !== renderExperimentRule(experimentRule)) problems.push(`regra por hostname inesperada: ${line.trim()}`);
      continue;
    }
    const [from, to, status, extra] = line.trim().split(/\s+/);
    const file = status === "404!" ? to : from;
    if (extra !== undefined || !RULE_PATH.test(from) || !exists(file)) problems.push(`regra de redirect inválida: ${line.trim()}`);
  }
  if (problems.length) throw new Error(`[netlify-config] configuração gerada inválida:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
}

/**
 * Gera os dois ficheiros em `outDir`. Remove primeiro a configuração gerada
 * antes (nunca fica uma configuração antiga a passar por nova) e, em caso de
 * erro, remove o que esta execução tenha escrito. Lança Error se algo for
 * inesperado ou se a validação final falhar.
 */
export function generate({ outDir, publicDir, env }) {
  // Diretório inexistente: nada a limpar e nada é criado.
  if (!fs.existsSync(outDir) || !fs.statSync(outDir).isDirectory()) {
    throw new Error(`[netlify-config] diretório de output inexistente: ${outDir}`);
  }
  // Limpeza ANTES de qualquer outra validação: uma falha nunca deixa a
  // configuração de uma execução anterior a passar por atual. Só remove, em
  // outDir, os ficheiros com a marca do gerador (os manuais ficam).
  removeGenerated(outDir);
  try {
    if (!fs.existsSync(path.join(outDir, ROUTES_META[0].document))) {
      throw new Error(`[netlify-config] ${outDir} não contém um build (falta ${ROUTES_META[0].document})`);
    }
    const indexing = resolveIndexing(env);
    const { files, special } = listFiles(outDir);
    const publicFiles = fs.existsSync(publicDir) ? listFiles(publicDir).files : [];
    const { assets, unexpected } = classifyFiles(files, publicFiles);
    unexpected.push(...special.map((file) => ({ file, reason: "ligação simbólica ou tipo especial" })));
    if (unexpected.length) {
      const list = unexpected.map((u) => `  - ${u.file}: ${u.reason}`).join("\n");
      throw new Error(`[netlify-config] ficheiros inesperados no output (corrigir antes de publicar):\n${list}`);
    }
    const headers = renderHeaders({ assets, hasManifest: files.includes(MANIFEST), indexing });
    const rules = redirectRules();
    const experimentRule = permalinkExperimentRule(env);
    const redirects = renderRedirects(rules, experimentRule);
    fs.writeFileSync(path.join(outDir, "_headers"), headers);
    fs.writeFileSync(path.join(outDir, "_redirects"), redirects);
    verifyGenerated(outDir, { headers, redirects, assets, indexing, experimentRule });
    return { assets: assets.length, rules: rules.length, indexing, experimentRule };
  } catch (err) {
    removeGenerated(outDir);
    throw err;
  }
}
