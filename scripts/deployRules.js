// scripts/deployRules.js
// Contratos HTTP por plataforma usados por scripts/verifyDeploy.js. Puro (sem
// rede nem efeitos): é a fonte única das diferenças aceites entre plataformas.
//
// Níveis: "require" → falha se não cumprir; "warn" → aviso se não cumprir
// (requisito não confirmado na plataforma ou risco aceite).
//
// - local: `vite preview` com a emulação das regras do vercel.json
//   (scripts/routeDocuments.js) — mesmos requisitos que a Vercel; a emulação
//   implementa também os redirects .html acrescentados.
// - vercel: requisitos anteriores mantidos (308, maiúsculas → 404). Redirects
//   novos (/index.html, /privacidade.html, .html com query) ainda não
//   confirmados num Preview da Vercel → aviso.
// - netlify: diferenças aprovadas nas Fases C.3/C.3.1 (301, maiúsculas → 301,
//   416 sem Content-Range) + o que o _headers/_redirects gerados garantem
//   (/404 → 404, sem cache imutável em 404, noindex fora da produção).
// - desconhecida: aceita o comportamento de qualquer plataforma conhecida,
//   mas um resultado aceite nunca é apresentado como comprovado (aviso).

export const ONE_YEAR = 31536000;

export const CONTRACTS = {
  local: {
    confirmed: true,
    redirectStatus: [308],
    uppercase: ["404"],
    newRedirects: "require",
    notFoundPath404: "warn", // /404 é servido com 200 (documento com noindex)
    contentRangeOn416: "require",
    immutableOnMissingAsset: "warn",
    noindexOffProduction: "warn",
  },
  vercel: {
    confirmed: true,
    redirectStatus: [308],
    uppercase: ["404"],
    newRedirects: "warn",
    notFoundPath404: "warn",
    contentRangeOn416: "require",
    immutableOnMissingAsset: "warn", // risco aceite, docs/RELEASE.md §3.1
    noindexOffProduction: "warn", // acrescentado pela Vercel nos previews
  },
  netlify: {
    confirmed: true,
    redirectStatus: [301, 308],
    uppercase: ["redirect"],
    newRedirects: "require",
    notFoundPath404: "require",
    contentRangeOn416: "optional", // não configurável na Netlify
    immutableOnMissingAsset: "require",
    noindexOffProduction: "require",
  },
  desconhecida: {
    confirmed: false,
    redirectStatus: [301, 308],
    uppercase: ["404", "redirect"],
    newRedirects: "warn",
    notFoundPath404: "warn",
    contentRangeOn416: "optional",
    immutableOnMissingAsset: "warn",
    noindexOffProduction: "warn",
  },
};

/**
 * Destino de um redirect (Location, relativo ou absoluto, resolvido contra o
 * URL pedido) face ao esperado: exige o mesmo protocolo e origem (sem
 * downgrade HTTPS → HTTP nem outro host/porta), caminho e query exatos e
 * nenhum fragmento. Devolve o motivo da rejeição ou null.
 */
export function redirectTargetProblem(location, requestUrl, expectedUrl) {
  if (!location) return "sem location";
  let target;
  try {
    target = new URL(location, requestUrl);
  } catch {
    return "location inválido";
  }
  const expected = new URL(expectedUrl);
  if (target.protocol !== expected.protocol) return `protocolo ${target.protocol} ≠ ${expected.protocol}`;
  if (target.origin !== expected.origin) return `origem ${target.origin} ≠ ${expected.origin}`;
  if (target.hash || location.includes("#")) return "fragmento inesperado";
  if (target.pathname !== expected.pathname) return `caminho ${target.pathname} ≠ ${expected.pathname}`;
  if (target.search !== expected.search) return `query "${target.search}" ≠ "${expected.search}"`;
  return null;
}

/**
 * Avalia o valor de Strict-Transport-Security (o fetch junta cabeçalhos
 * repetidos com ", "; o browser usa o primeiro). Devolve problemas
 * (obrigatórios) e avisos.
 */
export function evaluateHsts(value, { production = false } = {}) {
  const problems = [];
  const warnings = [];
  if (!value) return { problems: ["ausente"], warnings };
  const [first, ...repeated] = value.split(",").map((v) => v.trim());
  if (repeated.length) warnings.push("cabeçalho repetido (o browser usa o primeiro)");
  const directives = first.split(";").map((d) => d.trim()).filter(Boolean);
  const maxAges = directives.filter((d) => /^max-age\s*=/i.test(d));
  if (maxAges.length !== 1) problems.push(maxAges.length ? "max-age repetido" : "sem max-age");
  else {
    const match = /^max-age\s*=\s*"?(\d+)"?$/i.exec(maxAges[0]);
    if (!match) problems.push(`max-age inválido (${maxAges[0]})`);
    else if (Number(match[1]) < ONE_YEAR) problems.push(`max-age=${match[1]} < ${ONE_YEAR}`);
  }
  if (production && /includesubdomains|preload/i.test(first)) {
    warnings.push("includeSubDomains/preload na produção (exigem decisão do proprietário)");
  }
  return { problems, warnings };
}
