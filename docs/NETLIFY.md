# Netlify: configuração do repositório (migração em preparação)

> **Estado:** a migração **não está concluída**. A produção continua na
> Vercel; o `vercel.json` e o [RELEASE.md](RELEASE.md) (incluindo o rollback)
> mantêm-se válidos. Existe um projeto Netlify Free **experimental e
> privado**, ligado ao GitHub, que não serve tráfego público. Este documento
> descreve o que o repositório contém para a Netlify, o que foi validado
> nesse projeto (dezembro de 2026) e o que falta validar.

## 1. O que foi validado (projeto experimental, dezembro de 2026)

### 1.1 Deploys manuais (sem integração GitHub)

Observado com cópias do build publicadas pela CLI (`--no-build`):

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
confirmadas depois no build remoto (§1.3): a regra `/404` e o
`Strict-Transport-Security`.

### 1.2 Integração GitHub e build remoto

- **Associação:** através da Netlify GitHub App, com acesso limitado a este
  repositório.
- **Branches:** a production branch experimental é `validation/pre-production`.
  Os Deploy Previews estão ativos e não há branch deploys adicionais.
- **Publicação:** o projeto é privado e o auto publishing está **bloqueado**.
  Um build de produção fica pronto no seu permalink, mas não é publicado.
- **Build:** usa o `netlify.toml` (§2), com o comando `npm run build:netlify`.
  - O log mostra Node 24 e o npm da imagem substituído por 11.21.0
    (`NPM_VERSION`), seguido da linha `[netlify-config]` do gerador.
  - Segundo a documentação da Netlify, as dependências são instaladas com
    `npm install`. O log mostra o resultado da instalação, mas não o comando
    efetivo.
  - O log inclui um aviso do npm sobre scripts de instalação (`allowScripts`,
    esbuild), em acompanhamento (§8.1).
- **npm na CI:** a GitHub Actions usa o npm incluído no Node
  (`actions/setup-node`), que pode diferir do 11.21.0 declarado em
  `packageManager` e `NPM_VERSION`. A divergência está aceite
  provisoriamente (§8.1).
- **CI:** o job `quality` valida o `build:netlify` e as salvaguardas de
  indexação (§3).
- **Inventários:** o build remoto da production branch e o Deploy Preview
  documental servem os mesmos ficheiros, com hashes iguais.
- **Windows vs. Linux:** um build local em Windows difere do build remoto
  apenas nos ficheiros de texto (HTML, manifest), nos nomes com hash dos
  chunks JS/CSS e no `_headers` que os lista. Os binários são idênticos.
  - Isto é compatível com a conversão para CRLF no checkout em Windows
    (`core.autocrlf`), mas não está demonstrado que seja a única causa.
  - Por isso, só se comparam hashes de builds do mesmo ambiente.

### 1.3 HTTP e segurança (build remoto, por publicar)

- **Rotas:** `/`, `/termos` e `/privacidade` devolvem 200, com canonical para
  o domínio oficial.
- **Redirects:** `.html`, barra final e maiúsculas devolvem `301` para a rota
  limpa, num só salto, com a query preservada e no mesmo hostname.
- **`/404`:** devolve um HTTP 404 real, com o `404.html`.
- **Cache dos assets:**
  - os assets existentes devolvem 200 com
    `public, max-age=31536000, immutable`;
  - os assets e URLs inexistentes devolvem 404 com
    `public, max-age=0, must-revalidate`.
- **Manifest:** é servido com `application/manifest+json`.
- **Cabeçalhos de segurança e noindex:** presentes em todas as respostas da
  aplicação, incluindo as 404.
- **Ficheiros de configuração:** `netlify.toml`, `_headers`, `_redirects` e
  `/.netlify/` não são expostos (404).
- **HSTS:** em `*.netlify.app`, a Netlify serve só o seu cabeçalho e
  substitui o do `_headers` (§3). No domínio próprio continua por validar
  (§8.2).
- **Limitações:** ver §6 (`/404.html` e respostas 416).

### 1.4 Deploy Previews

- **Elegibilidade:**
  - Regra oficial: a branch de destino do PR tem de ser uma production branch
    ou uma branch com branch deploys ativos
    ([Deploy Previews](https://docs.netlify.com/deploy/deploy-types/deploy-previews/)).
  - Observado: um PR dirigido à production branch recebeu um preview em cada
    push, como esperado.
  - Também observado: um PR com origem em `validation/pre-production` e
    destino `main` recebeu um preview quando o seu head avançou, apesar de
    `main` não ser production branch nem ter branch deploys. O preview ficou
    privado, com noindex, e não foi publicado.
  - A causa da diferença face à regra oficial não está esclarecida, e estes
    dois casos não permitem inferir uma regra geral.
  - Consequência prática: um PR já existente pode gerar um preview (e um
    build) quando for atualizado, mesmo que não pareça elegível segundo a
    documentação.
- **Origem:** o preview foi criado automaticamente para um PR documental e
  construído a partir do **head do PR** (`pull/<n>/head`), não de um merge
  commit.
- **Privacidade, noindex e checks:**
  - o preview fica privado (401 sem login Netlify) e tem `X-Robots-Tag:
    noindex`;
  - os checks da Netlify no GitHub (*Header rules*, *Redirect rules*) passam.
- **`verify:deploy` sem autenticação:** devolve `BLOQUEADO`, com código 3
  (§5).
- **Publicação principal:** com o auto publishing bloqueado, nenhum preview
  nem build de produção alterou o deploy publicado.

### 1.5 Multimédia e compatibilidade (build remoto, privado)

| Ambiente | Resultado |
| --- | --- |
| Chrome real (Windows) | aprovado: carregamento diferido (0 pedidos de média antes da interação), reprodução, áudio após clique explícito, pausa/retoma, seek para lá do buffer com novo pedido `206`, Range com `Content-Range` e MIME corretos |
| Firefox (Playwright, Windows) | aprovado, com os mesmos critérios; viewport de 375 px com abrir/fechar por clique |
| WebKit (Playwright, Windows) | carregamento inicial, formatos reconhecidos (`canPlayType`), layout e pedidos Range explícitos aprovados; **reprodução remota bloqueada** no ambiente privado |

Sobre o WebKit:
- No projeto privado, os elementos de média ficam em erro e não carregam.
- Os mesmos ficheiros reproduzem no mesmo WebKit quando servidos localmente.
  Isto é evidência contra uma incompatibilidade intrínseca dos formatos ou
  uma falha geral de reprodução na aplicação, mas não exclui problemas
  específicos do ambiente remoto.
- **Hipótese, não confirmada:** os pedidos do backend multimédia do WebKit em
  Windows não levam a sessão de autenticação da Netlify (ver
  `tests/e2e/media.spec.js`).

**Navegação (Firefox e WebKit do Playwright, Windows; candidato privado):**
aprovada nos dois motores, independentemente do bloqueio da reprodução de
média no WebKit.
- Navegação interna pelos links reais do rodapé para `/termos` e
  `/privacidade`, sem novo pedido de documento; título e conteúdo corretos;
  regresso à Home.
- Carga direta e reload das rotas legais.
- Viewport de 375 px sem scroll horizontal.
- Sem erros de consola, pedidos falhados nem imagens partidas; `noindex` em
  todos os documentos.
- Quatro ativações foram feitas por teclado (foco e Enter), porque a barra
  administrativa da Netlify, injetada pela plataforma nos deploys privados
  vistos por membros da equipa, intercetava o clique nos links do rodapé.
  - A barra não faz parte da aplicação.
  - No teste de controlo local, sem a barra, todos os cliques foram normais.

**Não validado:** Safari real, iOS, Android e toque real. A emulação de
viewport (375 px) não equivale a um teste num dispositivo físico, e o WebKit
do Playwright não é o Safari.

## 2. `netlify.toml`

| Definição | Valor | Notas |
| --- | --- | --- |
| `build.command` | `npm run build:netlify` | `npm run build` (o mesmo da Vercel) seguido de `node scripts/generateNetlifyConfig.js` |
| `build.publish` | `dist` | |
| `NODE_VERSION` | `24` | igual a `engines.node`; um `.nvmrc`/`.node-version` teria precedência |
| `NPM_VERSION` | `11.21.0` | igual a `packageManager` (a Netlify não usa o `packageManager` para o npm); confirmado no log do build remoto |
| `build.processing.html.pretty_urls` | `true` | segundo a documentação, sobrepõe-se à definição da interface; a precedência isolada não está demonstrada; o teste foi dispensado (§8.1) |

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

Com a **normalização de hostnames** ativa (só na produção oficial, §4.1),
o gerador acrescenta antes destas regras exatamente duas regras por
hostname. Exemplo com metadados fictícios (`SITE_NAME=site-ficticio-rcd`,
`DEPLOY_ID=0123456789abcdef01234567`):

```
https://site-ficticio-rcd.netlify.app/*                            https://www.riacanalhairdesign.pt/:splat  301!
https://0123456789abcdef01234567--site-ficticio-rcd.netlify.app/*  https://www.riacanalhairdesign.pt/:splat  301!
```

Sem normalização, o `_redirects` é igual, byte a byte, ao de antes desta
funcionalidade.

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

**Quarta salvaguarda.** Se as três condições permitirem a indexação mas a
normalização de hostnames (§4.1) não estiver ativa com as duas regras, **o
build falha**: nunca se gera um artefacto indexável sem essa proteção
complementar. A validação final do gerador confirma ainda que um build
indexável tem as duas regras no `_redirects` escrito. Esta salvaguarda é de
build: **não prova** que a plataforma aplica os redirects. A validação HTTP
depois da publicação continua obrigatória.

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

### 4.1 Normalização de hostnames (`NORMALIZE_HOSTNAMES`)

Objetivo: o subdomínio `<site>.netlify.app` e o permalink do deploy
publicado (`<id>--<site>.netlify.app`) redirecionam para o domínio oficial,
em vez de servirem uma cópia do site, eventualmente indexável.

**Ativação:** só com as três condições ao mesmo tempo, no build:

1. `NORMALIZE_HOSTNAMES=true`, uma variável explícita;
2. `CONTEXT=production`;
3. `URL` igual ao domínio oficial (`SITE_URL` de `src/app/seo/routeMeta.js`).

Ausente, vazia ou `false`, fica desativada. Num build local, num Deploy
Preview, num branch deploy ou num projeto sem o domínio oficial configurado
também fica desativada, sem erro. Um valor inválido faz falhar o build, sem
mostrar o valor. É **independente** de `ALLOW_SEARCH_INDEXING`: pode haver um
build com as regras e com noindex.

**Regras geradas:** as duas da §3, com `301!`. Caminho e query são
preservados (splat; a Netlify passa a query). O destino deriva de `SITE_URL`
e nada no código fixa o nome do projeto, um ID de deploy, uma branch ou um
PR. Não há redirect global nem regra que corresponda ao domínio oficial. O
redirect do apex para `www` é da Netlify e é validado na migração.

**Metadados da Netlify:** usa as variáveis de build `SITE_NAME`, `DEPLOY_ID`
e `DEPLOY_URL`. Com a normalização ativa, valida-as antes de escrever:

- `SITE_NAME`: minúsculas, dígitos e `-`, sem `--`, a começar e acabar
  por letra ou dígito;
- `DEPLOY_ID`: 24 dígitos hexadecimais;
- primeiro label DNS do permalink (`<DEPLOY_ID>--<SITE_NAME>`) com 63
  caracteres no máximo (RFC 1035). Com o `DEPLOY_ID` de 24 caracteres e o
  separador `--`, isto limita o `SITE_NAME` a 37 caracteres **neste formato
  de permalink**. É um limite derivado do formato usado pela implementação,
  não um limite documentado da Netlify para nomes de projeto;
- `DEPLOY_URL` igual a `https://<DEPLOY_ID>--<SITE_NAME>.netlify.app`, com
  barra final tolerada.

Rejeita credenciais, portas, caminhos, query, fragmentos, espaços ou novas
linhas, que poderiam introduzir regras. Metadados em falta ou incoerentes
fazem falhar o build. A validação final só aceita as regras por hostname
geradas nessa execução, por igualdade exata, na mesma ordem, sem duplicados
e antes das regras por caminho. O log indica se a normalização está ativa e
o número real de regras.

**Nome do projeto:** as regras usam o `SITE_NAME` do momento do build.
- Se o projeto for renomeado (com autorização), fazer isso **antes** do
  build que incorpora os hostnames definitivos.
- Depois de qualquer mudança de nome é preciso um **novo build**: os
  deploys anteriores continuam a apontar para o nome antigo.

**Rollback:** publicar um deploy anterior repõe também o `_redirects` desse
deploy. Um deploy construído sem normalização volta a deixar o
`<site>.netlify.app` sem redirect enquanto estiver publicado.

**Contexto de build e estado de publicação:** a normalização depende do
contexto e dos metadados **do build**, não de o deploy estar publicado (o
build não deteta nem pode detetar a publicação futura):

- Deploy Previews e branch deploys: nunca têm normalização e têm `noindex`.
- Deploys de contexto `production`: podem ter a normalização ativa mesmo
  enquanto não publicados (candidatos feitos com o auto publishing
  bloqueado, deploys anteriores).
- Candidato sem normalização: pode ser validado diretamente no seu
  permalink, quando a proteção de acesso o permite.
- Candidato com normalização: o seu permalink poderá redirecionar para o
  domínio oficial, quando a plataforma deixar o pedido chegar aos redirects.

A proteção dos deploys não publicados e dos previews é complementar e
independente da normalização: a privacidade do projeto e, com a produção
pública, o firewall de Versions (Allow 192.0.2.1/32 e "Block the visitor"),
validado na Fase D.1.1 nos clientes testados.

**Ensaio D.2.1 (Deploy Preview, privado; PR #11 fechado sem merge):**
- Uma regra com o host de `DEPLOY_URL` foi aceite ("5 redirect rules
  processed") e aplicada ao permalink do preview.
- Pedidos autenticados a `/`, `/termos`, `/privacidade`, a `/termos` com
  query, a um asset e a `/404` terminaram no alias com o mesmo caminho e
  query. A regra por hostname precedeu as regras por caminho e não houve
  ciclos.
- Sem sessão, a proteção da plataforma (401) atua antes dos redirects.
- **Limitações:**
  - o código 301 e o `Location` não foram observados diretamente;
  - não foi testado num deploy de produção publicado;
  - o redirect do subdomínio `netlify.app` não foi testado.

**Validar um candidato que já redireciona para o domínio oficial.** Com a
normalização ativa, o permalink do candidato poderá redirecionar em vez de
servir o conteúdo. Por isso:

1. Validar primeiro um build equivalente **sem** normalização, do mesmo
   commit, no seu permalink.
2. Comparar, pela API da Netlify, o inventário (caminhos e SHA-1) dos dois
   builds, no mesmo ambiente e commit. Só devem diferir os ficheiros de
   configuração esperados: `_redirects`, e também `_headers` se a indexação
   for ativada. Isto prova a equivalência dos artefactos, **não** que a
   plataforma executa as regras.
3. Depois da publicação autorizada, validar os redirects diretamente por
   HTTP. Não confundir a resposta da versão antiga na Vercel (DNS ainda em
   propagação) com a nova produção na Netlify; confirmar pelo `Server` e
   pelos cabeçalhos.

**Pendente (não declarar resolvido):** em produção, código HTTP,
`Location`, caminhos, query, cache, Range, ausência de ciclos e
comportamento de cada hostname (§8.2). A proteção definitiva por hostname
**não** está comprovada.

### 4.2 Ativação na migração (NÃO ativar nesta fase)

**Estratégia recomendada: ativação faseada.** É planeamento e **não**
autoriza a execução. A sequência operacional concreta, incluindo o que
depende da alteração DNS, é definida na Fase D.3. Nem todos os requisitos
de HTTPS podem ser cumpridos antes da alteração DNS: a emissão do
certificado do domínio oficial na Netlify exige o DNS apontado para ela e
não há pré-emissão documentada (Fase D.2).

1. Validar um candidato equivalente **sem** normalização e com `noindex`.
2. Preparar um build com `NORMALIZE_HOSTNAMES=true` e
   `ALLOW_SEARCH_INDEXING` desativada (normalização com `noindex`).
3. Comparar os artefactos relevantes dos dois builds, como em §4.1.
4. Depois de uma publicação autorizada, confirmar de facto o HTTPS, o
   código dos redirects, o `Location`, os caminhos, a query e a ausência de
   ciclos.
5. Só depois de confirmadas as proteções pretendidas, preparar e publicar
   um build com `NORMALIZE_HOSTNAMES=true` e `ALLOW_SEARCH_INDEXING=true`.
6. Repetir as validações de indexação e funcionamento no domínio oficial e
   nos endereços alternativos (tabela abaixo).

A ativação faseada pode exigir uma **publicação de produção adicional**
(estimativa: 15 créditos). Isso fica sujeito à decisão final e à
preservação da reserva operacional. A quarta salvaguarda (§4) mantém-se:
nenhum build indexável sem a normalização ativa.

Passos de cada build de produção, só no momento da migração definitiva e
com autorização:

1. Se o projeto for renomeado, fazê-lo antes deste build (§4.1).
2. Confirmar que `www.riacanalhairdesign.pt` é o **domínio principal** do
   site na Netlify, com HTTPS ativo.
3. Netlify → Project configuration → Environment variables, com o *scope*
   Builds e **apenas o contexto Production** (não usar "All deploy
   contexts"):
   - `NORMALIZE_HOSTNAMES` = `true`;
   - `ALLOW_SEARCH_INDEXING` = `true`, só no passo 5 da estratégia
     faseada. Sem a anterior, o build falha (quarta salvaguarda).
4. Fazer um novo deploy de produção. O log mostra `normalização de
   hostnames ATIVA (2 regras por hostname)` e, só no build indexável,
   `indexação PERMITIDA (produção oficial)`.
5. Fazer as verificações obrigatórias seguintes antes de dar a publicação
   por concluída:

| Endereço | Esperado | Como |
| --- | --- | --- |
| domínio oficial | `noindex` no build faseado (passo 2); indexável só no build do passo 5 | `npm run verify:deploy -- https://www.riacanalhairdesign.pt --domain` (no domínio oficial exige indexação: no build do passo 2 a verificação de indexação falha como esperado e o `noindex` confirma-se por `curl -sI`) |
| `<site>.netlify.app` | 301 para o domínio oficial, com caminho e query | `curl -sI 'https://<site>.netlify.app/termos?x=1'` → `location` |
| permalink do deploy publicado | 301 para o domínio oficial, com caminho e query | `curl -sI 'https://<id>--<site>.netlify.app/termos?x=1'` |
| deploy de produção não publicado | bloqueado (firewall de Versions) ou, se acessível, redirect da normalização | permalink desse deploy |
| Deploy Preview | `noindex`, sem regras por hostname | `npm run verify:deploy -- <url-do-preview>` |
| branch deploy | `noindex` | idem |
| rollback para um deploy com outra política | política e regras conhecidas e aceites antes de publicar | ver §7 |

Para reverter a indexação: apagar `ALLOW_SEARCH_INDEXING` (ou pô-la a
`false`) e fazer novo deploy. Para desativar a normalização, apagar
primeiro `ALLOW_SEARCH_INDEXING` e depois `NORMALIZE_HOSTNAMES`; caso
contrário, o build falha.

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
| `/index.html`, `/privacidade.html`, `.html` com query | 308; nível de aviso (obrigatório em `--local`) | 301 ou 308 (obrigatório) |
| `/Termos` | 404 (obrigatório) | redirect permanente para `/termos` (obrigatório) |
| `/404` | aviso se ≠ 404 | 404 (obrigatório) |
| Range fora do ficheiro | 416 com `Content-Range` | 416, `Content-Range` opcional (não configurável) |
| asset inexistente com cache imutável | aviso (risco aceite, RELEASE §3.1) | falha |
| `noindex` fora da produção | aviso (acrescentado pela Vercel) | obrigatório |

**Redirects acrescentados na Vercel (validados em dezembro de 2026).** No
Preview protegido de `validation/pre-production` (merge commit do PR #9),
observado com acesso autenticado:
- `/index.html`, `/privacidade.html`, `/termos.html` e as variantes com query
  devolvem um único `308` para a rota limpa, no mesmo hostname e com a query
  preservada;
- o destino responde 200 e não há ciclos.

Nesse Preview, `verify:deploy` (com o bypass de RELEASE.md §2) terminou com
código 0: 31 OK, 3 avisos e 0 falhas. Os 3 avisos correspondem a
comportamentos conhecidos da Vercel aceites com nível de aviso (ver a tabela
acima e RELEASE.md §3.1), que a configuração da Netlify já trata como
requisito. Os níveis de `scripts/deployRules.js` não mudaram: na Vercel, os
redirects acrescentados continuam com nível de aviso.

Comum a todas as plataformas:

- **HSTS** em HTTPS, com `max-age` ≥ 1 ano. `includeSubDomains`/`preload`
  na produção geram aviso.
- **MIME do manifest.**
- **Range:** dois intervalos sobrepostos têm de devolver 206 com
  `Content-Range` exato, o número de bytes pedido, bytes sobrepostos
  iguais e prefixo MP3. Isto prova a **consistência** dos intervalos, não a
  integridade face ao ficheiro original, porque não há bytes de referência.
  A comparação com o ficheiro local foi feita na Fase C.3 (§1.1).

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

- **416 sem `Content-Range`:** a resposta é da plataforma: sem
  `Content-Range`, sem `X-Content-Type-Options` e sem `Cache-Control`. A
  Netlify não permite configurá-la. Aceite provisoriamente.
- **`/404.html`:** é servido com 200 (documento de erro com `noindex`), ao
  contrário de `/404`, que devolve 404. Não tem impacto SEO.
- **Separadores abertos durante um deploy:** os chunks antigos deixam de
  existir (404). Recarregar resolve; o 404 não fica com cache imutável.
- **`favicon.ico`:** a Netlify serve o seu favicon por omissão quando o
  ficheiro não existe. Os browsers usam o `favicon.png` declarado no HTML.
  Ver a proposta em §9.
- **Projeto privado no plano Free:** só é acessível com login Netlify.
  - A validação HTTP automática exige o site acessível: sem login, o
    `verify:deploy` devolve `BLOQUEADO`.
  - A reprodução de média no WebKit/Windows não pode ser validada (§1.5).
- **Créditos:** o plano Free tem 300 créditos por mês, um limite rígido: o
  projeto é pausado se se esgotarem.
  - Segundo a tabela da Netlify, cada deploy de produção custa 15.
  - Os Deploy Previews observados não contaram como deploys de produção.
  - As republicações também foram cobradas (§7).

## 7. Rollback na Netlify (procedimento comprovado)

O procedimento foi executado uma vez no projeto experimental (dezembro de
2026): rollback para um deploy anterior, seguido de reposição.

**Validar um rollback ≠ executar um rollback.**

- *Validar* é só leitura: confirmar qual deploy está publicado e o que cada
  deploy candidato serve, sem mudar nada. Pode ser feito a qualquer momento.
- *Executar* (**Publish deploy** de um deploy anterior) muda a produção.
  - Exige autorização explícita prévia, com os IDs de origem e de destino.
  - Pode ter custo em créditos (ver abaixo).

O nome do script de entrada no HTML **não serve** para distinguir deploys:
dois deploys do mesmo build (como os deploys manuais experimentais, que só
diferem no `_headers`/`_redirects`) têm os mesmos nomes de ficheiros.

**Validação (só leitura), antes e depois de qualquer execução:**

Os passos 1, 2 e 4 e a política de indexação do destino aplicam-se a
qualquer ambiente. Os passos 3 e 5 distinguem o projeto experimental
(privado) da futura produção oficial (pública).

1. **Deploy publicado:** confirmar o ID do deploy publicado pelo MCP da
   Netlify, pela API (`published_deploy` do site) ou pela interface
   (Deploys → *Published*). Anotar também o ID do destino.
2. **Assinaturas comportamentais HTTP:** escolher comportamentos que
   distingam os deploys sem ambiguidade. Medi-los no endereço principal e
   compará-los com o permalink de cada deploy (`<id>--<site>.netlify.app`).
   - Para os deploys manuais experimentais, as assinaturas usadas foram:
     - redirects `.html` (`/index.html`, `/termos.html`, `/privacidade.html`):
       `301` para o URL público, com as regras, ou 200, sem elas;
     - MIME do manifest: `application/manifest+json` ou outro;
     - cache num asset inexistente (`/assets/nao-existe-<x>.js`):
       `max-age=0, must-revalidate` ou cache imutável.
   - Só se dá o rollback por confirmado quando todas as assinaturas coincidem
     com as do permalink do destino e o ID publicado é o do destino.
   - Para deploys futuros, escolher antes assinaturas que difiram entre origem
     e destino. Se nenhuma diferir, a validação é só pelo ID.
3. **Indexação e acesso:**
   - Em qualquer ambiente: cada deploy traz a política do seu build (§4) e
     as suas regras de normalização de hostnames (§4.1). Ambas têm de ser
     conhecidas e validadas antes de o destino ser publicado. Se o destino
     tiver normalização, validar como em §4.1 (build equivalente sem
     normalização e comparação de inventários).
   - Projeto experimental: confirmar que continua privado (401 de login
     Netlify sem autenticação) e com `X-Robots-Tag: noindex`.
   - Produção oficial: confirmar o acesso público, a política de indexação
     esperada para a produção (§4), o HTTPS e o domínio canónico.
4. **Auto publishing:** registar o estado antes e depois, **sem o alterar**
   durante a validação. Com o auto publishing ativo, publicar manualmente um
   deploy anterior pode bloqueá-lo; repor o estado é uma alteração própria,
   que exige autorização.
5. **`verify:deploy`:**
   - Projeto experimental (privado): o resultado é `BLOQUEADO` (código 3); as
     verificações do passo 2 fazem-se no browser autenticado.
   - Produção oficial: correr
     `npm run verify:deploy -- https://www.riacanalhairdesign.pt --domain` e
     confirmar o funcionamento normal pelos critérios relevantes (§5).

**Execução (só com autorização):**
1. Em Deploys, abrir o destino e confirmar o ID.
2. **Publish deploy** → confirmar no diálogo.
3. Repetir os passos 1–5 da validação.
4. Para voltar atrás, publicar de novo o deploy original e repetir os passos
   1–5.

**Observado no ensaio (projeto privado, auto publishing bloqueado):**

- **Sem novo build:** a republicação publica o deploy atómico existente; o
  número de builds não mudou.
- **API:** o `published_deploy` mudou cerca de 0,3 s depois da confirmação.
- **Conteúdo:** a primeira medição HTTP no endereço principal, feita menos de
  25 s depois, já servia as assinaturas do destino. Não foi medida a
  propagação global, que não deve ser dada como instantânea.
- **Bloqueio:** o auto publishing continuou bloqueado; o bloqueio passa para
  o deploy publicado.
- **Privacidade e noindex:** preservados nas duas operações.

**Custo potencial (discrepância por esclarecer):**

- A documentação da Netlify indica que publicar um deploy anterior não
  consome créditos.
- No ensaio, cada uma das duas republicações foi contabilizada como um deploy
  de produção, com 15 créditos.
- A causa da discrepância não está confirmada. O resultado de um ensaio
  num projeto não deve ser tomado como regra geral do plano Free.
- Até haver esclarecimento:
  - orçamentar provisoriamente 15 créditos por republicação;
  - manter uma reserva operacional de pelo menos 45 créditos (um deploy, um
    rollback e uma reposição);
  - não repetir o rollback experimental.

Na Vercel, o rollback continua descrito no [RELEASE.md §4](RELEASE.md#4-rollback).

## 8. Decisões técnicas e validações pendentes

### 8.1 Decisões técnicas (dezembro de 2026)

| Tema | Decisão |
| --- | --- |
| Precedência isolada de `pretty_urls` | Dispensar o teste adicional. O comportamento HTTP com Pretty URLs está aprovado (§1.1, §1.3), e a interface e o `netlify.toml` têm o mesmo valor. A precedência isolada do `netlify.toml` **não** está demonstrada. |
| npm | Manter, por agora, as versões atuais: o npm incluído no Node na CI e o 11.21.0 na Netlify (§1.2). A instalação e o build passam nos dois ambientes com o mesmo lockfile, mas não está demonstrado que as dependências instaladas sejam integralmente iguais. |
| `allowScripts` | Manter em acompanhamento. Uma autorização futura de scripts de instalação exige analisar, pacote a pacote, a necessidade, a versão e a proveniência; nunca uma autorização geral. |
| CRLF | Manter a limitação documentada (§1.2), sem alterar finais de linha. |
| `favicon.ico` | Melhoria opcional, recomendada antes da migração, com autorização separada (§9). |
| Rollback | Não repetir o ensaio experimental (§7). |
| Custo do rollback | Manter a discrepância em acompanhamento (§7) e preservar a reserva de 45 créditos. |

### 8.2 Validações pendentes

**Categorias:**
- *preparação*: requisito a cumprir na Fase D, antes de publicar no domínio oficial;
- *após disponibilização*: só pode ser verificado com o serviço público, e é necessário antes de dar a migração por encerrada;
- *dispositivos*: depende de dispositivos físicos indisponíveis;
- *acompanhamento*: a rever, sem bloquear;
- *opcional*: melhoria não obrigatória.

| O quê | Como | Categoria |
| --- | --- | --- |
| Normalização de hostnames | implementada e condicionada (`NORMALIZE_HOSTNAMES`, §4.1), ainda não ativada. Ensaio D.2.1 aprovado só num Deploy Preview. Validar em produção: 301, `Location`, caminho, query, cache, Range, ausência de ciclos, `<site>.netlify.app` e o permalink publicado. A proteção por hostname **não** está comprovada | após disponibilização |
| Política de indexação dos deploys candidatos | antes de publicar um deploy ou de fazer um rollback, a política desse deploy é conhecida e validada no seu permalink (§4, §7). Não exige executar um rollback só para testar outra política; qualquer publicação ou rollback continua a exigir autorização explícita | preparação |
| Ativação da indexação | as três condições de §4 e a quarta salvaguarda (normalização ativa), com as duas variáveis só no contexto Production (§4.2) | preparação |
| Sequência da migração | domínio, DNS e certificado: a ordem das operações será definida na Fase D. Não se assume que o certificado do domínio próprio possa ser emitido antes de todas as alterações de DNS | preparação |
| `verify:deploy` no domínio oficial | `npm run verify:deploy -- https://www.riacanalhairdesign.pt --domain` | após disponibilização |
| HTTPS e HSTS no domínio próprio | confirmar `max-age=63072000` do `_headers` (em `*.netlify.app` prevalece o da Netlify, um único cabeçalho) | após disponibilização |
| Indexação por hostname | tabela de §4.2: domínio oficial, subdomínio `netlify.app`, permalinks e deploys não publicados | após disponibilização |
| TLS com clientes só-RSA | o certificado `*.netlify.app` é só ECDSA; confirmar o do domínio próprio | após disponibilização |
| Reprodução de média no WebKit | reprodução, seek e Range com o site acessível, ou num Mac com sessão | após disponibilização |
| Safari real, iOS, Android e toque | UX, média, Range e gestos em Safari macOS, iPhone e Android reais ([RELEASE.md §2 e §3.1](RELEASE.md#2-checklist-do-preview-deploy)) | dispositivos |
| Discrepância de custo do rollback | esclarecimento pela Netlify (§7) | acompanhamento (suporte, por autorizar) |
| Avisos `allowScripts` | rever os avisos do log do build (§1.2, §8.1) | acompanhamento |
| Elegibilidade dos Deploy Previews | registar previews inesperados quando PRs existentes são atualizados (§1.4) | acompanhamento |
| `favicon.ico` | proposta de §9 | opcional |

## 9. Proposta (não implementada, opcional): `favicon.ico`

**Recomendação:** tratar antes da migração, com autorização separada.
- **Benefício:** sem o ficheiro, a Netlify serve o seu ícone em `/favicon.ico`. Depois da migração, esse ícone apareceria no domínio oficial a quem pede o ficheiro diretamente, como alguns crawlers, leitores e favoritos.
- **Custo:** um ficheiro novo, um commit e um build, sem alterações de código.

Opções, por ordem de preferência:

1. **Acrescentar `public/favicon.ico`**, gerado a partir do `favicon.png`
   (16/32/48 px). Isto altera os media: exige autorização. O gerador aceita-o
   automaticamente, com a cache por omissão.
2. Acrescentar ao `_redirects` a regra `/favicon.ico /favicon.png 200!`
   (rewrite, sem ficheiro novo). Serve PNG com o nome `.ico`, o que a maioria
   dos clientes aceita. Tem de ser validada num deploy.

Em ambos os casos, confirmar depois que `/favicon.ico` deixa de devolver o
ícone da Netlify.
