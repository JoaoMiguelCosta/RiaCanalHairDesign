// EXPERIMENTAL (D.2.1): regra de redirect por hostname do permalink de um
// Deploy Preview. Funções puras + geração num diretório temporário.
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { EXPERIMENT_BRANCH, EXPERIMENT_SITE, permalinkExperimentRule, renderExperimentRule } from "./permalinkRedirectExperiment.js";
import { generate, renderRedirects, verifyGenerated } from "./netlifyConfig.js";
import { NOT_FOUND_META, ROUTES_META } from "../src/app/seo/routeMeta.js";

const ID = "6b2000000000000000000abc";
const PREVIEW = {
  CONTEXT: "deploy-preview",
  HEAD: EXPERIMENT_BRANCH,
  BRANCH: EXPERIMENT_BRANCH,
  SITE_NAME: EXPERIMENT_SITE,
  DEPLOY_ID: ID,
  DEPLOY_URL: `https://${ID}--${EXPERIMENT_SITE}.netlify.app`,
  DEPLOY_PRIME_URL: `https://deploy-preview-11--${EXPERIMENT_SITE}.netlify.app`,
  REVIEW_ID: "11",
  URL: `https://${EXPERIMENT_SITE}.netlify.app`,
};
const RULE = {
  from: `https://${ID}--${EXPERIMENT_SITE}.netlify.app/*`,
  to: `https://deploy-preview-11--${EXPERIMENT_SITE}.netlify.app/:splat`,
  status: "301!",
};

describe("permalinkExperimentRule: ativação", () => {
  test("Deploy Preview da branch experimental → regra 301! do permalink para o alias", () => {
    expect(permalinkExperimentRule(PREVIEW)).toEqual(RULE);
    expect(renderExperimentRule(RULE)).toBe(`${RULE.from}  ${RULE.to}  301!`);
  });

  test("branch só em HEAD ou só em BRANCH também ativa (a variável não está documentada)", () => {
    expect(permalinkExperimentRule({ ...PREVIEW, BRANCH: "pull/11/head" })).toEqual(RULE);
    expect(permalinkExperimentRule({ ...PREVIEW, HEAD: undefined })).toEqual(RULE);
  });

  test.each([
    ["build local (sem variáveis)", {}],
    ["produção", { ...PREVIEW, CONTEXT: "production" }],
    ["branch deploy", { ...PREVIEW, CONTEXT: "branch-deploy" }],
    ["Deploy Preview de outra branch", { ...PREVIEW, HEAD: "validation/pre-production", BRANCH: "validation/pre-production" }],
  ])("%s → sem regra", (_label, env) => {
    expect(permalinkExperimentRule(env)).toBeNull();
  });
});

describe("permalinkExperimentRule: validação (ensaio ativo)", () => {
  test.each([
    ["outro projeto", { SITE_NAME: "outro-site" }, /SITE_NAME/],
    ["DEPLOY_URL ausente", { DEPLOY_URL: undefined }, /DEPLOY_URL ausente/],
    ["DEPLOY_URL http", { DEPLOY_URL: `http://${ID}--${EXPERIMENT_SITE}.netlify.app` }, /https/],
    ["DEPLOY_URL com caminho", { DEPLOY_URL: `${PREVIEW.DEPLOY_URL}/x` }, /https/],
    ["DEPLOY_URL de outro deploy", { DEPLOY_ID: "6b2000000000000000000abd" }, /DEPLOY_ID/],
    ["DEPLOY_URL do domínio oficial", { DEPLOY_URL: "https://www.riacanalhairdesign.pt" }, /DEPLOY_ID/],
    ["destino oficial", { DEPLOY_PRIME_URL: "https://www.riacanalhairdesign.pt" }, /alias deploy-preview/],
    ["destino = permalink (ciclo)", { DEPLOY_PRIME_URL: PREVIEW.DEPLOY_URL }, /alias deploy-preview/],
    ["destino de outro projeto", { DEPLOY_PRIME_URL: "https://deploy-preview-11--outro.netlify.app" }, /alias deploy-preview/],
    ["alias de outro PR", { REVIEW_ID: "12" }, /alias deploy-preview/],
    ["prefixo https duplicado", { DEPLOY_PRIME_URL: `https://https://deploy-preview-11--${EXPERIMENT_SITE}.netlify.app` }, /DEPLOY_PRIME_URL/],
  ])("%s → erro", (_label, change, error) => {
    expect(() => permalinkExperimentRule({ ...PREVIEW, ...change })).toThrow(error);
  });

  test("origem e destino: hosts distintos, um único esquema, só o splat no destino", () => {
    const rule = permalinkExperimentRule(PREVIEW);
    const from = new URL(rule.from.replace("/*", "/"));
    const to = new URL(rule.to.replace("/:splat", "/"));
    expect(from.hostname).not.toBe(to.hostname);
    expect(`${rule.from} ${rule.to}`.match(/https:\/\//g)).toHaveLength(2);
    expect(rule.to).not.toContain("riacanalhairdesign.pt");
  });
});

describe("_redirects com a regra experimental", () => {
  test("sem regra: output igual ao anterior; com regra: primeira linha de regra, restantes intactas", () => {
    const base = renderRedirects();
    expect(renderRedirects(undefined, null)).toBe(base);
    const text = renderRedirects(undefined, RULE);
    const rules = text.split("\n").filter((l) => l && !l.startsWith("#"));
    expect(rules[0]).toBe(renderExperimentRule(RULE));
    expect(rules.slice(1)).toEqual(base.split("\n").filter((l) => l && !l.startsWith("#")));
  });
});

describe("generate com o ensaio ativo (diretório temporário)", () => {
  let tmp;
  let outDir;
  let publicDir;
  const write = (dir, file) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), "x");
  };
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "permalink-experiment-"));
    outDir = path.join(tmp, "dist");
    publicDir = path.join(tmp, "public");
    write(publicDir, "robots.txt");
    for (const f of [...[...ROUTES_META, NOT_FOUND_META].map((r) => r.document), "robots.txt"]) write(outDir, f);
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test("regra escrita e validada; noindex mantido", () => {
    const result = generate({ outDir, publicDir, env: PREVIEW });
    expect(result.experimentRule).toEqual(RULE);
    expect(result.indexing.indexable).toBe(false);
    expect(fs.readFileSync(path.join(outDir, "_redirects"), "utf8")).toContain(renderExperimentRule(RULE));
    expect(fs.readFileSync(path.join(outDir, "_headers"), "utf8")).toContain("X-Robots-Tag: noindex");
  });

  test("noindex mantido mesmo com ALLOW_SEARCH_INDEXING=true num Deploy Preview", () => {
    generate({ outDir, publicDir, env: { ...PREVIEW, ALLOW_SEARCH_INDEXING: "true" } });
    expect(fs.readFileSync(path.join(outDir, "_headers"), "utf8")).toContain("X-Robots-Tag: noindex");
  });

  test("sem ensaio: nenhuma regra por hostname; regra por hostname não gerada nesta execução é rejeitada", () => {
    const result = generate({ outDir, publicDir, env: {} });
    expect(result.experimentRule).toBeNull();
    const redirects = fs.readFileSync(path.join(outDir, "_redirects"), "utf8");
    expect(redirects).not.toMatch(/^https?:\/\//m);
    const headers = fs.readFileSync(path.join(outDir, "_headers"), "utf8");
    const forged = renderRedirects(undefined, RULE);
    fs.writeFileSync(path.join(outDir, "_redirects"), forged);
    const indexing = { indexable: false, reason: "teste" };
    expect(() => verifyGenerated(outDir, { headers, redirects: forged, assets: [], indexing })).toThrow(/regra por hostname inesperada/);
  });

  test("ensaio ativo com valores incoerentes: erro e nada fica escrito", () => {
    expect(() => generate({ outDir, publicDir, env: { ...PREVIEW, DEPLOY_PRIME_URL: PREVIEW.DEPLOY_URL } })).toThrow(/alias/);
    expect(fs.existsSync(path.join(outDir, "_redirects"))).toBe(false);
    expect(fs.existsSync(path.join(outDir, "_headers"))).toBe(false);
  });
});
