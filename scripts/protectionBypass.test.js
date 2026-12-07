// Bypass da Deployment Protection para scripts/verifyDeploy.js: autorização
// por origem explícita, não fuga do segredo e distinção entre bloqueio da
// Vercel e respostas da aplicação. Sem rede: fetch simulado e segredo fictício.
import { describe, expect, test } from "vitest";
import {
  BYPASS_HEADER,
  BypassConfigError,
  classifyResponse,
  configSensitiveValues,
  createGet,
  describeLocation,
  parseAllowedOrigins,
  readBypassSecret,
  redact,
} from "./protectionBypass.js";

const SECRET = "test-bypass-00000000000000000000";
const PREVIEW = "https://ria-canal-hair-design-abc123xyz-escopo-ficticio.vercel.app";
const OTHER_PREVIEW = "https://ria-canal-hair-design-zzz999zzz-escopo-ficticio.vercel.app";

/** fetch simulado: regista URL e init de cada pedido. */
const fakeFetch = () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response("", { status: 200 });
  };
  return { calls, fetchImpl };
};
const sentSecret = (call) => call.init.headers[BYPASS_HEADER];

const response = (status, headers = {}) => new Response(null, { status, headers });

describe("readBypassSecret", () => {
  test("ausente, vazio ou só espaços → null (comportamento atual)", () => {
    expect(readBypassSecret({})).toBeNull();
    expect(readBypassSecret({ VERCEL_AUTOMATION_BYPASS_SECRET: "" })).toBeNull();
    expect(readBypassSecret({ VERCEL_AUTOMATION_BYPASS_SECRET: "   " })).toBeNull();
  });

  test("apara espaços nas pontas", () => {
    expect(readBypassSecret({ VERCEL_AUTOMATION_BYPASS_SECRET: `  ${SECRET}\n` })).toBe(SECRET);
  });

  test.each([`${SECRET}\r\nx-injetado: 1`, "dois valores", "acentuação"])(
    "rejeita %j sem ecoar o valor",
    (value) => {
      const read = () => readBypassSecret({ VERCEL_AUTOMATION_BYPASS_SECRET: value });
      expect(read).toThrow(BypassConfigError);
      try {
        read();
      } catch (err) {
        expect(err.message).not.toContain(value.trim());
        expect(err.message).not.toContain(SECRET);
      }
    }
  );
});

describe("parseAllowedOrigins", () => {
  test("opcional: ausente ou vazia → lista vazia", () => {
    expect(parseAllowedOrigins(undefined).size).toBe(0);
    expect(parseAllowedOrigins(" , ").size).toBe(0);
  });

  test("aceita uma ou várias origens e normaliza (minúsculas, sem barra final)", () => {
    const origins = parseAllowedOrigins(` ${PREVIEW.toUpperCase().replace("HTTPS", "https")}/ ,, ${OTHER_PREVIEW} `);
    expect([...origins]).toEqual([PREVIEW, OTHER_PREVIEW]);
  });

  test.each([
    ["http:", "http://ria-canal-hair-design-abc123xyz-escopo.vercel.app"],
    ["credenciais", "https://user:pass@ria-canal-hair-design-abc123xyz-escopo.vercel.app"],
    ["porta", "https://ria-canal-hair-design-abc123xyz-escopo.vercel.app:8443"],
    ["caminho", `${PREVIEW}/termos`],
    ["query", `${PREVIEW}/?a=1`],
    ["query vazia", `${PREVIEW}?`],
    ["fragmento", `${PREVIEW}/#x`],
    ["URL inválido", "ria-canal-hair-design-abc123xyz.vercel.app"],
    ["o próprio vercel.app", "https://vercel.app"],
    ["IP", "https://127.0.0.1"],
    ["IPv6", "https://[::1]"],
    ["localhost", "https://localhost"],
    ["*.localhost", "https://preview.localhost"],
    ["ponto final", "https://ria-canal-hair-design-abc123xyz-escopo.vercel.app."],
    ["fora de *.vercel.app", "https://preview.example.com"],
    ["imitação com sufixo", "https://ria-canal-hair-design-abc123xyz.vercel.app.evil.com"],
    ["imitação com hífen", "https://ria-canal-hair-design-abc123xyz.vercel-app.com"],
    ["produção www", "https://www.riacanalhairdesign.pt"],
    ["produção apex", "https://riacanalhairdesign.pt"],
    ["alias de produção do projeto", "https://ria-canal-hair-design.vercel.app"],
    ["alias da branch main", "https://ria-canal-hair-design-git-main-escopo.vercel.app"],
    ["domínio Netlify (o segredo da Vercel nunca vai para a Netlify)", "https://site-experimental-ficticio.netlify.app"],
    ["Deploy Preview Netlify", "https://deploy-preview-1--site-experimental-ficticio.netlify.app"],
  ])("rejeita %s", (_label, entry) => {
    expect(() => parseAllowedOrigins(`${PREVIEW},${entry}`)).toThrow(BypassConfigError);
  });
});

describe("parseAllowedOrigins — mensagens de erro sem valores", () => {
  /** Mensagem do erro lançado (falha o teste se não lançar). */
  const errorOf = (value) => {
    try {
      parseAllowedOrigins(value);
    } catch (err) {
      expect(err).toBeInstanceOf(BypassConfigError);
      return err.message;
    }
    throw new Error("devia ter lançado BypassConfigError");
  };
  /** Nenhum fragmento sensível (nem parcial) aparece na mensagem. */
  const expectNoneOf = (message, fragments) => {
    for (const fragment of fragments) expect(message).not.toContain(fragment);
  };

  test("segredo colado na lista: posição e motivo, sem o valor", () => {
    const message = errorOf(SECRET);
    expect(message).toBe("VERCEL_BYPASS_ALLOWED_ORIGINS: entrada n.º 1 rejeitada — não é um URL válido");
    expectNoneOf(message, [SECRET, SECRET.slice(0, 12), SECRET.slice(-8)]);
  });

  test("posição conta as entradas da lista, incluindo vazias", () => {
    expect(errorOf(`${PREVIEW},,${SECRET}`)).toContain("entrada n.º 3 rejeitada");
  });

  test.each([
    ["credenciais", `https://utilizador-ficticio:${SECRET}@ria-canal-hair-design-abc123xyz-escopo.vercel.app`, ["utilizador-ficticio", SECRET]],
    ["segredo no caminho", `${PREVIEW}/${SECRET}`, [SECRET, PREVIEW]],
    ["segredo na query", `${PREVIEW}/?token=${SECRET}`, [SECRET, "token"]],
    ["segredo no fragmento", `${PREVIEW}/#${SECRET}`, [SECRET]],
    ["segredo como host", `https://${SECRET}.example.com`, [SECRET]],
    ["segredo como host http", `http://${SECRET}.vercel.app`, [SECRET]],
  ])("%s: não reproduz nada da entrada", (_label, entry, fragments) => {
    const message = errorOf(entry);
    expect(message).toMatch(/^VERCEL_BYPASS_ALLOWED_ORIGINS: entrada n\.º 1 rejeitada — /);
    expectNoneOf(message, [...fragments, entry]);
  });
});

describe("configSensitiveValues — valores a ocultar na inicialização", () => {
  test("variáveis trocadas: inclui o segredo que está na lista e o URL que está no segredo", () => {
    const values = configSensitiveValues({
      VERCEL_AUTOMATION_BYPASS_SECRET: PREVIEW,
      VERCEL_BYPASS_ALLOWED_ORIGINS: ` ${SECRET} `,
    });
    expect(values).toEqual(expect.arrayContaining([PREVIEW, SECRET]));
  });

  test("cada entrada da lista e a lista completa; ignora valores curtos e ausentes", () => {
    const values = configSensitiveValues({ VERCEL_BYPASS_ALLOWED_ORIGINS: `${PREVIEW}, abc,${SECRET}` });
    expect(values).toEqual(expect.arrayContaining([PREVIEW, SECRET, `${PREVIEW}, abc,${SECRET}`]));
    expect(values).not.toContain("abc");
    expect(configSensitiveValues({})).toEqual([]);
  });
});

describe("createGet — envio do segredo", () => {
  const allowed = parseAllowedOrigins(PREVIEW);

  test("sem segredo: nunca envia o cabeçalho; mantém User-Agent e redirect manual", async () => {
    const { calls, fetchImpl } = fakeFetch();
    const { get, bypass } = createGet({ base: PREVIEW, allowedOrigins: allowed, fetchImpl });
    await get("/");
    expect(bypass.state).toBe("inativo");
    expect(sentSecret(calls[0])).toBeUndefined();
    expect(calls[0].init.headers["User-Agent"]).toBe("deploy-check/1.0");
    expect(calls[0].init.redirect).toBe("manual");
    expect(calls[0].url).toBe(`${PREVIEW}/`);
  });

  test("segredo + base na lista: envia para a própria origem (relativo e absoluto)", async () => {
    const { calls, fetchImpl } = fakeFetch();
    const { get, bypass } = createGet({ base: PREVIEW, secret: SECRET, allowedOrigins: allowed, fetchImpl });
    await get("/termos");
    await get(`${PREVIEW}/assets/x.js`);
    expect(bypass.state).toBe("ativo");
    expect(calls.map(sentSecret)).toEqual([SECRET, SECRET]);
  });

  test("redirect: \"manual\" é forçado mesmo que o chamador peça \"follow\"", async () => {
    const { calls, fetchImpl } = fakeFetch();
    const { get } = createGet({ base: PREVIEW, secret: SECRET, allowedOrigins: allowed, fetchImpl });
    await get("/", { redirect: "follow" });
    expect(calls[0].init.redirect).toBe("manual");
  });

  test("o chamador não consegue injetar o cabeçalho de bypass", async () => {
    const { calls, fetchImpl } = fakeFetch();
    const { get } = createGet({ base: PREVIEW, allowedOrigins: allowed, fetchImpl });
    await get("/", { headers: { "X-Vercel-Protection-Bypass": "outro" } });
    expect(Object.keys(calls[0].init.headers).map((k) => k.toLowerCase())).not.toContain(BYPASS_HEADER);
  });

  test("segredo sem lista: não envia (estado 'não enviado')", async () => {
    const { calls, fetchImpl } = fakeFetch();
    const { get, bypass } = createGet({ base: PREVIEW, secret: SECRET, fetchImpl });
    await get("/");
    expect(bypass.state).toBe("não enviado");
    expect(sentSecret(calls[0])).toBeUndefined();
  });

  test("lista sem segredo: não envia (estado 'inativo')", async () => {
    const { calls, fetchImpl } = fakeFetch();
    const { get, bypass } = createGet({ base: PREVIEW, allowedOrigins: allowed, fetchImpl });
    await get("/");
    expect(bypass.state).toBe("inativo");
    expect(sentSecret(calls[0])).toBeUndefined();
  });

  test("--local: nunca envia (estado 'ignorado')", async () => {
    const { calls, fetchImpl } = fakeFetch();
    const { get, bypass } = createGet({ base: PREVIEW, secret: SECRET, allowedOrigins: allowed, local: true, fetchImpl });
    await get("/");
    expect(bypass.state).toBe("ignorado");
    expect(sentSecret(calls[0])).toBeUndefined();
  });

  test.each([
    ["outro deployment do mesmo formato", OTHER_PREVIEW],
    ["imitação com sufixo", `${PREVIEW}.evil.com`],
    ["imitação no caminho", `https://evil.com/${PREVIEW.replace("https://", "")}`],
    ["produção", "https://www.riacanalhairdesign.pt"],
    ["localhost", "http://127.0.0.1:4173"],
  ])("base fora da lista (%s): não envia", async (_label, base) => {
    const { calls, fetchImpl } = fakeFetch();
    const { get, bypass } = createGet({ base, secret: SECRET, allowedOrigins: allowed, fetchImpl });
    await get("/");
    expect(bypass.state).toBe("não enviado");
    expect(sentSecret(calls[0])).toBeUndefined();
  });

  test("lista com a base, mas a base falha as guardas (ex.: HTTP): não envia", async () => {
    const { calls, fetchImpl } = fakeFetch();
    const httpBase = "http://ria-canal-hair-design-abc123xyz-escopo.vercel.app";
    // A lista nunca aceitaria esta origem; simula um Set construído à mão.
    const { get } = createGet({ base: httpBase, secret: SECRET, allowedOrigins: new Set([httpBase]), fetchImpl });
    await get("/");
    expect(sentSecret(calls[0])).toBeUndefined();
  });

  test.each([
    ["outro deployment Vercel", `${OTHER_PREVIEW}/termos`],
    ["login da Vercel", "https://vercel.com/sso-api?url=x"],
    ["origem externa", "https://evil.com/captura"],
    ["imitação com sufixo", `${PREVIEW}.evil.com/`],
    ["mesmo host em HTTP", `${PREVIEW.replace("https:", "http:")}/`],
    ["mesmo host noutra porta", `${PREVIEW}:8443/`],
  ])("salto de redirect para %s: não envia", async (_label, url) => {
    const { calls, fetchImpl } = fakeFetch();
    const { get } = createGet({ base: PREVIEW, secret: SECRET, allowedOrigins: allowed, fetchImpl });
    await get(url);
    expect(sentSecret(calls[0])).toBeUndefined();
    expect(calls[0].init.redirect).toBe("manual");
  });
});

describe("classifyResponse — Deployment Protection vs. aplicação", () => {
  const at = (path = "/") => `${PREVIEW}${path}`;

  test.each([302, 307])("%i para https://vercel.com/sso-api → protection (confirmado)", (status) => {
    const res = response(status, { location: "https://vercel.com/sso-api?url=https%3A%2F%2Fx&nonce=abc" });
    expect(classifyResponse(res, at(), PREVIEW)).toBe("protection");
  });

  test.each([
    ["401", response(401)],
    ["403", response(403)],
    ["401 com server: Vercel", response(401, { server: "Vercel" })],
    ["302 para vercel.com/login", response(302, { location: "https://vercel.com/login?next=x" })],
    ["302 para http://vercel.com/sso-api", response(302, { location: "http://vercel.com/sso-api" })],
  ])("%s → ambiguous (não é tratado como bloqueio confirmado)", (_label, res) => {
    expect(classifyResponse(res, at(), PREVIEW)).toBe("ambiguous");
  });

  test.each([
    ["200", response(200)],
    ["404 da aplicação", response(404, { server: "Vercel" })],
    ["308 interno", response(308, { location: "/termos" })],
    ["302 para imitação vercel.com.evil.com/sso-api", response(302, { location: "https://vercel.com.evil.com/sso-api" })],
    ["302 para evil.com/vercel.com/sso-api", response(302, { location: "https://evil.com/vercel.com/sso-api" })],
    ["3xx sem location", response(302)],
  ])("%s → app", (_label, res) => {
    expect(classifyResponse(res, at("/termos/"), PREVIEW)).toBe("app");
  });

  test("401 da Netlify (Server: Netlify + X-Nf-Request-Id) → netlify-protection", () => {
    const res = response(401, { server: "Netlify", "x-nf-request-id": "01TESTE", "content-type": "text/html" });
    expect(classifyResponse(res, "https://site-ficticio.netlify.app/", "https://site-ficticio.netlify.app")).toBe("netlify-protection");
  });

  test.each([
    ["401 só com Server: Netlify", response(401, { server: "Netlify" })],
    ["401 só com X-Nf-Request-Id", response(401, { "x-nf-request-id": "01TESTE" })],
    ["403 da Netlify", response(403, { server: "Netlify", "x-nf-request-id": "01TESTE" })],
  ])("%s → ambiguous (sem indicador completo)", (_label, res) => {
    expect(classifyResponse(res, at(), PREVIEW)).toBe("ambiguous");
  });

  test("200 da Netlify → app", () => {
    const res = response(200, { server: "Netlify", "x-nf-request-id": "01TESTE" });
    expect(classifyResponse(res, at(), PREVIEW)).toBe("app");
  });

  test("respostas de outras origens são sempre app", () => {
    const res = response(302, { location: "https://vercel.com/sso-api" });
    expect(classifyResponse(res, "https://riacanalhairdesign.pt/termos", PREVIEW)).toBe("app");
  });
});

describe("saída sem segredo", () => {
  test("redact substitui todas as ocorrências", () => {
    expect(redact(`a ${SECRET} b ${SECRET}`, SECRET)).toBe("a [REDACTED] b [REDACTED]");
    expect(redact("sem segredo", null)).toBe("sem segredo");
  });

  test("redact aceita vários valores; os mais longos primeiro (sem restos)", () => {
    const longo = `${SECRET}-extra`;
    expect(redact(`x ${longo} y ${PREVIEW}`, [SECRET, longo, PREVIEW, null])).toBe("x [REDACTED] y [REDACTED]");
  });

  test("describeLocation omite a query string (nonces, URLs)", () => {
    const res = response(302, { location: "https://vercel.com/sso-api?url=x&nonce=abc" });
    expect(describeLocation(res, `${PREVIEW}/`)).toBe("https://vercel.com/sso-api");
  });
});
