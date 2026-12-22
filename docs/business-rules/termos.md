# Documentos

> **Nome na tela:** "Documentos" (antes "Termos"). No código e na API (`terms`, `term-templates`), o nome técnico continua.

> Documentos que o cliente lê, consente e assina (termos de consentimento, recomendações, autorização de uso de imagem). Uso geral, só no plano Clinical. Desenho: `frontend/docs/superpowers/specs/2026-12-08-termos-e-assinatura-design.md`. Cobre modelos, envio, assinatura, PDF, avisos, apps, revogação e comprovante.

## Modelos de documento

- Pertencem à empresa; só o **ADMIN** cria, consulta e altera (`@Roles(ADMIN)` em todas as rotas `/term-templates`), com a funcionalidade **`term-templates`** liberada.
- Nome único na empresa, sem diferenciar acentos nem maiúsculas (409 "Já existe um modelo com este nome na empresa"). Modelo de outra empresa responde 404.
- **Sem exclusão:** o modelo é inativado (`isActive`); inativo não pode ser enviado, e os documentos já enviados continuam valendo.
- **Versões imutáveis** (`term_template_versions`): título, subtítulo, texto (`body`), campos (`fields`) e itens de marcar (`checkItems`) formam a versão. Na alteração, ou vêm todos juntos (o subtítulo é opcional e, ausente, fica vazio na nova versão) ou nenhum (400 "O conteúdo do documento é enviado completo (título, texto, campos e itens)"). Com o conteúdo, cria-se a versão vigente + 1; sem ele, só nome, descrição e situação mudam. Duas edições simultâneas: 409.
- Auditoria: `TERM_TEMPLATE_CREATED` e `TERM_TEMPLATE_UPDATED`, na mesma transação.

### Texto

- É o JSON do editor (ProseMirror). Nós aceitos: `doc`, `paragraph`, `heading` (níveis 2 e 3), `bulletList`, `orderedList` (`start` ≥ 1; `type` 1/a/A/i/I), `listItem`, `text` (marcas `bold` e `italic`), `hardBreak` e `placeholder` (`source`: `variable` ou `field`; `key`). Qualquer outro nó, marca ou atributo é recusado ("O texto do documento está em um formato inválido"); `attrs: {}` vazio é aceito.
- Até 100 000 caracteres de JSON ("grande demais") e 8 níveis de aninhamento (`doc` = 1). Texto sem letras nem etiquetas: "O texto do documento está vazio".
- **Variáveis** (lista fixa, preenchidas pelo sistema no envio): `client.name`, `client.document`, `client.birthDate`, `client.phone`, `client.email`, `client.address`, `company.name`, `company.document`, `company.phone`, `company.address`, `company.city`, `professional.name`, `professional.registration`, `date.today`, `date.todayLong`. Outra chave: "O texto usa um dado que não existe: …".

### Campos do atendimento e itens de marcar

- **Campos** (até 30): `key` (`^[a-z0-9_-]{1,40}$`), rótulo até 60, tipo `TEXT` ou `DATE`, obrigatório ou não. Preenchidos pelo profissional no envio.
  - Rótulo repetido, sem diferenciar acentos nem maiúsculas, é recusado (no envio, campos de mesmo rótulo se juntam).
  - Todo campo precisa aparecer no texto, e toda etiqueta de campo precisa de um campo existente.
  - Chave repetida: formato inválido.
- **Itens de marcar** (até 20): `key` no mesmo padrão e texto até 500. O cliente marca ou não ao assinar; a recusa não impede a assinatura. Chave repetida: formato inválido.

## Envio e assinatura

- O texto é congelado no envio. Situações pelas assinaturas: `AWAITING_BOTH`, `AWAITING_CLIENT`, `AWAITING_PROFESSIONAL` e `SIGNED`; depois, `REVOKED` ou `CANCELLED`.
- Formas de assinatura: `PANEL` ("Na plataforma"), `IN_PERSON` ("Presencialmente, neste aparelho") e `APP` ("Pelo app"). Estilo: `DRAWN` ou `TYPED`.
- **Identidade do cliente:** CPF e data de nascimento conferidos com o cadastro. Depois de 3 erros, trava por 15 minutos (429). As respostas trazem `reason` e `attemptsLeft`.
- **Profissional sem "Minha assinatura":** 400 "Cadastre sua assinatura antes de assinar".

## PDF

- Gerado em segundo plano (job `term.generate-pdf`) depois da última assinatura.
- Gravado cifrado, com o SHA-256 no banco. Nunca é gerado de novo.

## Avisos

- O job `term.notify` entra na fila dentro da transação do envio.
- **Cliente:** "Novo documento para assinar" (ClientMessage do tipo `TERM`, sem opção de desligar).
- **Profissional:** só se a assinatura dele ainda falta. Link `/app/termos/<id>`, ou `/termos/<id>` para ADMIN.

## Apps

- **Cliente:**
  - Rotas `/portal-account/terms`.
  - Acesso pela conta: as pessoas dela do tipo CLIENT, nos locais com `terms`; fora disso, 404.
  - Os documentos ficam acessíveis mesmo com o portal fechado.
- **Profissional:** rotas `/professional-app/terms`, só os documentos pendentes dele.
- **Assinatura guardada do cliente:**
  - A última assinatura usada no app fica cifrada em `ClientAccount.signatureImage` e `signatureStyle`.
  - `GET` e `DELETE /portal-account/terms/my-signature`.
  - Se guardar falhar, a assinatura do documento não é desfeita.

## Revogação e comprovante

- **Cliente:** revoga pelo app sem motivo (`revokedByClient`).
- **Painel:** registra a revogação com motivo, a pedido do cliente.
- O PDF assinado não muda.
- **Comprovante de revogação:**
  - PDF gerado na hora do download, sem arquivo guardado.
  - Traz as datas, quem revogou, o motivo e o código do PDF assinado.
  - Rotas: `/terms/:id/revocation-pdf` (painel) e `/portal-account/terms/:id/revocation-pdf` (app).
  - Documento que não está revogado: 409.
  - O download fica na auditoria como `TERM_PDF_DOWNLOADED`, com `document: REVOCATION_RECEIPT`.
- Auditoria do app: `userId` nulo e `clientAccountId` preenchido, exibido como "Cliente (pelo app)".

## Acesso e plano

- `term-templates` está em `CLINICAL_ONLY_KEYS` (só no modelo Clinical) e em `DEFAULT_OFF` (fora do modelo padrão de empresa nova). Nas empresas existentes, nasce desmarcada.

## Pessoas: registro profissional

- `People.professionalRegistration` (opcional, até 60 caracteres; `null` limpa), para profissional e funcionário: conselho e número (ex.: "Coren 228.054"). Alimenta a variável `professional.registration` e vai sob a assinatura do profissional.
