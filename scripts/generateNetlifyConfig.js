#!/usr/bin/env node
// scripts/generateNetlifyConfig.js
// Ponto de entrada do gerador da configuração da Netlify (lógica em
// scripts/netlifyConfig.js). Executa sempre: não depende de comparar
// import.meta.url com process.argv[1], que falhava em silêncio através de
// symlinks/junctions. Qualquer erro termina com código 1 e sem _headers nem
// _redirects gerados no diretório.
//
// Uso: node scripts/generateNetlifyConfig.js [outDir]   (por omissão: dist/)
import path from "path";
import { fileURLToPath } from "url";
import { generate } from "./netlifyConfig.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = process.argv[2];

try {
  const result = generate({
    outDir: arg ? path.resolve(arg) : path.join(root, "dist"),
    publicDir: path.join(root, "public"),
    env: process.env,
  });
  const index = result.indexing.indexable
    ? "indexação PERMITIDA (produção oficial)"
    : `indexação bloqueada — noindex (${result.indexing.reason})`;
  console.log(`[netlify-config] _headers: ${result.assets} assets imutáveis, ${index}; _redirects: ${result.rules} regras`);
  if (result.experimentRule) {
    // EXPERIMENTAL (D.2.1): hostnames públicos do projeto experimental, sem segredos.
    console.log(`[netlify-config] EXPERIMENTAL: regra por hostname ${result.experimentRule.from} → ${result.experimentRule.to} ${result.experimentRule.status}`);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
