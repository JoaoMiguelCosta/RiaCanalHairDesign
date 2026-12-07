# Netlify: configuração do repositório (migração em preparação)

> **Estado:** a migração **não está concluída**. A produção continua na
> Vercel; o `vercel.json` e o [RELEASE.md](RELEASE.md) (incluindo o rollback)
> mantêm-se válidos. Este documento descreve o que o repositório já contém
> para a Netlify, o que foi observado e o que falta validar.

## 1. O que foi observado (projeto experimental, deploys manuais)

Observado num projeto Netlify Free **privado**, com cópias do build
publicadas pela CLI (`--no-build`) e sem integração GitHub:

- os 83 ficheiros servidos são idênticos aos locais (comparação byte a byte);
- Range: 206 com os bytes iguais aos do ficheiro local; TLS 1.2/1.3;
- Pretty URLs: `/termos` serve `termos.html`; `/termos/` → `301 /termos`,
  com a query preservada; `/Termos` → `301 /termos`;
- `_redirects` com `/index.html`, `/termos.html` e `/privacidade.html` →
  `301!` para o URL público: um só salto, query preservada, sem ciclos e
  sem o soft-404 que existia sem estas regras;
- `_headers` com uma regra de cache imutável **por asset existente**: os
  assets válidos ficam imutáveis e um 404 em `/assets/*` recebe
  `max-age=0, must-revalidate`;
- `site.webmanifest` com `Content-Type: application/manifest+json`;
- cabeçalhos de segurança e `X-Robots-Tag: noindex` em todas as respostas.

A configuração gerada pelo repositório é igual à observada, mais duas linhas
confirmadas depois num build remoto da Netlify (deploy privado, por
publicar):

- a regra `/404` do `_redirects`: `/404` devolve HTTP 404 com o `404.html`;
- o `Strict-Transport-Security` do `_headers`: em `*.netlify.app` não é o
  efetivo, a Netlify serve só o seu (§3). No domínio próprio continua por
  validar (§8).

## 2. `netlify.toml`

| Definição | Valor | Notas |
| --- | --- | --- |
| `build.command` | `npm run build:netlify` | `npm run build` (o mesmo da Vercel) seguido de `node scripts/generateNetlifyConfig.js` |
| `build.publish` | `dist` | |
| `NODE_VERSION` | `24` | igual a `engines.node`; um `.nvmrc`/`.node-version` teria precedência |
| `NPM_VERSION` | `11.21.0` | igual a `packageManager` (a Netlify não usa o `packageManager` para o npm) |
| `build.processing.html.pretty_urls` | `true` | sobrepõe-se à definição da interface |

A coerência com o `package.json` é verificada por teste.

Não há funções, Edge Functions nem fallback SPA (`/* /index.html 200`): um URL
desconhecido recebe o `404.html` com HTTP 404. Cabeçalhos e redirects não
estão no `netlify.toml`; são gerados no `dist/` (§3).

O `npm run build` usado pela Vercel não executa o gerador, e o `dist/`
resultante é idêntico ao anterior (comparado por SHA-256).

## 3. Geração de `_headers` e `_redirects`

O ponto de entrada é `scripts/generateNetlifyConfig.js`; a lógica está em
`scripts/netlifyConfig.js`. Reproduzir localmente:

```bash
npm run build:netlify          # dist/ + dist/_headers + dist/_redirects
```

**`_redirects`**, derivado de `ROUTES_META`/`NOT_FOUND_META`
(`src/app/seo/routeMeta.js`):

```
/index.html        /             301!
/termos.html       /termos       301!
/privacidade.html  /privacidade  301!
/404               /404.html     404!
```

O `!` é obrigatório: os ficheiros existem e, com Pretty URLs, seriam
servidos com 200.

**`_headers`**, a partir do inventário real do `dist/`:

- `/*` recebe:
  - os mesmos cabeçalhos do `vercel.json` (confirmado por teste):
    `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options` e
    `Content-Security-Policy: frame-ancestors 'self'`;
  - `Strict-Transport-Security: max-age=63072000`, a política servida hoje
    no domínio oficial, sem `includeSubDomains`/`preload`. Em
    `*.netlify.app` a Netlify substitui-o pelo seu
    (`max-age=31536000; includeSubDomains; preload`, um único cabeçalho);
    no domínio próprio está por validar;
  - `X-Robots-Tag: noindex` (§4).
- `/site.webmanifest` recebe `Content-Type: application/manifest+json`.
- Cada ficheiro **gerado pelo build** em `assets/` recebe uma regra própria
  `Cache-Control: public, max-age=31536000, immutable`. Não existe regra
  genérica `/assets/*`, pelo que um asset inexistente não fica imutável.

**Restrições efetivas.** Qualquer ficheiro inesperado faz falhar o build,
com a lista e o motivo:

- `assets/` é reservado ao build. A origem de cada ficheiro decide-se pelo
  inventário de `public/`, comparado sem distinguir maiúsculas, e não pelo
  nome. São rejeitados:
  - ficheiros de `public/assets/`, mesmo que o nome pareça ter hash;
  - colisões com assets gerados.
- Um asset gerado só recebe cache imutável se cumprir as três condições:
  - estar diretamente em `assets/`;
  - ter hash no nome;
  - ter um nome seguro para uma regra, ou seja, só letras ASCII, dígitos e
    `._~-`. Um nome com espaços, acentos ou `:` obriga a renomear a origem.
- Os ficheiros de `public/` não geram regras e aceitam qualquer nome
  (incluindo `@`, acentos e espaços), exceto:
  - caracteres de controlo e `\`;
  - segmentos ocultos (`.algo`);
  - HTML fora das rotas;
  - `_headers`, `_redirects` ou `netlify.toml` na raiz.
- São rejeitados em qualquer parte do output:
  - nomes que só diferem em maiúsculas (a Netlify não os distingue);
  - ligações simbólicas;
  - ficheiros que não venham de `public/` nem do build.

**Falhas e frescura.** Cada execução:
- exige que o diretório de output exista (nunca o cria);
- apaga primeiro o `_headers`/`_redirects` gerados antes, **antes** de
  qualquer outra verificação (incluindo a da existência do `index.html`);
- escreve os novos ficheiros;
- valida-os: têm de ser iguais aos produzidos nessa execução, ter os
  cabeçalhos de segurança, um noindex coerente com a política e regras
  apenas para ficheiros existentes.

Qualquer erro termina com código 1 e sem `_headers`/`_redirects` **gerados**
no output: uma configuração de uma execução anterior nunca sobrevive a uma
execução falhada. Só são apagados ficheiros com a marca do gerador, e só
dentro do diretório de output; um `_headers`/`_redirects` manual (sem a
marca) nunca é apagado, mas faz falhar a geração. A CLI corre sempre,
também através de symlinks e junctions (há testes de integração, incluindo
a sequência gerar → apagar `index.html` → gerar de novo).

**Determinismo:** a mesma entrada produz os mesmos bytes, com LF, ordenação
por código e sem datas.

**CI:** o job `quality` corre `npm run build:netlify` com
`ALLOW_SEARCH_INDEXING=false` e falha se `dist/_headers` ou `dist/_redirects`
faltarem ou estiverem vazios, ou se o `_headers` não tiver
`X-Robots-Tag: noindex`.

## 4. Indexação

Por omissão, **todas** as respostas levam `X-Robots-Tag: noindex`. O
noindex vem do `_headers` gerado; não depende de mecanismos automáticos da
Netlify.

A linha só é removida quando se verificam as **três** condições ao mesmo
tempo, no build:

1. `ALLOW_SEARCH_INDEXING=true`, uma variável explícita;
2. `CONTEXT=production`, definida pela Netlify;
3. `URL` igual a `https://www.riacanalhairdesign.pt`: a Netlify define `URL`
   com o domínio principal do site.

`CONTEXT=production` sozinho nunca basta. Um valor inválido em
`ALLOW_SEARCH_INDEXING` faz falhar o build.

Não muda com isto:

- o `noindex` do `404.html` (meta robots);
- os canonical;
- o `sitemap.xml`;
- o `robots.txt`;
- o comportamento da Vercel.

**Limite: a decisão é tomada no build e é partilhada pelos vários endereços
do mesmo deploy.** O `_headers` faz parte do deploy, não depende do hostname
do pedido. Um deploy de produção oficial construído com indexação permitida
fica sem noindex em **todos** os endereços que o servem:

- o domínio oficial;
- o subdomínio `<site>.netlify.app`;
- o permalink do deploy (`<id>--<site>.netlify.app`).

Também os deploys de produção **construídos mas não publicados** (com o auto
publishing bloqueado) ficam acessíveis no seu permalink com a política do
seu build.

Segundo a documentação da Netlify, os Deploy Previews recebem um noindex
automático e o branch deploy mais recente de cada branch não recebe; os
permalinks não estão documentados. Previews e branch deploys têm builds
próprios, com `CONTEXT` diferente de `production`, e por isso ficam com
noindex pelo nosso `_headers`.

**Rollback:** publicar um deploy anterior repõe também o `_headers` desse
deploy. Voltar a um deploy anterior à ativação volta a pôr noindex na
produção; voltar a um deploy indexável depois de desativar a indexação
volta a removê-lo.

O **canonical não substitui** o noindex nem o controlo de acesso: indica a
URL preferida, mas não impede que outra cópia seja rastreada ou indexada.

**Medidas complementares (por avaliar, não implementadas).** O `_redirects`
da Netlify suporta regras com URL completo na origem, que dependem do
domínio. Isso permitiria, por exemplo, redirecionar `<site>.netlify.app`
para o domínio oficial. Não está validado como isto se comporta nos
permalinks. Esta medida e eventual configuração adicional ficam pendentes
(§8).

**Ativar mais tarde (NÃO ativar nesta fase).** Só no momento da migração
definitiva, com autorização:

1. Confirmar que `www.riacanalhairdesign.pt` é o **domínio principal** do
   site na Netlify, com HTTPS ativo.
2. Netlify → Project configuration → Environment variables:
   `ALLOW_SEARCH_INDEXING` = `true`, com o *scope* Builds e **apenas o
   contexto Production**. Não usar "All deploy contexts".
3. Fazer um novo deploy de produção. O log mostra `indexação PERMITIDA
   (produção oficial)`.
4. Fazer as verificações obrigatórias seguintes antes de dar a publicação
   por concluída:

| Endereço | Esperado | Como |
| --- | --- | --- |
| domínio oficial | indexável | `npm run verify:deploy -- https://www.riacanalhairdesign.pt --domain` |
| `<site>.netlify.app` | redirect para o domínio oficial ou `noindex` | `curl -sI https://<site>.netlify.app/` → `location` ou `x-robots-tag` |
| permalink do deploy | registar o comportamento; se for indexável, decidir a medida | `curl -sI https://<id>--<site>.netlify.app/` |
| deploy de produção não publicado | idem | permalink desse deploy |
| Deploy Preview | `noindex` | `npm run verify:deploy -- <url-do-preview>` |
| branch deploy | `noindex` | idem |
| rollback para um deploy com outra política | política conhecida e aceite antes de publicar | ver §7 |

Para reverter: apagar a variável (ou pô-la a `false`) e fazer novo deploy.

## 5. `verify:deploy` na Netlify

```bash
npm run verify:deploy -- https://<site>.netlify.app
```

A plataforma é detetada pelos cabeçalhos: `Server: Netlify` +
`X-Nf-Request-Id`, ou `Server: Vercel`. Os requisitos que dependem da
plataforma estão em `scripts/deployRules.js`, a fonte única. Em resumo:

| Verificação | Vercel (e `--local`) | Netlify |
| --- | --- | --- |
| `/termos/`, `/termos.html`, `/privacidade/` | 308 (obrigatório) | 301 ou 308 |
| `/index.html`, `/privacidade.html`, `.html` com query | 308; aviso enquanto não for confirmado na Vercel (obrigatório em `--local`) | 301 ou 308 (obrigatório) |
| `/Termos` | 404 (obrigatório) | redirect permanente para `/termos` (obrigatório) |
| `/404` | aviso se ≠ 404 | 404 (obrigatório) |
| Range fora do ficheiro | 416 com `Content-Range` | 416, `Content-Range` opcional (não configurável) |
| asset inexistente com cache imutável | aviso (risco aceite, RELEASE §3.1) | falha |
| `noindex` fora da produção | aviso (acrescentado pela Vercel) | obrigatório |

Comum a todas as plataformas:

- **HSTS** em HTTPS, com `max-age` ≥ 1 ano. `includeSubDomains`/`preload`
  na produção geram aviso.
- **MIME do manifest.**
- **Range:** dois intervalos sobrepostos têm de devolver 206 com
  `Content-Range` exato, o número de bytes pedido, bytes sobrepostos
  iguais e prefixo MP3. Isto prova a **consistência** dos intervalos, não a
  integridade face ao ficheiro original, porque não há bytes de referência.
  A comparação com o ficheiro local foi feita na Fase C.3 (§1).

**Plataforma não identificada:**
- é registado um AVISO;
- nenhum requisito dependente da plataforma é dado como OK (fica como
  aviso, "não comprovado");
- um comportamento que nenhuma plataforma aceita continua a ser FALHA.

**Site privado:** um 401 com cabeçalhos da Netlify (login Netlify) é
reportado como `BLOQUEADO`, com código **3**; nunca conta como aprovado.

Não existe bypass para isto e o script não o tenta. O segredo da Vercel só
é enviado a origens `*.vercel.app` autorizadas, nunca a domínios Netlify.
Os códigos de saída são os mesmos (0/1/2/3).

## 6. Limitações conhecidas

- **416 sem `Content-Range`:** a Netlify não o envia nem permite
  configurá-lo. Aceite provisoriamente.
- **`/404.html`:** é servido com 200 (documento de erro com `noindex`). Não
  tem impacto SEO.
- **Separadores abertos durante um deploy:** os chunks antigos deixam de
  existir (404). Recarregar resolve; o 404 não fica com cache imutável.
- **`favicon.ico`:** a Netlify serve o seu favicon por omissão quando o
  ficheiro não existe. Os browsers usam o `favicon.png` declarado no HTML.
  Ver a proposta em §9.
- **Projeto privado no plano Free:** só é acessível com login Netlify. A
  validação HTTP automática exige o site acessível.
- **Créditos:** o plano Free tem 300 créditos por mês (limite rígido; o
  projeto é pausado se se esgotarem). Cada deploy de produção custa 15.

## 7. Rollback na Netlify (procedimento por executar)

**Validar um rollback ≠ executar um rollback.**

- *Validar* é só leitura: confirmar qual deploy está publicado e o que cada
  deploy candidato serve, sem mudar nada. Pode ser feito a qualquer momento.
- *Executar* (**Publish deploy** de um deploy anterior) muda a produção e o
  estado do auto publishing. Exige autorização explícita prévia, com os IDs
  de origem e de destino indicados.

O nome do script de entrada no HTML **não serve** para distinguir deploys:
dois deploys do mesmo build (como os deploys experimentais atuais, que só
diferem no `_headers`/`_redirects`) têm os mesmos nomes de ficheiros.

**Validação (só leitura), antes e depois de qualquer execução:**

1. **Deploy publicado:** confirmar o ID do deploy publicado pelo MCP da
   Netlify, pela API (`published_deploy` do site) ou pela interface
   (Deploys → *Published*). Anotar também o ID do destino.
2. **Comportamentos que distinguem os deploys sem ambiguidade**, medidos no
   endereço principal e comparados com o permalink de cada deploy
   (`<id>--<site>.netlify.app`). Para os deploys experimentais atuais:
   - redirects `.html`: `/index.html`, `/termos.html`, `/privacidade.html`
     → `301` para o URL público (com as regras) ou outra resposta (sem elas);
   - MIME do manifest: `site.webmanifest` com
     `Content-Type: application/manifest+json` ou outro;
   - cache num asset inexistente: `/assets/nao-existe-<x>.js` com
     `max-age=0, must-revalidate` ou com cache imutável.

   Só se dá o rollback por confirmado quando os três coincidem com os do
   permalink do destino e o ID publicado é o do destino. Para deploys
   futuros, escolher antes comportamentos equivalentes que difiram entre
   origem e destino; se nenhum diferir, a validação é só pelo ID.
3. **Indexação e visibilidade:** confirmar `X-Robots-Tag` no endereço
   principal e se o projeto continua privado (401 de login Netlify sem
   autenticação). Cada deploy traz a política do seu build (§4): o destino
   tem de ter uma política conhecida e aceite antes de ser publicado.
4. **Auto publishing:** registar o estado (ativo/bloqueado) antes e depois
   pela interface ou pela API, **sem o alterar** durante a validação. Publicar
   manualmente um deploy anterior pode bloqueá-lo; repor o estado é uma
   alteração própria, que exige autorização.
5. Com o site acessível, `npm run verify:deploy -- <site>`; com o site
   privado, o resultado é `BLOQUEADO` (código 3) e as verificações do passo 2
   fazem-se no browser autenticado.

**Execução (só com autorização):** em Deploys, abrir o destino →
**Publish deploy**; repetir os passos 1–5; para voltar atrás, publicar de
novo o deploy original e repetir os passos 1–5.

Na Vercel, o rollback continua descrito no [RELEASE.md §4](RELEASE.md#4-rollback).

## 8. Validações pendentes (antes de qualquer migração definitiva)

| O quê | Como |
| --- | --- |
| Build remoto na Netlify com `netlify.toml` | log: Node 24, npm 11.21.0 (`NPM_VERSION`), comando de instalação usado, linha `[netlify-config]` |
| `pretty_urls` via `netlify.toml` | mesmo comportamento com a definição da interface desligada |
| HSTS do `_headers` no domínio próprio | confirmar `max-age=63072000` (em `*.netlify.app` prevalece o da Netlify, um único cabeçalho) |
| Indexação por endereço | tabela de §4 (subdomínio, permalinks, deploys não publicados, rollback) e decisão sobre medidas complementares |
| Integração GitHub e Deploy Previews | `noindex` e `verify:deploy` num Deploy Preview |
| Rollback | §7 |
| Domínio, DNS e certificado | clientes só-RSA (o certificado `*.netlify.app` é só ECDSA) |
| Firefox, Safari/WebKit e telemóveis reais | UX, media e Range |
| Vercel: redirects acrescentados | `/index.html`, `/privacidade.html` e `.html` com query num Preview da Vercel (hoje são aviso) |

## 9. Proposta (não implementada): `favicon.ico`

Opções, por ordem de preferência:

1. **Acrescentar `public/favicon.ico`**, gerado a partir do `favicon.png`
   (16/32/48 px). Isto altera os media: exige autorização. O gerador aceita-o
   automaticamente, com a cache por omissão.
2. Acrescentar ao `_redirects` a regra `/favicon.ico /favicon.png 200!`
   (rewrite, sem ficheiro novo). Serve PNG com o nome `.ico`, o que a maioria
   dos clientes aceita. Tem de ser validada num deploy.

Em ambos os casos, confirmar depois que `/favicon.ico` deixa de devolver o
ícone da Netlify.
