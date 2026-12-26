// Contratos por plataforma e avaliação do HSTS usados por verifyDeploy.js.
// O verifyDeploy só avalia o HSTS em bases HTTPS; aqui testa-se a regra
// diretamente (sem servidor HTTPS de teste).
import { describe, expect, test } from "vitest";
import { CONTRACTS, ONE_YEAR, evaluateHsts, redirectTargetProblem } from "./deployRules.js";

describe("evaluateHsts", () => {
  test.each([
    ["política do domínio oficial", "max-age=63072000"],
    ["*.vercel.app (documentado pela Vercel)", "max-age=63072000; includeSubDomains; preload;"],
    ["exatamente 1 ano, com aspas", 'max-age="31536000"'],
  ])("presente e válido: %s", (_label, value) => {
    expect(evaluateHsts(value).problems).toEqual([]);
  });

  test.each([
    ["ausente", "", "ausente"],
    ["sem max-age", "includeSubDomains", "sem max-age"],
    ["max-age não numérico", "max-age=abc", "max-age inválido"],
    ["max-age negativo", "max-age=-1", "max-age inválido"],
    ["max-age curto", "max-age=86400", `max-age=86400 < ${ONE_YEAR}`],
    ["max-age=0 (desativa o HSTS)", "max-age=0", "< 31536000"],
    ["max-age repetido", "max-age=63072000; max-age=1", "max-age repetido"],
  ])("inválido: %s", (_label, value, problem) => {
    expect(evaluateHsts(value).problems.join()).toContain(problem);
  });

  test("cabeçalho repetido (fetch junta com ', '): avalia o primeiro e avisa", () => {
    const short = evaluateHsts("max-age=60, max-age=63072000");
    expect(short.problems.join()).toContain("max-age=60");
    expect(short.warnings.join()).toContain("repetido");
    expect(evaluateHsts("max-age=63072000, max-age=31536000; includeSubDomains; preload").problems).toEqual([]);
  });

  test("includeSubDomains/preload: aviso só na produção", () => {
    const value = "max-age=63072000; includeSubDomains; preload";
    expect(evaluateHsts(value, { production: true }).warnings.join()).toContain("includeSubDomains/preload");
    expect(evaluateHsts(value).warnings).toEqual([]);
  });
});

describe("redirectTargetProblem", () => {
  const REQ = "https://site.example/termos/?ref=1";
  const EXPECTED = "https://site.example/termos?ref=1";

  test.each([
    ["relativo", "/termos?ref=1"],
    ["absoluto para a mesma origem", "https://site.example/termos?ref=1"],
    ["porta por omissão explícita", "https://site.example:443/termos?ref=1"],
  ])("válido: %s", (_label, location) => {
    expect(redirectTargetProblem(location, REQ, EXPECTED)).toBeNull();
  });

  test.each([
    ["outro hostname com o mesmo caminho e query", "https://outro.example/termos?ref=1", "origem"],
    ["downgrade HTTPS → HTTP", "http://site.example/termos?ref=1", "protocolo http: ≠ https:"],
    ["outra porta", "https://site.example:8443/termos?ref=1", "origem"],
    ["relativo ao protocolo para outro host", "//outro.example/termos?ref=1", "origem"],
    ["fragmento", "/termos?ref=1#x", "fragmento inesperado"],
    ["fragmento vazio", "/termos?ref=1#", "fragmento inesperado"],
    ["query perdida", "/termos", "query"],
    ["caminho diferente", "/Termos?ref=1", "caminho"],
    ["sem location", "", "sem location"],
  ])("rejeitado: %s", (_label, location, problem) => {
    expect(redirectTargetProblem(location, REQ, EXPECTED)).toContain(problem);
  });
});

describe("contratos por plataforma", () => {
  test("Vercel e local mantêm os requisitos anteriores (308, maiúsculas → 404, 416 com Content-Range)", () => {
    for (const name of ["vercel", "local"]) {
      expect(CONTRACTS[name]).toMatchObject({
        confirmed: true,
        redirectStatus: [308],
        uppercase: ["404"],
        contentRangeOn416: "require",
      });
    }
  });

  test("Netlify: só as diferenças aprovadas; o que o _headers/_redirects garante é obrigatório", () => {
    expect(CONTRACTS.netlify).toMatchObject({
      confirmed: true,
      redirectStatus: [301, 308],
      uppercase: ["redirect"],
      contentRangeOn416: "optional",
      notFoundPath404: "require",
      immutableOnMissingAsset: "require",
      noindexOffProduction: "require",
      newRedirects: "require",
    });
  });

  test("plataforma desconhecida nunca é confirmada nem exige o que não pode comprovar", () => {
    expect(CONTRACTS.desconhecida.confirmed).toBe(false);
    const levels = Object.values(CONTRACTS.desconhecida).filter((v) => typeof v === "string");
    expect(levels).not.toContain("require");
  });

  test("nenhum contrato aceita redirects temporários", () => {
    for (const contract of Object.values(CONTRACTS)) {
      expect(contract.redirectStatus.every((s) => s === 301 || s === 308)).toBe(true);
    }
  });
});
