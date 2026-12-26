// scripts/protectionBypass.js
// Suporte ao "Protection Bypass for Automation" da Vercel para
// scripts/verifyDeploy.js: validar Preview Deploys protegidos (Vercel
// Authentication) sem expor o segredo nem o enviar a outras origens.
// Sem dependências (Node 24).
//
// Variáveis de ambiente (ambas opcionais; sem elas nada muda):
//   VERCEL_AUTOMATION_BYPASS_SECRET  segredo criado pelo proprietário em
//                                    Vercel → Settings → Deployment Protection
//   VERCEL_BYPASS_ALLOWED_ORIGINS    origens de Preview autorizadas a recebê-lo,
//                                    separadas por vírgulas (correspondência exata)
//
// O formato de um hostname não prova a que projeto ou ambiente pertence: a
// autorização vem só da lista explícita, confirmada na Vercel por quem a
// configura (ver docs/RELEASE.md §2). As regras abaixo são guardas
// adicionais (necessárias, não suficientes).
//
// Doc. oficial: https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation

export const BYPASS_HEADER = "x-vercel-protection-bypass";
export const SECRET_ENV = "VERCEL_AUTOMATION_BYPASS_SECRET";
export const ORIGINS_ENV = "VERCEL_BYPASS_ALLOWED_ORIGINS";

/** Domínios e aliases de produção conhecidos: nunca recebem o segredo. */
export const PRODUCTION_HOSTS = new Set([
  "www.riacanalhairdesign.pt",
  "riacanalhairdesign.pt",
  "ria-canal-hair-design.vercel.app",
]);

/** Erro de configuração (variáveis de ambiente). Nunca contém o segredo. */
export class BypassConfigError extends Error {
  name = "BypassConfigError";
}

/**
 * Lê o segredo do ambiente. Devolve null quando ausente ou vazio.
 * Rejeita valores que não sejam ASCII imprimível sem espaços (evita
 * cabeçalhos inválidos), sem ecoar o valor.
 */
export function readBypassSecret(env = process.env) {
  const raw = env[SECRET_ENV];
  if (raw == null) return null;
  const value = raw.trim();
  if (!value) return null;
  if (!/^[\x21-\x7e]+$/.test(value)) {
    throw new BypassConfigError(`${SECRET_ENV} contém espaços, caracteres de controlo ou não ASCII`);
  }
  return value;
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * Motivo pelo qual uma origem nunca pode receber o segredo, ou null.
 * Guardas necessárias, não suficientes: não provam a propriedade.
 */
export function originRejection(url) {
  const { protocol, username, password, port, hostname } = url;
  if (protocol !== "https:") return "não é HTTPS";
  if (username || password) return "contém credenciais";
  if (port) return "porta explícita";
  if (hostname.endsWith(".")) return "hostname com ponto final";
  if (IPV4.test(hostname) || hostname.startsWith("[")) return "endereço IP";
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return "localhost";
  if (PRODUCTION_HOSTS.has(hostname) || hostname.includes("-git-main-")) return "domínio ou alias de produção";
  if (!hostname.endsWith(".vercel.app")) return "não é um domínio *.vercel.app";
  return null;
}

/**
 * Lista de origens autorizadas (VERCEL_BYPASS_ALLOWED_ORIGINS) → Set de
 * URL.origin normalizados. Lança BypassConfigError na primeira entrada
 * inválida, identificada só pela posição (n.º na lista separada por vírgulas)
 * e pelo motivo: o conteúdo nunca é reproduzido, porque pode ser o segredo
 * colado na variável errada ou conter credenciais.
 */
export function parseAllowedOrigins(value) {
  const origins = new Set();
  if (!value) return origins;
  const reject = (position, reason) => {
    throw new BypassConfigError(`${ORIGINS_ENV}: entrada n.º ${position} rejeitada — ${reason}`);
  };
  value.split(",").forEach((raw, index) => {
    const entry = raw.trim();
    if (!entry) return;
    let url;
    try {
      url = new URL(entry);
    } catch {
      reject(index + 1, "não é um URL válido");
    }
    const reason =
      originRejection(url) ??
      (url.pathname !== "/" || url.search || url.hash || /[?#]/.test(entry)
        ? "não é uma origem pura (sem caminho, query ou fragmento)"
        : null);
    if (reason) reject(index + 1, reason);
    origins.add(url.origin);
  });
  return origins;
}

/**
 * Valores das variáveis de configuração a ocultar em mensagens de erro da
 * inicialização (defesa adicional: as mensagens já não os reproduzem). Inclui
 * o segredo e cada entrada da lista, porque as variáveis podem estar trocadas.
 * Ignora valores muito curtos, que ocultariam texto legítimo.
 */
export function configSensitiveValues(env = process.env) {
  const values = [env[SECRET_ENV], ...(env[ORIGINS_ENV] ?? "").split(","), env[ORIGINS_ENV]];
  return values.map((v) => v?.trim()).filter((v) => v && v.length >= 8);
}

/**
 * Cria o `get` usado pelo verifyDeploy. Envia o cabeçalho de bypass só se:
 * há segredo, não é --local, a origem da base está na lista autorizada (e
 * passa as guardas) e o pedido é para essa mesma origem. Os redirects nunca
 * são seguidos pelo fetch (redirect: "manual" forçado): cada salto volta a
 * passar por aqui e é reautorizado.
 *
 * @returns {{ get: (pathOrUrl: string, init?: RequestInit) => Promise<Response>,
 *             bypass: { state: "inativo"|"ignorado"|"ativo"|"não enviado", origin: string } }}
 */
export function createGet({
  base,
  secret = null,
  allowedOrigins = new Set(),
  local = false,
  fetchImpl = globalThis.fetch,
  userAgent = "deploy-check/1.0",
}) {
  const baseUrl = new URL(base);
  const origin = baseUrl.origin;
  const eligible = Boolean(secret) && !local && allowedOrigins.has(origin) && originRejection(baseUrl) === null;
  const state = !secret ? "inativo" : local ? "ignorado" : eligible ? "ativo" : "não enviado";

  const get = (pathOrUrl, init = {}) => {
    const target = pathOrUrl.startsWith("http") ? pathOrUrl : base + pathOrUrl;
    // Nenhum chamador pode injetar o cabeçalho de bypass por fora.
    const headers = Object.fromEntries(
      Object.entries(init.headers ?? {}).filter(([k]) => k.toLowerCase() !== BYPASS_HEADER)
    );
    headers["User-Agent"] ??= userAgent;
    if (eligible && new URL(target).origin === origin) headers[BYPASS_HEADER] = secret;
    return fetchImpl(target, { ...init, headers, redirect: "manual" });
  };

  return { get, bypass: { state, origin } };
}

/**
 * Classifica uma resposta da origem da base:
 *  - "protection": bloqueio confirmado da Vercel Authentication — 3xx para
 *    https://vercel.com/sso-api (resposta observada no Preview do projeto;
 *    a doc. oficial descreve um redirect para o login da Vercel);
 *  - "netlify-protection": bloqueio confirmado da autenticação da Netlify
 *    (visibilidade privada / login Netlify) — 401 com `Server: Netlify` e
 *    `X-Nf-Request-Id` (resposta "Login Redirect" observada no projeto
 *    experimental). O site é estático, sem funções: a aplicação nunca
 *    devolve 401. Não existe bypass para isto: o segredo da Vercel nunca é
 *    enviado a domínios Netlify (originRejection);
 *  - "ambiguous": pode ser proteção, mas sem indicador específico — 401/403
 *    ou 3xx para outro caminho de vercel.com;
 *  - "app": resposta da aplicação (avaliada pelas verificações normais).
 * Respostas de outras origens são sempre "app".
 */
export function classifyResponse(res, requestUrl, base) {
  if (new URL(requestUrl).origin !== new URL(base).origin) return "app";
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get("location");
    if (!location) return "app";
    let target;
    try {
      target = new URL(location, requestUrl);
    } catch {
      return "app";
    }
    if (target.hostname !== "vercel.com") return "app";
    return target.protocol === "https:" && target.pathname === "/sso-api" ? "protection" : "ambiguous";
  }
  if (res.status === 401 && isNetlify(res)) return "netlify-protection";
  if (res.status === 401 || res.status === 403) return "ambiguous";
  return "app";
}

/** Resposta servida pela Netlify (cabeçalhos que a própria Netlify acrescenta). */
export function isNetlify(res) {
  return /^netlify$/i.test(res.headers.get("server") ?? "") && res.headers.has("x-nf-request-id");
}

/** Destino de um redirect sem query string (pode conter nonces/URLs). */
export function describeLocation(res, requestUrl) {
  const location = res.headers.get("location");
  if (!location) return "";
  try {
    const url = new URL(location, requestUrl);
    return url.origin + url.pathname;
  } catch {
    return "(location inválido)";
  }
}

/** Substitui todas as ocorrências do segredo (ou de cada valor de uma lista) por [REDACTED]. */
export function redact(text, secrets) {
  let str = String(text);
  // Os mais longos primeiro: um valor contido noutro não deixa restos visíveis.
  const values = [secrets].flat().filter(Boolean).sort((a, b) => b.length - a.length);
  for (const value of values) str = str.split(value).join("[REDACTED]");
  return str;
}
