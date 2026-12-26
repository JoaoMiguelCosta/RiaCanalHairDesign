// scripts/permalinkRedirectExperiment.js
// EXPERIMENTAL (Fase D.2.1) — NÃO é a implementação definitiva e não deve ser
// integrado sem revisão e autorização.
//
// Objetivo: verificar se a Netlify aplica, no permalink de um deploy
// (DEPLOY_URL, https://<deploy-id>--<site>.netlify.app), uma regra de
// redirect dependente do hostname escrita no _redirects desse mesmo deploy.
//
// Só fica ativo num Deploy Preview (CONTEXT=deploy-preview) da branch
// experimental, no projeto experimental. Em qualquer outro caso (build local,
// Vercel, produção, branch deploys, outras branches) devolve null e o output
// do gerador fica byte a byte igual ao anterior.
//
// Destino: o alias estável do mesmo Deploy Preview (DEPLOY_PRIME_URL,
// https://deploy-preview-<n>--<site>.netlify.app), nunca o domínio oficial.
// Origem e destino são validados (mesmo projeto, hosts distintos, sem
// caminho/query/porta) antes de gerar a regra; uma incoerência com o ensaio
// ativo é erro (o build falha em vez de gerar uma regra potencialmente
// cíclica).

export const EXPERIMENT_BRANCH = "test/netlify-permalink-redirects";
export const EXPERIMENT_SITE = "riacanalhairdesign-experimental";
const NETLIFY_APP = "netlify.app";

/** Hostname de um URL de deploy da Netlify, validado (só https, sem caminho, query, porta ou credenciais). */
function deployHost(name, value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`[permalink-experiment] ${name} ausente ou inválido`);
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error(`[permalink-experiment] ${name} não é um URL https:// simples de deploy`);
  }
  return url.hostname;
}

/**
 * Regra experimental ou null quando o ensaio não se aplica a este build.
 * Lança Error se o ensaio estiver ativo mas os valores não forem coerentes.
 */
export function permalinkExperimentRule(env) {
  const branch = [env.HEAD, env.BRANCH].includes(EXPERIMENT_BRANCH);
  if (env.CONTEXT !== "deploy-preview" || !branch) return null;

  if (env.SITE_NAME !== EXPERIMENT_SITE) {
    throw new Error(`[permalink-experiment] SITE_NAME não é ${EXPERIMENT_SITE}`);
  }
  const suffix = `--${EXPERIMENT_SITE}.${NETLIFY_APP}`;
  const from = deployHost("DEPLOY_URL", env.DEPLOY_URL);
  const to = deployHost("DEPLOY_PRIME_URL", env.DEPLOY_PRIME_URL);

  if (!/^[a-f0-9]{24}$/.test(env.DEPLOY_ID ?? "") || from !== `${env.DEPLOY_ID}${suffix}`) {
    throw new Error("[permalink-experiment] DEPLOY_URL não é o permalink deste deploy (DEPLOY_ID)");
  }
  const preview = to.endsWith(suffix) ? /^deploy-preview-(\d+)$/.exec(to.slice(0, -suffix.length)) : null;
  if (!preview || (env.REVIEW_ID !== undefined && env.REVIEW_ID !== preview[1])) {
    throw new Error("[permalink-experiment] DEPLOY_PRIME_URL não é o alias deploy-preview-<n> deste PR");
  }
  if (from === to) throw new Error("[permalink-experiment] origem e destino iguais (ciclo)");

  return { from: `https://${from}/*`, to: `https://${to}/:splat`, status: "301!" };
}

/** Linha do _redirects (sem alinhamento: a regra é única e lida por igualdade exata). */
export function renderExperimentRule(rule) {
  return `${rule.from}  ${rule.to}  ${rule.status}`;
}
