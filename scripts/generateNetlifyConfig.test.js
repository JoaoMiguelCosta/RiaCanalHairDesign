// Integração do ponto de entrada scripts/generateNetlifyConfig.js: executa a
// CLI real num processo filho, num mini-projeto temporário (cópia dos
// scripts e de routeMeta.js), pelo caminho real e através de uma junction
// (Windows) ou symlink (Linux/macOS). Garante que a geração nunca falha em
// silêncio e que um erro termina com código ≠ 0 sem configuração gerada.
import { spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { NOT_FOUND_META, ROUTES_META, SITE_URL } from "../src/app/seo/routeMeta.js";

const REPO = process.cwd(); // o Vitest corre na raiz do projeto
const DOCUMENTS = [...ROUTES_META, NOT_FOUND_META].map((r) => r.document);
const PUBLIC = ["robots.txt", "site.webmanifest", "icons/icon@2x.png"];
const ASSETS = ["assets/index-B-X2fXOe.js", "assets/index-BIEGbQbx.css"];

let tmp;
let project; // mini-projeto (caminho real)
let linked; // o mesmo mini-projeto através de junction/symlink
let outDir;

const write = (file, content = "x") => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

/** Ambiente mínimo, sem herdar ALLOW_SEARCH_INDEXING/CONTEXT/URL do terminal. */
function run(root, extraEnv = {}) {
  const keep = ["PATH", "Path", "SystemRoot", "windir", "TEMP", "TMP", "HOME", "USERPROFILE"];
  const env = Object.fromEntries(keep.filter((k) => process.env[k] != null).map((k) => [k, process.env[k]]));
  const res = spawnSync(process.execPath, [path.join(root, "scripts", "generateNetlifyConfig.js"), outDir], {
    env: { ...env, ...extraEnv },
    encoding: "utf8",
    windowsHide: true,
    timeout: 20_000,
  });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

const generated = () => ["_headers", "_redirects"].filter((f) => fs.existsSync(path.join(outDir, f)));
const headers = () => fs.readFileSync(path.join(outDir, "_headers"), "utf8");

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "netlify-cli-"));
  project = path.join(tmp, "projeto");
  for (const file of ["scripts/netlifyConfig.js", "scripts/generateNetlifyConfig.js", "src/app/seo/routeMeta.js"]) {
    write(path.join(project, file), fs.readFileSync(path.join(REPO, file), "utf8"));
  }
  write(path.join(project, "package.json"), JSON.stringify({ type: "module" }));
  for (const f of PUBLIC) write(path.join(project, "public", f));
  linked = path.join(tmp, "ligacao");
  fs.symlinkSync(project, linked, process.platform === "win32" ? "junction" : "dir");
});

afterAll(() => {
  // a ligação aponta para dentro de tmp: nada fora de tmp é afetado
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  outDir = path.join(tmp, `dist-${Math.random().toString(36).slice(2)}`);
  for (const f of [...DOCUMENTS, ...ASSETS, ...PUBLIC]) write(path.join(outDir, f));
});

describe("generateNetlifyConfig.js (CLI)", () => {
  test("pelo caminho real: código 0, _headers e _redirects gerados, noindex por omissão", () => {
    const { code, stdout, stderr } = run(project);
    expect(stderr).toBe("");
    expect(stdout).toContain("[netlify-config] _headers: 2 assets imutáveis, indexação bloqueada");
    expect(code).toBe(0);
    expect(generated()).toEqual(["_headers", "_redirects"]);
    expect(headers()).toContain("X-Robots-Tag: noindex");
  });

  test(`através de ${process.platform === "win32" ? "uma junction" : "um symlink"}: gera na mesma (sem falha silenciosa)`, () => {
    expect(fs.lstatSync(linked).isSymbolicLink()).toBe(true);
    const { code, stdout } = run(linked);
    expect(stdout).toContain("[netlify-config]");
    expect(code).toBe(0);
    expect(generated()).toEqual(["_headers", "_redirects"]);
  });

  test("CONTEXT=production e URL oficial sem a opção explícita: continua noindex", () => {
    const { code } = run(project, { CONTEXT: "production", URL: SITE_URL });
    expect(code).toBe(0);
    expect(headers()).toContain("X-Robots-Tag: noindex");
  });

  test("output inválido: código 1, mensagem e nenhuma configuração (nem a gerada antes)", () => {
    expect(run(project).code).toBe(0); // configuração de uma execução anterior
    write(path.join(outDir, "assets", "sem-hash.js"));
    const { code, stdout, stderr } = run(linked);
    expect(code).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain("assets/sem-hash.js: asset sem hash");
    expect(generated()).toEqual([]);
  });

  test("ALLOW_SEARCH_INDEXING inválido: código 1, sem eco do valor e sem configuração", () => {
    const { code, stderr } = run(project, { ALLOW_SEARCH_INDEXING: "valor-x-invalido" });
    expect(code).toBe(1);
    expect(stderr).toContain("ALLOW_SEARCH_INDEXING inválido");
    expect(stderr).not.toContain("valor-x-invalido");
    expect(generated()).toEqual([]);
  });

  test("gerar, remover index.html e gerar de novo: código 1 e sem a configuração anterior", () => {
    expect(run(project).code).toBe(0);
    expect(generated()).toEqual(["_headers", "_redirects"]);
    fs.rmSync(path.join(outDir, "index.html"));
    const { code, stderr } = run(project);
    expect(code).toBe(1);
    expect(stderr).toContain("não contém um build");
    expect(generated()).toEqual([]);
  });

  test("_HEADERS vindo de public/ (variante do nome reservado): código 1, sem configuração", () => {
    write(path.join(outDir, "_HEADERS"), "/*\n  X-Teste: 1\n");
    const { code, stderr } = run(project);
    expect(code).toBe(1);
    expect(stderr).toContain("_HEADERS: configuração da Netlify não gerada por este script (nome reservado)");
    // só fica o ficheiro manual (sem a marca do gerador); nenhum gerado
    for (const name of fs.readdirSync(outDir).filter((n) => n.toLowerCase() === "_headers" || n === "_redirects")) {
      expect(fs.readFileSync(path.join(outDir, name), "utf8")).toBe("/*\n  X-Teste: 1\n");
    }
  });

  const PROD = {
    NORMALIZE_HOSTNAMES: "true",
    CONTEXT: "production",
    URL: SITE_URL,
    SITE_NAME: "site-ficticio-rcd",
    DEPLOY_ID: "0123456789abcdef01234567",
    DEPLOY_URL: "https://0123456789abcdef01234567--site-ficticio-rcd.netlify.app",
  };

  test("sem normalização: o log indica-a desativada e 4 regras", () => {
    const { code, stdout } = run(project);
    expect(code).toBe(0);
    expect(stdout).toContain("_redirects: 4 regras; normalização de hostnames desativada");
  });

  test("produção oficial com normalização (metadados fictícios): log ATIVA, 6 regras, noindex", () => {
    const { code, stdout, stderr } = run(project, PROD);
    expect(stderr).toBe("");
    expect(code).toBe(0);
    expect(stdout).toContain("_redirects: 6 regras; normalização de hostnames ATIVA (2 regras por hostname)");
    expect(headers()).toContain("X-Robots-Tag: noindex");
    expect(fs.readFileSync(path.join(outDir, "_redirects"), "utf8")).toMatch(/^https:\/\/site-ficticio-rcd\.netlify\.app\/\*/m);
  });

  test("NORMALIZE_HOSTNAMES inválido: código 1, sem eco do valor e sem configuração", () => {
    const { code, stderr } = run(project, { ...PROD, NORMALIZE_HOSTNAMES: "valor-y-invalido" });
    expect(code).toBe(1);
    expect(stderr).toContain("NORMALIZE_HOSTNAMES inválido");
    expect(stderr).not.toContain("valor-y-invalido");
    expect(generated()).toEqual([]);
  });

  test("indexação pedida sem normalização: código 1 e sem configuração (nem a anterior)", () => {
    expect(run(project).code).toBe(0);
    const { code, stderr } = run(project, { ALLOW_SEARCH_INDEXING: "true", CONTEXT: "production", URL: SITE_URL });
    expect(code).toBe(1);
    expect(stderr).toContain("indexação pedida sem NORMALIZE_HOSTNAMES=true");
    expect(generated()).toEqual([]);
  });

  test("diretório de output inexistente: código 1, nada é criado", () => {
    fs.rmSync(outDir, { recursive: true });
    const { code, stderr } = run(project);
    expect(code).toBe(1);
    expect(stderr).toContain("diretório de output inexistente");
    expect(fs.existsSync(outDir)).toBe(false);
  });
});
