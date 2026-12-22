# Regras de negócio: Empresa e acesso

> Parte de [`business-rules/`](README.md). Perfis, empresas, limites do plano contratado, usuários e senhas.

## Tipos de usuário

Há três tipos, e só eles (o antigo `USER` deixou de existir; a migração `remove_user_type` apagou os que havia):

- **SUPER_ADMIN**: o administrador da plataforma (o Orari). **Existe um só**, criado pelo seed. Cadastra, edita, inativa e reativa empresas, define o segmento de cada uma (e ajusta acessos e limites) e gerencia usuários de qualquer empresa ativa.
- **ADMIN**: o cliente, que usa o sistema web. Administra a própria empresa e gerencia os usuários dela. Cada administrador contratado é um usuário `ADMIN` (limite `admins`).
- **PROFESSIONAL**: profissional que usa só o app (`/app`), sem acesso ao sistema web. Veja "Profissional no app".

## Empresas

- Apenas SUPER_ADMIN cadastra e edita os dados cadastrais das empresas (razão social, documento, data de fundação, subdomínio, fuso e status).
- O ADMIN (e o SUPER_ADMIN, para a própria empresa) altera, na própria empresa, somente o nome fantasia e a logo. A empresa vem do token, nunca da URL. O nome fantasia tem até 100 caracteres; texto vazio ou nulo o remove, e então a razão social passa a ser o nome exibido.
- A logo é opcional, em JPEG ou PNG, com até 2 MB; o formato é conferido pelo conteúdo do arquivo. É servida publicamente e o `logoUrl` guarda o caminho relativo. Enviar uma nova logo substitui a anterior, que é apagada; a logo também pode ser removida. Só se apaga do disco arquivo da pasta das logos: uma URL externa gravada no `logoUrl` pelo SUPER_ADMIN nunca é apagada.
- O ADMIN consulta apenas a própria empresa. O filtro por status (`isActive`) é exclusivo do SUPER_ADMIN.
- Uma empresa é criada ativa, salvo indicação contrária, e com o **modelo padrão de acessos** (ver "Acessos e limites da empresa").
- Empresas não são excluídas: são inativadas.
- Enquanto uma empresa estiver inativa, seus dados relacionados ficam inacessíveis:
  - seus usuários não fazem login e perdem imediatamente o acesso, inclusive com tokens já emitidos;
  - o SUPER_ADMIN não lista, consulta nem cria usuários dessa empresa;
  - a própria empresa continua visível ao SUPER_ADMIN, para que possa ser reativada.
- Ao reativar a empresa, os dados voltam a ficar acessíveis.
- Um SUPER_ADMIN não pode inativar a própria empresa.
- O documento da empresa (`document`) é um CPF (11 dígitos) ou um CNPJ (14 caracteres), válido e sem máscara. O CNPJ pode ser numérico ou alfanumérico (letras são convertidas para maiúsculas). Quem não tem CNPJ usa o CPF, e a razão social passa a ser o nome da pessoa.
- A data de fundação é opcional: não se aplica a quem usa CPF.

## Acessos e limites da empresa

> **Etapas 1 a 4:** a API grava e consulta os acessos e os limites, informa os acessos em `GET /auth/me`, **barra as rotas** de todas as funcionalidades da tabela abaixo e **confere os limites** no cadastro e na reativação de profissionais e administradores.

- O SUPER_ADMIN define, por empresa, o que os administradores dela podem fazer em cada funcionalidade e quantos profissionais e administradores ela pode ter. Não há permissão por usuário: vale para a empresa toda.
- **Funcionalidades** (catálogo no código): `appointments`, `recurrences`, `clients`, `employees`, `professionals`, `users`, `services`, `plans`, `contracts`, `club` (Clube de Assinaturas), `tabs` (comandas), `payments`, `payment-methods`, `anamnesis` (fichas), `anamnesis-templates`, `anamnesis-audit`, `class-groups`, `settings`, `client-portal` (portal do cliente; só `view` e `edit`) `messages` (mensagens automáticas; só `view` e `edit`, exige o Visualiza do `client-portal`) `client-portfolio` (carteira de clientes; só `view`, exige o Visualiza de `clients` e `professionals`) `receivables` (contas a receber; só `view`, exige o Visualiza de `payments` e `clients`) `appointments-report` (relatório de agendamentos; só `view`, exige o Visualiza de `appointments`) e `rankings` (só `view`, exige o Visualiza de `appointments` e `payments`). Os dois são **liberados empresa por empresa** pelo SUPER_ADMIN: ficam **fora do modelo padrão** de empresa nova (desde 2026-11-05) e a migração `20261106100000_client_portal_off` **tirou o `client-portal` de todas as empresas** que o tinham (a `20261104192412_portal_rules` o dera a todas, e o item aparecia no menu de todo ADMIN). Só a liberação foi apagada: as regras do portal de cada clínica, as contas dos clientes e os vínculos ficam, e voltam a valer quando o portal é liberado de novo.
- **Ações** por funcionalidade: `view` (visualiza), `edit` (edita), `create` (cria) e `remove` (exclui ou inativa). Cada funcionalidade só aceita as ações que fazem sentido: `anamnesis-audit` só tem `view` e `settings` só tem `view` e `edit`.
- **Sem linha, sem acesso:** uma funcionalidade nova nasce desmarcada em todas as empresas; o SUPER_ADMIN a libera. Exceção: `club` foi ligada pela migração nas empresas que já viam clientes, serviços e agendamentos, porque vem nos quatro segmentos.
- **Regras da matriz** (400 ao gravar): chave conhecida e sem repetição; `edit`, `create` e `remove` exigem `view`; e algumas funcionalidades exigem ver outras, porque as telas delas listam esses cadastros: `appointments`, `recurrences`, `contracts`, `tabs`, `anamnesis` e `class-groups` exigem `view` em `clients`, `professionals` e `services`.
- **Limites:** `professionals` (profissionais ativos, contando o administrador que atua: o ADMIN que também atende ocupa uma vaga de profissional, porque para vinculá-lo se cadastra uma pessoa `PROFESSIONAL`; os usuários `PROFESSIONAL` do app já entram na conta, pois cada um é ligado a um profissional) e `admins` (administradores), inteiros de 1 a 999. Funcionários (`EMPLOYEE`) não entram na conta. Só os ativos contam: inativar um profissional libera a vaga. Baixar o limite abaixo do uso é permitido: a empresa continua funcionando e apenas não cadastra novos.
- **Conferência dos limites:** só contam os **ativos** (profissional inativo é o excluído logicamente), e o administrador que atua entra como um dos profissionais. A conferência acontece **dentro da transação da gravação**, com a linha de limites da empresa **travada** (`SELECT ... FOR UPDATE`): dois cadastros simultâneos na última vaga não passam juntos (um é gravado e o outro é recusado). Estourado o limite: **403** com `code: "PLAN_LIMIT_REACHED"`, `resource` (`professionals` ou `admins`), `limit` e `used`. Vale para o SUPER_ADMIN também (ele eleva o limite no `PUT`). Sem registro de limites, valem os do modelo padrão.
  - **Profissionais** (`professionals`): criar uma pessoa do tipo `PROFESSIONAL`, **reativar** (`PATCH /people/:id/restore`) um profissional e **trocar o tipo** de uma pessoa para `PROFESSIONAL` (`PATCH /people/:id`). Criar ou reativar cliente ou funcionário não conta.
  - **Administradores** (`admins`): criar um usuário `ADMIN`, **reativar** um `ADMIN` (`PATCH /users/:id/restore`) e **promover** um usuário a `ADMIN` (`PATCH /users/:id` com `type`).
- **Modelo padrão** de uma empresa nova: tudo liberado, exceto `anamnesis`, `anamnesis-templates`, `anamnesis-audit`, `class-groups`, `client-portal` e `messages`, com 3 profissionais e 1 administrador.
- As empresas que já existiam ao implantar este recurso receberam acesso total e limites de 999, para nada mudar para quem já usa; o SUPER_ADMIN ajusta depois.
- **Barreira nas rotas:** uma rota (ou controller) marcada com `@Feature("chave")` só atende a empresa que tem a ação liberada; o `FeatureAccessGuard` global roda depois do `JwtAuthGuard` e do `RolesGuard`. A ação sai do verbo HTTP (GET = `view`, POST = `create`, PATCH e PUT = `edit`, DELETE = `remove`), e `@FeatureAction` a substitui quando o verbo não a diz. O SUPER_ADMIN não é limitado por plano. Sem a ação liberada: 403 com `code: "FEATURE_NOT_IN_PLAN"`.
- **Rotas barradas e a ação que exigem** (o verbo HTTP decide, salvo onde a tabela indica outra):

  | Funcionalidade                                        | Rotas                                                                                                                                                                                               | Exceções à regra do verbo                                                                                          |
  | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
  | `appointments`                                        | `/appointments`                                                                                                                                                                                     |                                                                                                                    |
  | `recurrences`                                         | `/recurring-appointments`                                                                                                                                                                           | baixar pagamentos (`POST :id/payments/settle`) exige `edit`; cancelar uma aula (`PATCH .../cancel`) exige `remove` |
  | `clients`, `employees`, `professionals`               | `/people` (ver "Pessoas por tipo")                                                                                                                                                                  | restaurar (`PATCH :id/restore`) exige `remove`; enviar e remover a foto exigem `edit`                              |
  | `users`                                               | `/users`                                                                                                                                                                                            | restaurar exige `remove`                                                                                           |
  | `services`                                            | `/services`                                                                                                                                                                                         |                                                                                                                    |
  | `plans`                                               | `/plans`                                                                                                                                                                                            |                                                                                                                    |
  | `contracts`                                           | `/client-plans`                                                                                                                                                                                     | cancelar a contratação exige `remove`                                                                              |
  | `club`                                                | `/clubs`, `/club-subscriptions`, `/club-settings`                                                                                                                                                   |
  | `tabs` (comandas)                                     | `GET /payments/checkouts` e `PATCH /payments/settle`                                                                                                                                                |                                                                                                                    |
  | `payments`                                            | as demais rotas de `/payments`                                                                                                                                                                      |                                                                                                                    |
  | `payment-methods`                                     | `/payment-methods`                                                                                                                                                                                  | restaurar exige `remove`                                                                                           |
  | `settings`                                            | gravar horário de funcionamento (`POST`, `POST /batch`, `PATCH` e `DELETE` de `/business-hours`) e o nome e a logo da própria empresa (`PATCH /companies/me`, `POST` e `DELETE /companies/me/logo`) | todas exigem `edit`                                                                                                |
  | `class-groups`                                        | `/class-groups` e `/class-sessions`                                                                                                                                                                 | encaixar alunos (`POST .../participants`) exige `edit`; cancelar a sessão exige `remove`                           |
  | `anamnesis`, `anamnesis-templates`, `anamnesis-audit` | `/anamnesis`, `/anamnesis-templates`, `/audit-logs`                                                                                                                                                 |                                                                                                                    |
  | `client-portal`                                       | `/portal-settings` (e o próprio portal só abre com ela)                                                                                                                                             | ler exige `view`; gravar, `edit`                                                                                   |

- **Pessoas por tipo:** `/people` atende clientes, funcionários e profissionais, então a funcionalidade vem do tipo da pessoa. Em rota com `:id`, vale o tipo **gravado** (o corpo poderia mentir); na criação, o `type` do corpo; na listagem, o filtro `type`. Listagem **sem** tipo exige as três funcionalidades.
- **Rotas sem barreira de propósito** (cada uma está declarada no teste `feature-coverage.spec.ts`, que falha se uma rota nova ficar sem barreira e sem isenção): `/auth/*`, `/cities` e `/states` (dados de referência), `/notifications` (sem uso), `GET /business-hours` e `GET /companies` e `GET /companies/:id` (a agenda e o layout os leem), as rotas exclusivas do SUPER_ADMIN e, por ora, `/contacts` e `/addresses` (ver `technical-debt.md`).
- Cancelar um agendamento avulso é `PATCH /appointments/:id` (muda o status) e por isso exige `edit`, não `remove`.
- `GET /companies/:companyId/access` (só SUPER_ADMIN; empresa inexistente: 404) traz uma entrada por funcionalidade (`feature`, `view`, `edit`, `create`, `remove`), os `limits` (`professionals`, `admins`) e o uso atual (`usage`).
- `GET /auth/me` traz `access.features` com os acessos da empresa do usuário; o SUPER_ADMIN recebe a lista vazia: ele só administra as empresas e não usa a aplicação; a API continua sem limitá-lo.
- `PUT /companies/:companyId/access` (só SUPER_ADMIN) **substitui** a matriz e os limites de uma vez, na mesma transação do registro de auditoria `COMPANY_ACCESS_CHANGED`. A funcionalidade que faltar no corpo fica sem acesso. O registro de auditoria pertence à empresa do SUPER_ADMIN, não à empresa alterada: o cliente não vê a gestão do plano dele.

## Assinatura

- Cada empresa pode ter uma assinatura (plano, ciclo, extras, adicional de fichas de atendimento, valor do ciclo guardado, desconto até uma data). A situação sai das datas, no fuso da empresa: em teste até `trialEndsAt`; ativa até `paidUntil`; em atraso por 5 dias depois do vencimento; depois, somente leitura; cancelada a partir de `canceledAt`.
- Em somente leitura a API recusa toda gravação da empresa (403, `SUBSCRIPTION_READ_ONLY`), menos senha, notificações e primeiros passos, e o portal não aceita novos agendamentos (o cancelamento continua). Os dados ficam.
- **Guarda dos dados (decidido em 2026-11-23):** depois do cancelamento, ou do fim do teste sem assinatura, os dados ficam **60 dias** para consulta e exportação e então são excluídos, exceto o que a lei exige guardar (termos de uso e política de privacidade). A exclusão ainda não existe no sistema (ver `technical-debt.md`, "Exclusão de empresa depois dos 60 dias").
- Empresa sem assinatura não tem restrição.
- **Cancelar**: `POST /companies/:id/subscription/cancel` calcula a data sozinho (a empresa usa até o fim do que já pagou, ou do teste em andamento, e só consulta a partir do dia seguinte; sem nada em andamento, a partir de hoje); `DELETE` no mesmo endereço desfaz.
- Só o SUPER_ADMIN lê e grava (`GET /subscriptions`, `GET`/`PUT /companies/:id/subscription`), com auditoria `SUBSCRIPTION_CHANGED` na empresa da plataforma. O `GET /auth/me` traz `subscription` (situação, somente leitura e último dia da situação; nulo sem assinatura e para o SUPER_ADMIN).

## Segmentos

- Toda empresa tem um **segmento** (`Company.segment`): Essential, Barber, Salon ou Clinical. Ele define o **visual** do sistema e a **oferta** (acessos, limites e preço). Barber e Salon têm a mesma oferta; muda só o visual. Não confundir com o ramo (`BusinessSegment`), mostrado na busca do app.
- O **plano** da assinatura é interno e sai sempre do segmento (`segment-plan.ts`): Essential → `ESSENTIAL`, Barber e Salon → `PLUS`, Clinical → `CLINICAL`. A API não o recebe nem o devolve; será removido numa próxima etapa.
- A empresa **nasce** com os acessos e limites do segmento, no cadastro sozinho ou pelo SUPER_ADMIN. Profissionais e administradores incluídos: Essential 1 e 1, Barber e Salon 5 e 2, Clinical 7 e 3. **Pacotes** (Planos e Contratações) entram em todos; no Essential, as parcelas são recebidas pela comanda.
- **Trocar o segmento** (`PATCH /companies/:id`, só SUPER_ADMIN) muda o visual e o plano interno. Acessos, limites e valor da assinatura **não mudam sozinhos**: a tela pergunta se aplica os acessos e lembra de revisar o valor.
- O `GET /auth/me` traz o segmento em `company.segment`.
- Empresas de antes dos segmentos: Essencial virou Essential; as demais começaram no Clinical (o visual de antes), sem mudar acessos, limites ou preço, até o SUPER_ADMIN ajustar.

## Cadastro sozinho

- `POST /auth/signup` (público, até 5 cadastros por hora por IP): a empresa se cadastra pela landing com o nome do negócio, CPF ou CNPJ, o nome de quem administra, e-mail, celular, senha, o segmento escolhido (Essential, Barber, Salon ou Clinical) e o aceite dos termos (obrigatório).
- Numa transação: a empresa (o nome vira a razão social; o subdomínio sai do nome, com "-2", "-3" se ocupado; fuso de Brasília), os **acessos e limites do segmento** (`plan-templates.ts`, espelho dos modelos do painel do SUPER_ADMIN), as categorias de despesa iniciais, o contato principal (celular e e-mail), a **assinatura em teste** (o plano interno do segmento, mensal, no valor da tabela, `trialEndsAt` = hoje + 19: 20 dias contando hoje) e o usuário **ADMIN** (com a auditoria de nascer ADMIN, como no cadastro pelo SUPER_ADMIN). Depois, entra como no login e devolve os tokens.
- E-mail ou documento já usados: 409 com `field` (`email` ou `document`). Sem confirmação de e-mail por enquanto (não há serviço de envio).

## Cobranças

- Cobrança manual: o SUPER_ADMIN registra cada pagamento da assinatura (valor, data do pagamento, forma — Pix, cartão, boleto, transferência, dinheiro ou outra —, período coberto e observação). Gateway fica para depois.
- Registrar avança o `paidUntil` da assinatura para o fim do período, **nunca o recua**; o pagamento guarda o `paidUntil` de antes dele. Sem assinatura: 404; fim antes do início: 400.
- **Só o pagamento mais recente da empresa pode ser excluído** (lançado por engano): a exclusão devolve o `paidUntil` de antes dele. Outro: 409.
- Sugestão do próximo pagamento: o período começa no dia seguinte ao `paidUntil` enquanto ele vale ou está na tolerância; durante o teste, no dia seguinte ao fim dele; senão, hoje. Dura um ciclo (mesmo dia N meses depois, menos um dia). O valor é o do ciclo com o desconto, se o período começa até `discountUntil`.
- Rotas (só SUPER_ADMIN): `GET /subscription-payments?month=AAAA-MM` (todas as empresas, pela data do pagamento, com total), `GET`/`POST /companies/:id/subscription/payments` (histórico e sugestão; registro) e `DELETE /companies/:id/subscription/payments/:paymentId`. Auditoria `SUBSCRIPTION_PAYMENT_CREATED` e `SUBSCRIPTION_PAYMENT_REMOVED` na empresa da plataforma.

## Painel da plataforma

- `GET /platform/dashboard` (só SUPER_ADMIN) junta, das empresas **ativas** (menos a da plataforma): a receita, as situações, o crescimento, o que precisa de atenção e o uso. As contas ficam numa função pura (`platform-dashboard.ts`).
- **MRR**: soma do equivalente mensal (valor do ciclo ÷ meses) das assinaturas ativas e em atraso, com o desconto enquanto vale (até `discountUntil`); também sem o desconto, para mostrar o custo das ofertas. ARR = MRR × 12. **Em atraso**: soma dos ciclos na tolerância.
- **Conversão do teste**: assinaturas com o teste já encerrado e, delas, as que têm `paidUntil`.
- **Atenção**: testes que terminam em até 7 dias, empresas em atraso (com o último dia antes do bloqueio), ativas que vencem em até 14 dias e empresas "paradas" (sem agendamento criado há 14 dias, menos as em somente leitura ou canceladas).
- **Crescimento**: empresas cadastradas e agendamentos **criados** por mês nos últimos 12 meses, no fuso de Brasília; **receita realizada**: soma dos pagamentos por mês (data do pagamento). **Uso**: por empresa, agendamentos criados nos últimos 30 dias, clientes e profissionais ativos e a data do último agendamento criado.

## Usuários e acesso

- Todo usuário pertence a uma empresa, que não pode ser alterada.
- SUPER_ADMIN cria usuários informando a empresa, que deve estar ativa.
- ADMIN cria usuários sempre na própria empresa; informar outra empresa responde 403.
- ADMIN gerencia apenas usuários da própria empresa e não enxerga contas SUPER_ADMIN. Usuários fora do alcance respondem 404.
- **Um único SUPER_ADMIN:** a API não cria nem promove ninguém a esse tipo, nem o próprio SUPER_ADMIN (403 "O tipo SUPER_ADMIN não pode ser atribuído pela API"); quem cria é o seed. Um índice único parcial no banco (`users_single_super_admin_key`) garante no máximo um ativo, mesmo com requisições simultâneas.
- Ninguém pode excluir a própria conta nem alterar o próprio tipo.
- O login é recusado para usuários excluídos e para usuários de empresas inativas, sempre com a mesma mensagem genérica de credenciais inválidas.
- Um usuário autenticado perde o acesso imediatamente quando é excluído ou quando sua empresa fica inativa.
- A exclusão é lógica (inativação): preenche o `deletedAt`. A listagem (`GET /users`) traz ativos e inativos e aceita o filtro opcional `name` (busca parcial, sem diferenciar maiúsculas; acentos contam), que respeita o que o usuário já enxerga; consultar, alterar, trocar a senha e excluir valem só para ativos (inativo responde 404).
- Um usuário inativado pode ser reativado por `PATCH /users/:id/restore` (limpa o `deletedAt`), pelos mesmos perfis e com o mesmo alcance da gestão de usuários. Reativar um usuário já ativo responde 409; se o e-mail dele estiver em uso por outro usuário ativo, também responde 409.
- Um usuário pode ser vinculado a uma pessoa ativa da mesma empresa, do tipo `PROFESSIONAL` ou `EMPLOYEE` (funcionário: recepção, secretaria). Só o vínculo com um **profissional** dá acesso às fichas de atendimento (ver Fichas de atendimento); o vínculo com funcionário identifica a função do usuário. O funcionário (`EMPLOYEE`) existe só como **cadastro** (contas a pagar e afins), sem login. Uma pessoa se liga a no máximo um usuário ativo.

## Profissional no app

- Usuário `PROFESSIONAL` exige `peopleId` de um **profissional** ativo da mesma empresa (funcionário não serve) e `phone` (10 ou 11 dígitos, DDD + número). O telefone é o login e é **único entre os usuários ativos** (409 "Já existe um usuário profissional com este telefone"; checagem explícita no service e índice único parcial no banco para a corrida). Os demais tipos não têm telefone de acesso, e sair do tipo apaga o telefone. Não conta no limite de administradores.
- Entra por `POST /auth/professional/login` (público, 5 tentativas por minuto por IP) com **telefone ou e-mail** (campo `login`; com `@` é e-mail do usuário PROFESSIONAL) e senha; credenciais inválidas, usuário excluído ou empresa inativa respondem a mesma mensagem genérica. O login do sistema web (`POST /auth/login`) recusa esse tipo com **403** ("Profissionais entram pelo aplicativo do Orari, não pelo sistema web."), só depois de a senha conferir: nenhum token é emitido.
- **Administrador que atua no app (2026-11-13):** o usuário **ADMIN vinculado a um profissional ativo** da mesma empresa (`peopleId`) entra no app e tem, **dentro do app**, os **mesmos acessos e telas do PROFESSIONAL** (Início, agenda, clientes e comissões), sempre só com os dados do profissional vinculado. Entra **só pelo e-mail** (o telefone de acesso é do usuário PROFESSIONAL) por `POST /auth/professional/login`, com a mesma resposta genérica; sem vínculo, ou com o profissional inativado, o login é recusado (401) e as rotas respondem 403 (`ProfessionalLinkService`). No **painel web** nada muda: o ADMIN continua entrando por `POST /auth/login`. As rotas do app aceitam `@Roles(PROFESSIONAL, ADMIN)`; o SUPER_ADMIN continua sem acesso. O vínculo ADMIN e profissional segue como é (conta no limite de profissionais, aparece na agenda).
- **Barreira que nega por padrão:** o `ProfessionalAppGuard` (global) bloqueia com 403 toda rota para o `PROFESSIONAL`, exceto as marcadas com `@ProfessionalApp()`: hoje só `GET /auth/me` e `PATCH /auth/me/password`. Um teste de cobertura fixa a lista exata, e o e2e confere o 403 nas demais. Rota nova para o app precisa ser marcada de propósito.
- Rotas liberadas ao profissional (as únicas): `GET /auth/me`, `PATCH /auth/me/password`, `GET /professional-app/agenda`, `GET /professional-app/home`, `GET /professional-app/clients`, `GET /professional-app/clients/:id` e as quatro rotas de comissões (`/professional-app/commissions`, `/commissions/summary`, `/commission-closings` e `/commission-closings/:id`); as oito últimas só do tipo PROFESSIONAL. O profissional da consulta vem sempre do vínculo do usuário; o parâmetro `professionalId` é recusado (400).
- Funcionalidade `professional-app` (só Visualiza; exige Agenda), liberada em todos os planos e empresas. O app mostra apenas a consulta, só dos clientes do próprio profissional; sem fichas de atendimento e sem status de pagamento.
- Troca a própria senha por `PATCH /auth/me/password` (senha atual + nova + confirmação); encerra as outras sessões.

## Senhas

- A senha deve ter entre 8 e 72 caracteres. No cadastro de usuário e na redefinição pelo ADMIN ou SUPER_ADMIN (`PATCH /users/:id/password`), a confirmação é **opcional** (se enviada, precisa ser igual): quem define a senha de outra pessoa a vê ao digitar (desde 2026-12-04). Na troca da própria senha e no "Esqueci minha senha", a confirmação continua obrigatória.
- A senha é armazenada apenas como hash (bcrypt) e nunca é retornada pela API.
- A senha não é alterada pela edição do usuário: SUPER_ADMIN ou ADMIN a redefinem por rota própria, sem precisar da senha atual, respeitando o alcance de cada um.
- Redefinir a senha encerra as sessões do usuário: os refresh tokens dele deixam de valer. O mesmo acontece ao inativar ou reativar o usuário.
- O login aceita até 5 tentativas por minuto do mesmo IP, e a renovação do token, até 20; acima disso, a API responde 429.
