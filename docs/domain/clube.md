# Domínio: Clube de Assinaturas

> Parte de [`domain/`](README.md). As regras estão em [business-rules/clube.md](../business-rules/clube.md).

- **Club**: o que a empresa oferece (nome, dias da semana, percentual da comissão, mostrar no app, ativo).
- **ClubBenefit** e **ClubBenefitService**: um benefício do clube e os serviços dele (nenhum quando vale para todos).
- **ClubPrice**: mensal (1 mês) ou adiantado (2 a 24 meses), com o valor por mês.
- **ClubSubscription**: a participação de um cliente. `startDate` é a entrada; `anchorDate`, a data que define o dia da renovação; `endDate`, o último dia, quando já se sabe; `endedAt`, o encerramento de fato. Só uma não encerrada por cliente.
- **ClubTerm**, **ClubTermBenefit** e **ClubTermBenefitService**: a cópia das regras na assinatura, valendo a partir de `validFrom`. No adiantado, `paymentId` é o pagamento do prazo.
- **ClubCycle**: um mês da assinatura e o pagamento dele (no adiantado, o mesmo em todos). Único por assinatura e início.
- **ClubUsage**: o crédito de um agendamento, com o benefício e o período em que conta, ou quem o liberou fora da regra.
- **ClubSettings**: a tolerância de atraso da empresa.
