# Termos — Plano 2 (backend): resumo da implementação

Branch `feature/termos`, worktree `backend-termos`. Commits locais, sem push:
`03b7c3e..c2e0488` (16 commits). Plano: `frontend-termos/docs/superpowers/plans/2026-12-10-termos-plano-2-envio-assinatura.md`.

Cada tarefa foi feita por um subagente, revisada por outro e corrigida até a
revisão sair limpa. No fim, uma revisão do conjunto inteiro pediu mais uma
rodada de ajustes (último commit).

## O que foi feito, tarefa por tarefa

### 1. Fila de tarefas em Postgres (`c4be30c`, `635d298`)
`src/common/jobs/`. Tabela `background_jobs` e a interface `JobQueue.enqueue(tipo, dados, tx?)`.
Um executor roda a cada 10 s, reserva até 10 tarefas com `FOR UPDATE SKIP LOCKED`
(dois servidores não pegam a mesma) e executa fora da transação.
**Por quê:** gerar o PDF demora e pode falhar; não pode travar a assinatura.
Falhou → tenta de novo em 1, 5, 15 e 60 min; na 5ª vira `FAILED` (com log de erro).
Tarefa presa em `RUNNING` por mais de 10 min (servidor caiu) volta para a fila e
conta como tentativa. Uma tarefa com erro não para as outras do lote.
A interface existe para trocar por BullMQ/Redis no futuro sem mexer nos módulos.

### 2. Base de PDF compartilhada (`1bbafc9`)
`src/common/pdf/`: `configurePdfFonts()` e `companyLogoDataUrl()`, tirados do PDF
da anamnese, que continua igual. **Por quê:** o PDF do termo usa as mesmas fontes,
a mesma logo e as mesmas proteções (só arquivos de `/uploads/companies/`, PNG/JPEG,
nada de URL externa).

### 3. Tabelas, acesso `terms` e regras puras (`2c4db55`)
- Tabelas `term_documents` (um por termo enviado) e `term_signatures` (uma por
  papel: profissional e cliente). `People.signatureImage` guarda a "Minha assinatura".
- Funcionalidade `terms` só no plano Clinical, nasce desligada, exige ver Clientes,
  Profissionais e Modelos de termo.
- `term-fill.ts`: junta campos de mesmo rótulo entre modelos, resolve variáveis
  (CPF com máscara, data por extenso no fuso da empresa) e preenche o texto.
- `term-status.ts`: as transições de situação (Aguardando assinaturas →
  Aguardando do profissional/cliente → Assinado; Cancelado; Revogado).
- Pasta `uploads/terms` bloqueada no `/uploads` público.

### 4. Envio e "Minha assinatura" (`9ef73cb`, `d342e23`)
- `GET /term-templates/merged-fields`, `POST /terms/preview`, `POST /terms`.
- No envio o texto é preenchido e **congelado**: texto, itens, campos (com rótulo),
  nome/CPF/nascimento do cliente e nome/registro do profissional vão cifrados no
  documento e nunca são relidos do cadastro. **Por quê:** valor legal — o termo
  assinado tem de ser exatamente o que foi mostrado.
- Exige CPF e nascimento do cliente e todas as variáveis com valor.
- "Assinar e enviar" (`signNow`) assina como profissional na mesma transação e
  exige a permissão Edita.
- `GET/PUT /terms/my-signature`: só para quem é profissional; PNG validado (até 200 KB).
- Limite do corpo JSON subiu para 300 KB (a assinatura em data URL passava de 100 KB).

### 5. Leitura, assinaturas, cancelamento e revogação (`899eb96`)
- `GET /terms` (filtros: cliente, situação, período, lote) e `GET /terms/:id`.
- `POST /terms/:id/sign-professional`: só o profissional responsável logado.
- `POST /terms/:id/sign-in-person`: confere CPF e nascimento com os dados
  **congelados**; 3 erros seguidos bloqueiam por 15 min. O contador é gravado
  fora da transação para não ser desfeito pelo erro.
- Corrida entre as duas assinaturas: atualização guardada pela situação lida;
  termina `SIGNED` uma vez só e cria uma única tarefa de PDF.
- `POST /terms/:id/cancel` e `/revoke` com motivo; fora de hora → 409.
- Tudo auditado (`TERM_SENT`, `TERM_SIGNED`, `TERM_CANCELLED`, `TERM_REVOKED`,
  `TERM_PDF_DOWNLOADED`).

### 6. PDF do termo assinado (`1522fd7`, `ecfe357`, `8712d61`)
- Página 1: cabeçalho, texto, itens marcados (caixas desenhadas — a fonte não tem
  ☑/☐), cidade e data por extenso, as duas assinaturas.
- Página 2: comprovante (documento, modelo e versão, quem/quando/como assinou,
  IP, aparelho, usuário do painel, frase do SHA-256).
- Gerado uma vez, cifrado em `uploads/terms/<id>.pdf.bin`, SHA-256 no banco.
  Grava num arquivo temporário e, numa transação, registra o hash e renomeia.
  **Por quê:** duas gerações ao mesmo tempo ou uma queda no meio nunca deixam
  arquivo e hash diferentes, nem um termo "gerado" sem arquivo.
- `GET /terms/:id/pdf`: 409 "ainda está sendo gerado" enquanto não fica pronto.

### 5b. Ajustes descobertos no caminho (`ecfe357`)
Filtro por lote no servidor, rótulos dos campos congelados, rótulo "Termos" nas
mensagens de acesso, e a assinatura salva deixou de voltar nas respostas de `/people`.

### Revisão final (`4ca73ed`)
- PDF que falha 5 vezes: o detalhe traz `pdfFailed` e há `POST /terms/:id/pdf/retry`
  (Edita) para gerar de novo.
- Cada termo do lote congela só os campos do próprio modelo.
- A reserva da fila grava `updatedAt` explicitamente.
- `terms` exige ver Modelos de termo; download de termo não assinado → 409 próprio;
  "Minha assinatura" só para pessoa do tipo profissional.

### Depois da revisão final (`91d2a55`, `994569b`, `c2e0488`)
- O servidor não subia: o módulo de termos não importava o `StorageModule`
  (o PDF lê a logo pelo `LocalFileStorage`). Os testes de unidade simulavam a
  dependência, por isso não pegaram. Novo teste monta o módulo com as
  dependências reais e falha se faltar um import.
- A lista passou a mostrar os nomes congelados no envio, como o detalhe
  (decifra o conteúdo de cada linha; se uma falhar, mostra o nome atual e registra aviso).

## Testes
Suíte completa: 171 arquivos, 2341 testes passando; `tsc` limpo.

## Pendências conhecidas (dívida técnica, nada bloqueia)
- `SKIP LOCKED` e a retomada da fila só testados com simulação, não com o banco real.
- Tentativas erradas simultâneas na assinatura presencial podem passar de 3.
- Arquivos `.tmp` sobram se o servidor cair no meio da geração (sem limpeza automática).
- Termo longo passa de 2 páginas (o layout aguenta; só o teste assume 2).
- Erro de lint antigo em `people.service.spec.ts:114` (do Plano 1).
