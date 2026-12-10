# Termos

> Documentos que o cliente lê, consente e assina (termos de consentimento, recomendações, autorização de uso de imagem). Uso geral, só no plano Clinical. Desenho: `frontend/docs/superpowers/specs/2026-12-08-termos-e-assinatura-design.md`. Este documento cobre os **modelos de termo** (implementados); envio, assinatura, PDF e revogação entram com os próximos planos.

## Modelos de termo

- Pertencem à empresa; só o **ADMIN** cria, consulta e altera (`@Roles(ADMIN)` em todas as rotas `/term-templates`), com a funcionalidade **`term-templates`** liberada.
- Nome único na empresa, sem diferenciar acentos nem maiúsculas (409 "Já existe um modelo com este nome na empresa"). Modelo de outra empresa responde 404.
- **Sem exclusão:** o modelo é inativado (`isActive`); inativo não pode ser enviado, e os termos já enviados continuam valendo.
- **Versões imutáveis** (`term_template_versions`): título, subtítulo, texto (`body`), campos (`fields`) e itens de marcar (`checkItems`) formam a versão. Na alteração, ou vêm todos juntos (o subtítulo é opcional e, ausente, fica vazio na nova versão) ou nenhum (400 "O conteúdo do termo é enviado completo (título, texto, campos e itens)"). Com o conteúdo, cria-se a versão vigente + 1; sem ele, só nome, descrição e situação mudam. Duas edições simultâneas: 409.
- Auditoria: `TERM_TEMPLATE_CREATED` e `TERM_TEMPLATE_UPDATED`, na mesma transação.

### Texto

- É o JSON do editor (ProseMirror). Nós aceitos: `doc`, `paragraph`, `heading` (níveis 2 e 3), `bulletList`, `orderedList` (`start` ≥ 1; `type` 1/a/A/i/I), `listItem`, `text` (marcas `bold` e `italic`), `hardBreak` e `placeholder` (`source`: `variable` ou `field`; `key`). Qualquer outro nó, marca ou atributo é recusado ("O texto do termo está em um formato inválido"); `attrs: {}` vazio é aceito.
- Até 100 000 caracteres de JSON ("grande demais") e 8 níveis de aninhamento (`doc` = 1). Texto sem letras nem etiquetas: "O texto do termo está vazio".
- **Variáveis** (lista fixa, preenchidas pelo sistema no envio): `client.name`, `client.document`, `client.birthDate`, `client.phone`, `client.email`, `client.address`, `company.name`, `company.document`, `company.phone`, `company.address`, `company.city`, `professional.name`, `professional.registration`, `date.today`, `date.todayLong`. Outra chave: "O texto usa um dado que não existe: …".

### Campos do atendimento e itens de marcar

- **Campos** (até 30): `key` (`^[a-z0-9_-]{1,40}$`), rótulo até 60, tipo `TEXT` ou `DATE`, obrigatório ou não. Preenchidos pelo profissional no envio.
  - Rótulo repetido, sem diferenciar acentos nem maiúsculas, é recusado (no envio, campos de mesmo rótulo se juntam).
  - Todo campo precisa aparecer no texto, e toda etiqueta de campo precisa de um campo existente.
  - Chave repetida: formato inválido.
- **Itens de marcar** (até 20): `key` no mesmo padrão e texto até 500. O cliente marca ou não ao assinar; a recusa não impede a assinatura. Chave repetida: formato inválido.

## Acesso e plano

- `term-templates` está em `CLINICAL_ONLY_KEYS` (só no modelo Clinical) e em `DEFAULT_OFF` (fora do modelo padrão de empresa nova). Nas empresas existentes, nasce desmarcada.

## Pessoas: registro profissional

- `People.professionalRegistration` (opcional, até 60 caracteres; `null` limpa), para profissional e funcionário: conselho e número (ex.: "Coren 228.054"). Alimenta a variável `professional.registration` e vai sob a assinatura do profissional.
