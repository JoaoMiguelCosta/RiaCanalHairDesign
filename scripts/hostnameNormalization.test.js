// Normalização de hostnames da Netlify (NORMALIZE_HOSTNAMES) e quarta
// salvaguarda da indexação, em scripts/netlifyConfig.js. Funções puras +
// geração num diretório temporário. Metadados FICTÍCIOS e coerentes; estes
// testes provam a geração e a validação, não o comportamento HTTP remoto.
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  INDEXING_ENV,
  NORMALIZE_ENV,
  assertIndexingSafeguard,
  generate,
  hostRuleLines,
  redirectRules,
  renderRedirects,
  resolveHostnameNormalization,
  resolveIndexing,
  verifyGenerated,
} from "./netlifyConfig.js";
import { NOT_FOUND_META, ROUTES_META, SITE_URL } from "../src/app/seo/routeMeta.js";

const SITE = "site-ficticio-rcd";
const ID = "0123456789abcdef01234567";
const TARGET = `${new URL(SITE_URL).origin}/:splat`;
/** Produção oficial com normalização ativa (sem ALLOW_SEARCH_INDEXING: noindex). */
const PROD = {
  [NORMALIZE_ENV]: "true",
  CONTEXT: "production",
  URL: SITE_URL,
  SITE_NAME: SITE,
  DEPLOY_ID: ID,
  DEPLOY_URL: `https://${ID}--${SITE}.netlify.app`,
};
const RULES = [
  { from: `https://${SITE}.netlify.app/*`, to: TARGET, status: "301!" },
  { from: `https://${ID}--${SITE}.netlify.app/*`, to: TARGET, status: "301!" },
];
const NOINDEX = { indexable: false, reason: "teste" };

describe("resolveHostnameNormalization: ativação", () => {
  test.each([
    ["variável ausente", { ...PROD, [NORMALIZE_ENV]: undefined }],
    ["variável vazia", { ...PROD, [NORMALIZE_ENV]: "" }],
    ["variável a false", { ...PROD, [NORMALIZE_ENV]: "false" }],
    ["build local (sem CONTEXT nem URL)", { [NORMALIZE_ENV]: "true" }],
    ["Deploy Preview", { ...PROD, CONTEXT: "deploy-preview" }],
    ["branch deploy", { ...PROD, CONTEXT: "branch-deploy" }],
    ["produção experimental sem o domínio oficial", { ...PROD, URL: `https://${SITE}.netlify.app` }],
    ["apex em vez de www", { ...PROD, URL: "https://riacanalhairdesign.pt" }],
  ])("%s → desativada, sem regras", (_label, env) => {
    const result = resolveHostnameNormalization(env);
    expect(result.active).toBe(false);
    expect(result.rules).toEqual([]);
  });

  test("valor inválido é erro, sem eco do valor", () => {
    const env = { ...PROD, [NORMALIZE_ENV]: "sim-valor-x" };
    expect(() => resolveHostnameNormalization(env)).toThrow(`${NORMALIZE_ENV} inválido`);
    try {
      resolveHostnameNormalization(env);
    } catch (err) {
      expect(err.message).not.toContain("sim-valor-x");
    }
  });

  test("produção oficial: exatamente as duas regras, destino derivado de SITE_URL", () => {
    expect(resolveHostnameNormalization(PROD)).toEqual({ active: true, reason: "produção oficial", rules: RULES });
    // barra final no DEPLOY_URL e no URL toleradas; valores com espaços nas pontas da variável também
    expect(resolveHostnameNormalization({ ...PROD, DEPLOY_URL: `${PROD.DEPLOY_URL}/`, URL: `${SITE_URL}/`, [NORMALIZE_ENV]: " true " }).rules).toEqual(RULES);
  });

  test("independente de ALLOW_SEARCH_INDEXING", () => {
    expect(resolveHostnameNormalization({ ...PROD, [INDEXING_ENV]: "true" }).rules).toEqual(RULES);
    expect(resolveHostnameNormalization({ ...PROD, [INDEXING_ENV]: "false" }).rules).toEqual(RULES);
  });

  test("nomes válidos diferentes do projeto atual (nada fixo no código)", () => {
    for (const site of ["a", "rcd2", "ria-canal-hair-design", "riacanalhairdesign-experimental", "x".repeat(37)]) {
      const env = { ...PROD, SITE_NAME: site, DEPLOY_URL: `https://${ID}--${site}.netlify.app` };
      expect(resolveHostnameNormalization(env).rules.map((r) => r.from)).toEqual([
        `https://${site}.netlify.app/*`,
        `https://${ID}--${site}.netlify.app/*`,
      ]);
    }
  });
});

describe("resolveHostnameNormalization: metadados (normalização ativa)", () => {
  test.each([
    ["SITE_NAME ausente", { SITE_NAME: undefined }, /SITE_NAME/],
    ["DEPLOY_ID ausente", { DEPLOY_ID: undefined }, /DEPLOY_ID/],
    ["DEPLOY_URL ausente", { DEPLOY_URL: undefined }, /DEPLOY_URL/],
    ["DEPLOY_URL de outro deploy", { DEPLOY_URL: `https://${"f".repeat(24)}--${SITE}.netlify.app` }, /DEPLOY_URL/],
    ["DEPLOY_URL de outro projeto", { DEPLOY_URL: `https://${ID}--outro-site.netlify.app` }, /DEPLOY_URL/],
    ["DEPLOY_URL noutro domínio", { DEPLOY_URL: `https://${ID}--${SITE}.example.com` }, /DEPLOY_URL/],
    ["DEPLOY_URL = domínio oficial", { DEPLOY_URL: SITE_URL }, /DEPLOY_URL/],
    ["DEPLOY_URL = alias de preview", { DEPLOY_URL: `https://deploy-preview-1--${SITE}.netlify.app` }, /DEPLOY_URL/],
    ["DEPLOY_URL http", { DEPLOY_URL: `http://${ID}--${SITE}.netlify.app` }, /DEPLOY_URL/],
    ["DEPLOY_URL com credenciais", { DEPLOY_URL: `https://u:p@${ID}--${SITE}.netlify.app` }, /DEPLOY_URL/],
    ["DEPLOY_URL com porta", { DEPLOY_URL: `https://${ID}--${SITE}.netlify.app:8443` }, /DEPLOY_URL/],
    ["DEPLOY_URL com caminho", { DEPLOY_URL: `https://${ID}--${SITE}.netlify.app/x` }, /DEPLOY_URL/],
    ["DEPLOY_URL com query", { DEPLOY_URL: `https://${ID}--${SITE}.netlify.app/?a=1` }, /DEPLOY_URL/],
    ["DEPLOY_URL com fragmento", { DEPLOY_URL: `https://${ID}--${SITE}.netlify.app/#a` }, /DEPLOY_URL/],
    ["DEPLOY_URL com maiúsculas", { DEPLOY_URL: `https://${ID}--${SITE.toUpperCase()}.netlify.app` }, /DEPLOY_URL/],
    ["DEPLOY_URL com prefixo duplicado", { DEPLOY_URL: `https://https://${ID}--${SITE}.netlify.app` }, /DEPLOY_URL/],
    ["DEPLOY_ID com maiúsculas", { DEPLOY_ID: ID.toUpperCase() }, /DEPLOY_ID/],
    ["DEPLOY_ID curto", { DEPLOY_ID: ID.slice(1) }, /DEPLOY_ID/],
    ["SITE_NAME com maiúsculas", { SITE_NAME: "Site" }, /SITE_NAME/],
    ["SITE_NAME com '--'", { SITE_NAME: "a--b" }, /SITE_NAME/],
    ["SITE_NAME com ponto", { SITE_NAME: "a.b" }, /SITE_NAME/],
    ["SITE_NAME a começar por '-'", { SITE_NAME: "-ab" }, /SITE_NAME/],
    ["SITE_NAME demasiado longo", { SITE_NAME: "x".repeat(64) }, /SITE_NAME/],
  ])("%s → erro", (_label, change, error) => {
    expect(() => resolveHostnameNormalization({ ...PROD, ...change })).toThrow(error);
  });

  // Primeiro label do permalink = DEPLOY_ID (24) + "--" (2) + SITE_NAME: no
  // máximo 63 caracteres (RFC 1035), logo SITE_NAME até 37 neste formato.
  test.each([
    ["38 caracteres", "x".repeat(38)],
    ["63 caracteres", "x".repeat(63)],
  ])("SITE_NAME com %s e DEPLOY_URL coerente → erro (label DNS do permalink > 63)", (_label, site) => {
    expect(`${ID}--${site}`.length).toBeGreaterThan(63);
    const env = { ...PROD, SITE_NAME: site, DEPLOY_URL: `https://${ID}--${site}.netlify.app` };
    expect(() => resolveHostnameNormalization(env)).toThrow(/SITE_NAME demasiado longo para o label DNS do permalink/);
  });

  test("SITE_NAME com 37 caracteres: aceite, label do permalink com exatamente 63", () => {
    const site = "x".repeat(37);
    expect(`${ID}--${site}`.length).toBe(63);
    const env = { ...PROD, SITE_NAME: site, DEPLOY_URL: `https://${ID}--${site}.netlify.app` };
    expect(resolveHostnameNormalization(env).rules.map((r) => r.from)).toEqual([
      `https://${site}.netlify.app/*`,
      `https://${ID}--${site}.netlify.app/*`,
    ]);
  });

  test.each([
    ["nova linha no SITE_NAME", { SITE_NAME: `${SITE}\nhttps://evil.example/* https://evil.example 200!` }],
    ["espaço no SITE_NAME", { SITE_NAME: `${SITE} x` }],
    ["nova linha no DEPLOY_URL", { DEPLOY_URL: `https://${ID}--${SITE}.netlify.app\n/* https://evil.example 200!` }],
    ["espaço no DEPLOY_URL", { DEPLOY_URL: `https://${ID}--${SITE}.netlify.app /x` }],
    ["nova linha no DEPLOY_ID", { DEPLOY_ID: `${ID}\n/*` }],
  ])("tentativa de injeção de regras (%s) → erro, sem eco do valor", (_label, change) => {
    let message = "";
    try {
      resolveHostnameNormalization({ ...PROD, ...change });
    } catch (err) {
      message = err.message;
    }
    expect(message).toMatch(/metadados da Netlify inválidos/);
    expect(message).not.toContain("evil");
    expect(message).not.toContain("\n");
  });

  test("origem e destino distintos; destino limitado ao domínio oficial; sem regra global", () => {
    const { rules } = resolveHostnameNormalization(PROD);
    const official = new URL(SITE_URL).hostname;
    for (const r of rules) {
      expect(new URL(r.from.slice(0, -1)).hostname).toMatch(/\.netlify\.app$/);
      expect(new URL(r.from.slice(0, -1)).hostname).not.toBe(official);
      expect(new URL(r.to.replace("/:splat", "/")).hostname).toBe(official);
      expect(r.from).not.toBe("/*");
      expect(`${r.from} ${r.to}`.match(/https:\/\//g)).toHaveLength(2);
    }
  });
});

describe("quarta salvaguarda da indexação", () => {
  const OFFICIAL_INDEX = { [INDEXING_ENV]: "true", CONTEXT: "production", URL: SITE_URL };

  test("três condições originais sem normalização → erro", () => {
    const indexing = resolveIndexing(OFFICIAL_INDEX);
    expect(indexing.indexable).toBe(true);
    expect(() => assertIndexingSafeguard(indexing, resolveHostnameNormalization(OFFICIAL_INDEX))).toThrow(/indexação pedida sem NORMALIZE_HOSTNAMES=true/);
  });

  test("três condições + normalização válida → permitido; noindex não exige normalização", () => {
    const env = { ...PROD, ...OFFICIAL_INDEX };
    expect(() => assertIndexingSafeguard(resolveIndexing(env), resolveHostnameNormalization(env))).not.toThrow();
    expect(() => assertIndexingSafeguard(NOINDEX, { active: false, reason: "x", rules: [] })).not.toThrow();
  });

  test("normalização incompleta (uma só regra) não satisfaz a salvaguarda", () => {
    expect(() => assertIndexingSafeguard({ indexable: true }, { active: true, rules: RULES.slice(0, 1) })).toThrow(/indexação pedida/);
  });

  test("contextos não oficiais continuam noindex mesmo com as duas variáveis a true", () => {
    for (const change of [{ CONTEXT: "deploy-preview" }, { CONTEXT: "branch-deploy" }, { URL: `https://${SITE}.netlify.app` }, { CONTEXT: undefined, URL: undefined }]) {
      const env = { ...PROD, [INDEXING_ENV]: "true", ...change };
      expect(resolveIndexing(env).indexable).toBe(false);
      expect(resolveHostnameNormalization(env).active).toBe(false);
    }
  });
});

describe("_redirects com normalização", () => {
  test("sem normalização: conteúdo igual ao anterior (byte a byte)", () => {
    expect(renderRedirects(redirectRules(), [])).toBe(renderRedirects());
  });

  test("regras por hostname primeiro; regras por caminho intactas a seguir", () => {
    const base = renderRedirects().split("\n").filter((l) => l && !l.startsWith("#"));
    const lines = renderRedirects(redirectRules(), RULES).split("\n").filter((l) => l && !l.startsWith("#"));
    expect(lines.slice(0, 2)).toEqual(hostRuleLines(RULES));
    expect(lines.slice(2)).toEqual(base);
    const width = RULES[1].from.length; // o permalink é a origem mais longa
    expect(hostRuleLines(RULES)).toEqual([
      `${RULES[0].from.padEnd(width)}  ${TARGET}  301!`,
      `${RULES[1].from}  ${TARGET}  301!`,
    ]);
  });
});

describe("generate com normalização (diretório temporário)", () => {
  let tmp;
  let outDir;
  let publicDir;
  const write = (dir, file, content = "x") => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  };
  const read = (name) => fs.readFileSync(path.join(outDir, name), "utf8");
  const generated = () => ["_headers", "_redirects"].filter((f) => fs.existsSync(path.join(outDir, f)));

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hostname-normalization-"));
    outDir = path.join(tmp, "dist");
    publicDir = path.join(tmp, "public");
    write(publicDir, "robots.txt");
    for (const f of [...[...ROUTES_META, NOT_FOUND_META].map((r) => r.document), "robots.txt"]) write(outDir, f);
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test("produção oficial com normalização e noindex: 6 regras, as 2 por hostname primeiro", () => {
    const result = generate({ outDir, publicDir, env: PROD });
    expect(result).toMatchObject({ rules: 6, hostRules: 2, indexing: { indexable: false }, normalization: { active: true } });
    expect(read("_headers")).toContain("X-Robots-Tag: noindex");
    expect(read("_redirects")).toBe(renderRedirects(redirectRules(), RULES));
    const first = read("_redirects");
    generate({ outDir, publicDir, env: PROD });
    expect(read("_redirects")).toBe(first); // determinístico
  });

  test("produção oficial indexável com normalização válida: sem noindex, com as 2 regras", () => {
    const result = generate({ outDir, publicDir, env: { ...PROD, [INDEXING_ENV]: "true" } });
    expect(result).toMatchObject({ rules: 6, hostRules: 2, indexing: { indexable: true } });
    expect(read("_headers")).not.toContain("X-Robots-Tag: noindex");
    expect(read("_redirects")).toContain(hostRuleLines(RULES)[1]);
  });

  test("produção oficial indexável sem normalização: erro e nenhuma configuração (nem a anterior)", () => {
    generate({ outDir, publicDir, env: {} });
    expect(generated()).toEqual(["_headers", "_redirects"]);
    expect(() => generate({ outDir, publicDir, env: { ...PROD, [NORMALIZE_ENV]: "false", [INDEXING_ENV]: "true" } })).toThrow(/indexação pedida/);
    expect(generated()).toEqual([]);
  });

  test("normalização ativa com metadados incoerentes: erro e configuração anterior removida", () => {
    generate({ outDir, publicDir, env: PROD });
    expect(() => generate({ outDir, publicDir, env: { ...PROD, DEPLOY_ID: "f".repeat(24) } })).toThrow(/DEPLOY_URL/);
    expect(generated()).toEqual([]);
  });

  test("label DNS do permalink demasiado longo: erro e configuração anterior removida", () => {
    generate({ outDir, publicDir, env: PROD });
    expect(generated()).toEqual(["_headers", "_redirects"]);
    const site = "x".repeat(38);
    const env = { ...PROD, SITE_NAME: site, DEPLOY_URL: `https://${ID}--${site}.netlify.app` };
    expect(() => generate({ outDir, publicDir, env })).toThrow(/label DNS do permalink/);
    expect(generated()).toEqual([]);
  });

  test("sem normalização: 4 regras, nenhuma por hostname", () => {
    const result = generate({ outDir, publicDir, env: { ...PROD, [NORMALIZE_ENV]: undefined } });
    expect(result).toMatchObject({ rules: 4, hostRules: 0, normalization: { active: false } });
    expect(read("_redirects")).toBe(renderRedirects());
    expect(read("_redirects")).not.toMatch(/^https?:/m);
  });

  test.each([
    ["regra por hostname inesperada", [], (r) => r],
    ["regra duplicada", RULES, (r) => r.replace(hostRuleLines(RULES)[1], `${hostRuleLines(RULES)[1]}\n${hostRuleLines(RULES)[1]}`)],
    ["regra alterada (destino)", RULES, (r) => r.replace(`${TARGET}  301!`, "https://evil.example/:splat  301!")],
    ["regra alterada (estado)", RULES, (r) => r.replace(`${TARGET}  301!`, `${TARGET}  302!`)],
    ["regra http acrescentada", RULES, (r) => r.replace("/index.html", `http://${SITE}.netlify.app/*  ${TARGET}  301!\n/index.html`)],
    ["regra por hostname depois das regras por caminho", RULES, (r) => `${r.replace(`${hostRuleLines(RULES)[0]}\n`, "")}${hostRuleLines(RULES)[0]}\n`],
  ])("validação final rejeita: %s", (_label, expected, tamper) => {
    generate({ outDir, publicDir, env: PROD });
    const headers = read("_headers");
    const redirects = tamper(read("_redirects"));
    fs.writeFileSync(path.join(outDir, "_redirects"), redirects);
    expect(() => verifyGenerated(outDir, { headers, redirects, assets: [], indexing: NOINDEX, hostRules: expected })).toThrow(/hostname/);
  });

  test("validação final: build indexável sem as duas regras é rejeitado", () => {
    generate({ outDir, publicDir, env: { ...PROD, [INDEXING_ENV]: "true" } });
    const headers = read("_headers");
    const redirects = renderRedirects();
    fs.writeFileSync(path.join(outDir, "_redirects"), redirects);
    expect(() => verifyGenerated(outDir, { headers, redirects, assets: [], indexing: { indexable: true }, hostRules: [] })).toThrow(/sem as duas regras/);
  });
});
