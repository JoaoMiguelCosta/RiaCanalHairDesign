// Geração da configuração estática da Netlify (_headers e _redirects).
// Funções puras + geração num diretório temporário (sem tocar no dist/).
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  ASSETS_DIR,
  GENERATED_MARK,
  IMMUTABLE,
  INDEXING_ENV,
  SECURITY_HEADERS,
  classifyFiles,
  generate,
  redirectRules,
  renderHeaders,
  renderRedirects,
  resolveIndexing,
  verifyGenerated,
} from "./netlifyConfig.js";
import { NOT_FOUND_META, ROUTES_META, SITE_URL } from "../src/app/seo/routeMeta.js";

const OFFICIAL = { [INDEXING_ENV]: "true", CONTEXT: "production", URL: SITE_URL };
const NOINDEX = { indexable: false, reason: "teste" };
const DOCUMENTS = [...ROUTES_META, NOT_FOUND_META].map((r) => r.document);
const ASSETS = ["assets/index-B-X2fXOe.js", "assets/index-BIEGbQbx.css", "assets/hero-1920-BtsSnmfs.avif"];
const PUBLIC = ["robots.txt", "sitemap.xml", "site.webmanifest", "favicon.png", "icons/icon-192.png"];

describe("resolveIndexing: noindex por omissão", () => {
  test.each([
    ["sem variáveis", {}],
    ["só CONTEXT=production", { CONTEXT: "production", URL: SITE_URL }],
    ["opção ativa num Deploy Preview", { ...OFFICIAL, CONTEXT: "deploy-preview" }],
    ["opção ativa num branch deploy", { ...OFFICIAL, CONTEXT: "branch-deploy" }],
    ["opção ativa no projeto experimental", { ...OFFICIAL, URL: "https://site-experimental-ficticio.netlify.app" }],
    ["opção ativa sem URL", { [INDEXING_ENV]: "true", CONTEXT: "production" }],
    ["apex em vez de www", { ...OFFICIAL, URL: "https://riacanalhairdesign.pt" }],
    ["HTTP em vez de HTTPS", { ...OFFICIAL, URL: "http://www.riacanalhairdesign.pt" }],
    ["opção a false", { ...OFFICIAL, [INDEXING_ENV]: "false" }],
  ])("%s → não indexável", (_label, env) => {
    expect(resolveIndexing(env).indexable).toBe(false);
  });

  test("só as três condições juntas permitem indexar (barra final tolerada)", () => {
    expect(resolveIndexing(OFFICIAL)).toEqual({ indexable: true, reason: "produção oficial" });
    expect(resolveIndexing({ ...OFFICIAL, URL: `${SITE_URL}/` }).indexable).toBe(true);
  });

  test("valor inválido é erro (sem eco do valor)", () => {
    expect(() => resolveIndexing({ [INDEXING_ENV]: "sim-valor-x" })).toThrow(/inválido/);
    try {
      resolveIndexing({ [INDEXING_ENV]: "sim-valor-x" });
    } catch (err) {
      expect(err.message).not.toContain("sim-valor-x");
    }
  });
});

describe("classifyFiles: inventário explícito do output", () => {
  const ok = [...DOCUMENTS, ...ASSETS, ...PUBLIC];

  test("output esperado: só os assets com hash recebem regra; nada inesperado", () => {
    const { assets, unexpected } = classifyFiles(ok, PUBLIC);
    expect(unexpected).toEqual([]);
    expect(assets).toEqual(ASSETS);
  });

  test.each([
    ["assets/logo.png", "asset sem hash"],
    ["assets/sub/x-AAAAAAAA.js", "subpasta"],
    ["assets/index-B-X2fXOe.js.map", "asset sem hash"],
    ["assets/foto com espaço-AbCdEfGh.webp", "nome inseguro para uma regra"],
    ["assets/ícone-AbCdEfGh.webp", "nome inseguro para uma regra"],
    ["assets/a:b-AbCdEfGh.js", "nome inseguro para uma regra"],
    [".env", "oculto"],
    ["icons/.DS_Store", "oculto"],
    ["outra.html", "documento HTML fora das rotas"],
    ["notas.txt", "não provém de public/"],
    ["_redirects", "configuração da Netlify"],
    ["netlify.toml", "configuração da Netlify"],
    ["_HEADERS", "nome reservado"],
    ["_REDIRECTS", "nome reservado"],
    ["NETLIFY.TOML", "nome reservado"],
    ["media/linha\nnova.mp3", "caracteres de controlo"],
    ["media/barra\\invertida.mp3", "caracteres de controlo"],
  ])("%j → inesperado (%s)", (file, reason) => {
    const { unexpected } = classifyFiles([...ok, file], [...PUBLIC, "media/linha\nnova.mp3", "media/barra\\invertida.mp3"]);
    expect(unexpected).toHaveLength(1);
    expect(unexpected[0].file).toBe(file);
    expect(unexpected[0].reason).toContain(reason);
  });

  test("ficheiros legítimos de public/ com @, acentos ou espaços: aceites, sem regras", () => {
    // inclui nomes parecidos com os reservados, mas fora da raiz ou diferentes
    const extra = ["icons/icon@2x.png", "media/música.mp3", "media/com espaço.pdf", "docs/_headers", "_headers.txt"];
    const { assets, unexpected } = classifyFiles([...ok, ...extra], [...PUBLIC, ...extra]);
    expect(unexpected).toEqual([]);
    expect(assets).toEqual(ASSETS); // cache dos assets versionados preservada
  });

  test("assets/ é reservado ao build: ficheiro de public/assets/ nunca recebe cache imutável", () => {
    // O nome corresponde ao padrão do hash ("-controls" tem 8 caracteres): a
    // origem decide-se pelo inventário de public/, não pelo nome.
    const { assets, unexpected } = classifyFiles([...ok, "assets/carousel-controls.js"], [...PUBLIC, "assets/carousel-controls.js"]);
    expect(assets).not.toContain("assets/carousel-controls.js");
    expect(unexpected).toEqual([{ file: "assets/carousel-controls.js", reason: expect.stringContaining("reservado aos ficheiros gerados pelo build") }]);
  });

  test("colisão com um asset gerado: public/assets/ com o mesmo nome (ou só diferente em maiúsculas)", () => {
    // Em Windows/macOS o Vite escreve os dois no mesmo ficheiro; em Linux ficam dois nomes.
    const sameFile = classifyFiles(ok, [...PUBLIC, "assets/INDEX-B-X2fXOe.js"]);
    expect(sameFile.unexpected).toEqual([{ file: "assets/index-B-X2fXOe.js", reason: expect.stringContaining("vem de public/") }]);
    expect(sameFile.assets).not.toContain("assets/index-B-X2fXOe.js");
    const twoNames = classifyFiles([...ok, "assets/INDEX-B-X2fXOe.js"], [...PUBLIC, "assets/INDEX-B-X2fXOe.js"]);
    // ambos rejeitados: o de public/ (diretório reservado) e o gerado (colisão de maiúsculas)
    expect(twoNames.unexpected.map((u) => u.reason).sort()).toEqual([expect.stringContaining("maiúsculas"), expect.stringContaining("vem de public/")]);
    expect(twoNames.assets).toEqual(ASSETS.filter((a) => a !== "assets/index-B-X2fXOe.js"));
    const upperDir = classifyFiles([...ok, "Assets/x-AbCdEfGh.js"], [...PUBLIC, "Assets/x-AbCdEfGh.js"]);
    expect(upperDir.unexpected.map((u) => u.reason)).toEqual([expect.stringContaining("reservado")]);
  });

  test("nomes que só diferem em maiúsculas (a Netlify não os distingue)", () => {
    const { unexpected } = classifyFiles([...ok, "assets/INDEX-B-X2fXOe.js"], PUBLIC);
    expect(unexpected.map((u) => u.reason)).toEqual([expect.stringContaining("maiúsculas")]);
  });

  test("documento de rota em falta", () => {
    const { unexpected } = classifyFiles(ok.filter((f) => f !== "termos.html"), PUBLIC);
    expect(unexpected).toEqual([{ file: "termos.html", reason: "documento de rota em falta" }]);
  });
});

describe("renderHeaders", () => {
  const vercel = JSON.parse(fs.readFileSync(path.resolve("vercel.json"), "utf8"));
  const rule = (text, from) => {
    const lines = text.split("\n");
    const start = lines.indexOf(from);
    if (start === -1) return null;
    const end = lines.findIndex((l, i) => i > start && !l.startsWith("  "));
    return lines.slice(start + 1, end === -1 ? undefined : end);
  };

  test("cabeçalhos de segurança iguais aos do vercel.json + HSTS do domínio oficial", () => {
    const all = vercel.headers.find((r) => r.source === "/(.*)").headers.map((h) => [h.key, h.value]);
    expect(SECURITY_HEADERS.slice(0, all.length)).toEqual(all);
    const hsts = SECURITY_HEADERS.find(([k]) => k === "Strict-Transport-Security")[1];
    expect(hsts).toBe("max-age=63072000"); // sem includeSubDomains/preload sem autorização
  });

  test("por omissão: noindex em /*; indexável só remove essa linha", () => {
    const blocked = renderHeaders({ assets: ASSETS, hasManifest: true, indexing: NOINDEX });
    expect(rule(blocked, "/*")).toContain("  X-Robots-Tag: noindex");
    const open = renderHeaders({ assets: ASSETS, hasManifest: true, indexing: resolveIndexing(OFFICIAL) });
    expect(open).not.toContain("X-Robots-Tag");
    expect(rule(open, "/*")).toEqual(SECURITY_HEADERS.map(([k, v]) => `  ${k}: ${v}`));
  });

  test("cache imutável: uma regra por asset existente, nenhuma regra genérica", () => {
    const text = renderHeaders({ assets: ASSETS, hasManifest: true, indexing: NOINDEX });
    for (const asset of ASSETS) expect(rule(text, `/${asset}`)).toEqual([`  Cache-Control: ${IMMUTABLE}`]);
    expect(text.match(/immutable/g)).toHaveLength(ASSETS.length);
    expect(text).not.toMatch(/^\/assets\/\*/m);
    expect(rule(text, "/site.webmanifest")).toEqual(["  Content-Type: application/manifest+json"]);
  });

  test("sem manifest no build, sem regra de manifest; sem assets, sem regras de cache", () => {
    const text = renderHeaders({ assets: [], hasManifest: false, indexing: NOINDEX });
    expect(text).not.toContain("webmanifest");
    expect(text).not.toContain("immutable");
  });

  test("determinístico: independente da ordem de entrada, LF, sem datas", () => {
    const a = renderHeaders({ assets: ASSETS, hasManifest: true, indexing: NOINDEX });
    const b = renderHeaders({ assets: [...ASSETS].reverse(), hasManifest: true, indexing: NOINDEX });
    expect(a).toBe(b);
    expect(a).not.toContain("\r");
    expect(a.startsWith(GENERATED_MARK)).toBe(true);
  });
});

describe("_redirects", () => {
  test("derivado das rotas centrais: .html → URL público (301!) e /404 com HTTP 404", () => {
    expect(redirectRules()).toEqual([
      { from: "/index.html", to: "/", status: "301!" },
      { from: "/termos.html", to: "/termos", status: "301!" },
      { from: "/privacidade.html", to: "/privacidade", status: "301!" },
      { from: "/404", to: "/404.html", status: "404!" },
    ]);
  });

  test("sem fallback SPA nem regras com wildcard", () => {
    const text = renderRedirects();
    expect(text).not.toMatch(/^\/\*/m);
    expect(text).not.toMatch(/\s200!?$/m);
    expect(text).not.toContain("*");
    expect(text.split("\n").filter((l) => l && !l.startsWith("#"))).toHaveLength(4);
  });

  test("rota com maiúsculas ou documento inválido falha", () => {
    expect(() => redirectRules([{ path: "/Termos", document: "Termos.html" }])).toThrow(/maiúsculas/);
    expect(() => redirectRules([{ path: "/x", document: "x.htm" }])).toThrow(/inválido/);
  });
});

describe("generate (diretório temporário)", () => {
  let tmp;
  let outDir;
  let publicDir;
  const write = (dir, file, content = "x") => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  };

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "netlify-config-"));
    outDir = path.join(tmp, "dist");
    publicDir = path.join(tmp, "public");
    for (const f of PUBLIC) write(publicDir, f);
    for (const f of [...DOCUMENTS, ...ASSETS, ...PUBLIC]) write(outDir, f);
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test("escreve _headers e _redirects; segunda execução produz os mesmos bytes", () => {
    const result = generate({ outDir, publicDir, env: {} });
    expect(result).toMatchObject({ assets: ASSETS.length, rules: 4, indexing: { indexable: false } });
    const first = ["_headers", "_redirects"].map((f) => fs.readFileSync(path.join(outDir, f), "utf8"));
    generate({ outDir, publicDir, env: {} });
    const second = ["_headers", "_redirects"].map((f) => fs.readFileSync(path.join(outDir, f), "utf8"));
    expect(second).toEqual(first);
    expect(first[0]).toContain("X-Robots-Tag: noindex");
  });

  test("CONTEXT=production sozinho não torna o build indexável", () => {
    generate({ outDir, publicDir, env: { CONTEXT: "production", URL: SITE_URL } });
    expect(fs.readFileSync(path.join(outDir, "_headers"), "utf8")).toContain("X-Robots-Tag: noindex");
  });

  test("ficheiro inesperado ou _redirects manual: erro e nada é escrito", () => {
    write(outDir, "_redirects", "/* /index.html 200\n");
    write(outDir, "assets/sem-hash.js");
    expect(() => generate({ outDir, publicDir, env: {} })).toThrow(/_redirects: configuração[\s\S]*assets\/sem-hash\.js: asset sem hash/);
    expect(fs.readFileSync(path.join(outDir, "_redirects"), "utf8")).toBe("/* /index.html 200\n");
    expect(fs.existsSync(path.join(outDir, "_headers"))).toBe(false);
  });

  test("diretório sem build: erro explícito", () => {
    fs.rmSync(path.join(outDir, "index.html"));
    expect(() => generate({ outDir, publicDir, env: {} })).toThrow(/não contém um build/);
  });

  test("build sem index.html depois de uma geração válida: erro e configuração anterior removida", () => {
    generate({ outDir, publicDir, env: {} });
    fs.rmSync(path.join(outDir, "index.html"));
    expect(() => generate({ outDir, publicDir, env: {} })).toThrow(/não contém um build/);
    expect(fs.existsSync(path.join(outDir, "_headers"))).toBe(false);
    expect(fs.existsSync(path.join(outDir, "_redirects"))).toBe(false);
  });

  test("ficheiros manuais sem a marca do gerador nunca são apagados", () => {
    write(outDir, "_redirects", "/* /index.html 200\n");
    fs.rmSync(path.join(outDir, "index.html"));
    expect(() => generate({ outDir, publicDir, env: {} })).toThrow(/não contém um build/);
    expect(fs.readFileSync(path.join(outDir, "_redirects"), "utf8")).toBe("/* /index.html 200\n");
  });

  test("diretório de output inexistente: erro, nada é criado", () => {
    const missing = path.join(tmp, "nao-existe");
    expect(() => generate({ outDir: missing, publicDir, env: {} })).toThrow(/inexistente/);
    expect(fs.existsSync(missing)).toBe(false);
  });

  test("falha da geração remove a configuração gerada antes (nunca fica uma configuração antiga)", () => {
    generate({ outDir, publicDir, env: {} });
    expect(fs.existsSync(path.join(outDir, "_headers"))).toBe(true);
    write(outDir, "assets/sem-hash.js");
    expect(() => generate({ outDir, publicDir, env: {} })).toThrow(/asset sem hash/);
    expect(fs.existsSync(path.join(outDir, "_headers"))).toBe(false);
    expect(fs.existsSync(path.join(outDir, "_redirects"))).toBe(false);
  });

  test("validação final: ficheiro diferente do gerado ou regra para ficheiro inexistente", () => {
    const indexing = NOINDEX;
    const headers = renderHeaders({ assets: ASSETS, hasManifest: true, indexing });
    const redirects = renderRedirects();
    fs.writeFileSync(path.join(outDir, "_headers"), headers);
    fs.writeFileSync(path.join(outDir, "_redirects"), redirects);
    expect(() => verifyGenerated(outDir, { headers, redirects, assets: ASSETS, indexing })).not.toThrow();
    expect(() => verifyGenerated(outDir, { headers: `${headers}x`, redirects, assets: ASSETS, indexing })).toThrow(/diferente do gerado/);

    const ghost = renderHeaders({ assets: [...ASSETS, "assets/fantasma-AbCdEfGh.js"], hasManifest: true, indexing });
    fs.writeFileSync(path.join(outDir, "_headers"), ghost);
    expect(() => verifyGenerated(outDir, { headers: ghost, redirects, assets: ASSETS, indexing })).toThrow(/cache imutável ≠ assets[\s\S]*caminho inexistente/);

    fs.writeFileSync(path.join(outDir, "_headers"), headers);
    const open = { indexable: true, reason: "teste" };
    expect(() => verifyGenerated(outDir, { headers, redirects, assets: ASSETS, indexing: open })).toThrow(/política de indexação/);
  });
});

describe("consistência da configuração do repositório", () => {
  const toml = fs.readFileSync(path.resolve("netlify.toml"), "utf8");
  const pkg = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8"));
  const setting = (key) => toml.match(new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, "m"))?.[1];

  test("netlify.toml: build:netlify, dist, Node e npm iguais a package.json", () => {
    expect(setting("command")).toBe("npm run build:netlify");
    expect(setting("publish")).toBe("dist");
    expect(setting("NODE_VERSION")).toBe(pkg.engines.node.replace(/\.x$/, ""));
    expect(`npm@${setting("NPM_VERSION")}`).toBe(pkg.packageManager);
    expect(toml).toMatch(/^\[build\.processing\.html\]\s*\n\s*pretty_urls = true/m);
  });

  test("netlify.toml sem headers/redirects/funções nem indexação ou normalização", () => {
    expect(toml).not.toMatch(/^\s*\[\[(headers|redirects)\]\]/m);
    expect(toml).not.toMatch(/^\s*\[(functions|edge_functions)/m);
    expect(toml).not.toMatch(/^\s*ALLOW_SEARCH_INDEXING\s*=/m);
    expect(toml).not.toMatch(/^\s*NORMALIZE_HOSTNAMES\s*=/m);
  });

  test("build:netlify reutiliza o build e corre o ponto de entrada do gerador; Vercel inalterada", () => {
    expect(pkg.scripts["build:netlify"]).toBe("npm run build && node scripts/generateNetlifyConfig.js");
    expect(fs.existsSync(path.resolve("scripts/generateNetlifyConfig.js"))).toBe(true);
    expect(pkg.scripts.build).toBe("vite build");
    expect(JSON.parse(fs.readFileSync(path.resolve("vercel.json"), "utf8")).buildCommand).toBe("npm run build");
  });

  test(`vite.config.js usa ${ASSETS_DIR}/ e dist/ por omissão (o gerador depende disso)`, () => {
    const config = fs.readFileSync(path.resolve("vite.config.js"), "utf8");
    expect(config).not.toMatch(/assetsDir|outDir/);
  });
});
