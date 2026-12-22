# Regras de negócio: Clube de Assinaturas

> Parte de [`business-rules/`](README.md). Só ADMIN, funcionalidade `club`. Independente de [Planos](planos.md): o clube dá créditos para usar quando quiser, sem horário fixo.

## Clubes

- A empresa cria quantos clubes quiser. O nome é único na empresa. Não há exclusão: o clube é inativado, e quem já assina continua.
- **Benefícios** (um ou mais): os serviços escolhidos ou todos, uma quantidade (1 a 99) ou à vontade, por semana (segunda a domingo) ou por mês da assinatura.
- **Dias da semana** em que o clube vale: ao menos um. Não há restrição de horário.
- **Preços**, sempre por mês: um mensal (sem prazo) e quantos adiantados quiser, de 2 a 24 meses, sem repetir o prazo.
- **Comissão**: percentual da comissão normal, de 0 a 100 (padrão 100).
- Serviço usado em clube ou assinatura não pode ser excluído, só inativado.

## Assinatura

- Um clube por cliente de cada vez. O começo é hoje ou uma data futura.
- A assinatura guarda uma **cópia** das regras (`ClubTerm`), com a data em que passam a valer. Mudar o clube não muda quem já assina.
- O mês renova no dia da entrada. Se o dia não existe no mês, vale o último dele, sem mudar os seguintes (31/01, 28/02, 31/03).
- O saldo não acumula. O crédito é descontado do período da **data do atendimento**, não do dia em que foi marcado.
- Ao assinar, podem passar para o clube os horários já marcados que ele cobre: avulsos, por acontecer e ainda sem cobrança.

### Mensal

- Cada mês gera uma mensalidade, que vence no primeiro dia dele. A geração não duplica.
- Situação, derivada da mensalidade em aberto (não é gravada): em atraso desde o dia seguinte ao vencimento; suspensa quando passam os dias de tolerância da empresa (padrão 5, de 0 a 30).
- Suspensa: não cobre horário novo nem gera mensalidade. O que já estava marcado continua no clube. A baixa reativa na hora.
- Se a baixa é de um dia depois do fim do mês, um mês novo começa **no dia do pagamento**, com a mensalidade dele. Vale a data do pagamento, não a do lançamento.
- Com 30 dias de suspensão, o painel sugere cancelar.

### Adiantado

- Um pagamento só, do prazo inteiro, sem vencimento. O prazo começa no dia do pagamento (ou na data combinada, se for depois). O saldo continua mensal.
- Um horário anterior ao começo de fato volta a ser cobrado à parte.
- Não renova sozinho: o painel avisa 15 dias antes e o clube termina na data.

## Reajuste

- Ao salvar o clube, `applyToCurrent` leva a mudança aos assinantes: no mensal, a partir do próximo mês. O adiantado não muda até o fim do prazo.
- Quem tem troca marcada para outro clube segue com ela. Se o clube deixou de vender o mensal, quem já assina mantém o preço.

## Troca

- **Na renovação**: vale a partir do próximo mês (ou do fim do prazo adiantado). Pode ser refeita até lá.
- **Na hora**: só no mensal, sem mensalidade em aberto e se o mês não começou no mesmo dia. Começa um mês novo, com a mensalidade cheia; a sobra do anterior se perde.
- As reservas são refeitas com as regras novas. As que ficam de fora voltam a ser cobradas à parte, e a prévia as mostra antes.

## Cancelamento

- **Mensal pago**: usa até o fim do mês, sem devolução. **Mensalidade em aberto**: encerra no dia; a vencida continua devida, e a que não venceu é cancelada.
- **Adiantado sem devolução**: usa até o fim do prazo. **Com devolução**: termina no fim do mês em andamento.
- Devolução sugerida: pago menos os meses já começados, ao preço do mensal na contratação (sem mensal, ao preço do próprio adiantado), nunca negativa. Ex.: 1.800 − 3 × 170 = 1.290. O administrador confirma ou muda, até o valor pago.
- A devolução entra em Contas a pagar já paga, na categoria "Devoluções".
- Os horários marcados depois do último dia voltam a ser cobrados à parte.

## Uso na agenda

- Só o agendamento avulso usa créditos: recorrência, pacote e turma, não.
- Uma única função decide a cobertura (`coverageOf`): situação da assinatura, dia da semana, serviço e saldo, sempre na **data do atendimento**. Serviço em mais de um benefício gasta primeiro o à vontade, depois o do próprio serviço e por último o de todos os serviços.
- Ao marcar, `club` diz a escolha:
  - vazio: usa o crédito se estiver coberto; senão, cobra à parte. É o que vale para o agendamento feito no app do cliente;
  - `USE`: usa o crédito; se não estiver mais coberto, 409 e nada é gravado;
  - `CHARGE`: cobra à parte;
  - `RELEASE` ("Liberar pelo clube"): só o ADMIN (403). Não gasta saldo e registra quem liberou.
- O servidor decide de novo ao gravar, com a assinatura travada: duas marcações juntas não passam do saldo.
- Mudar data, serviço ou cliente confere de novo. Sem escolha, o crédito que deixa de cobrir volta, e o atendimento passa a ser cobrado; o liberado continua liberado para o mesmo cliente. Só dá para trocar a escolha antes de iniciar.
- Agendamento que já tem cobrança não passa para o clube (409).
- Cancelar devolve o crédito. A **falta gasta**; o administrador pode devolver, uma vez só.
- Comissão: o percentual do clube, guardado ao marcar, sobre a comissão normal, inclusive a fixa (ver [financeiro.md](financeiro.md)). O liberado também gera; a falta, não.

## Visão geral

- **No período** (padrão: mês atual, no fuso da empresa): assinantes que começaram a usar, cancelamentos, valor recebido (sem descontar devoluções) e visitas, isto é, atendimentos concluídos pelo clube, inclusive os liberados. A média divide pelas assinaturas com algum mês dentro do período.
- **Hoje:** assinantes por situação e o que está a receber e em atraso, inclusive de quem já saiu devendo.
- **Quem está sumindo:** pode usar o clube, entrou há 30 dias ou mais, não foi atendido nos últimos 30 dias (nem fora do clube) e não tem horário marcado.
- **Uso por clube:** sempre os últimos 30 dias, sem seguir o período. Compara um mês pago de cada assinante (no adiantado, o preço por mês) com o que as visitas custariam pelo preço de hoje. Usar mais do que pagou não é prejuízo: o aviso só aparece quando as **comissões** passam do que foi pago.

## Clube no histórico do cliente

- Mostra a assinatura mais recente, aberta ou encerrada. A frequência soma todas as assinaturas do cliente.
- Intervalo médio: entre dias diferentes de visita. A falta conta mesmo quando não foi descontada.

## Pagamentos do clube

- São a quarta origem de [pagamento](pagamentos.md) e não podem ser excluídos.
- Cancelar uma mensalidade em Pagamentos a perdoa: o mês continua valendo. O adiantado só é cancelado pela assinatura.
- Atendimento do clube não gera cobrança própria nem aceita pagamento (409). Na comanda aparece sem valor.

## Rotas

| Rota                                                            | O que faz                                     |
| --------------------------------------------------------------- | --------------------------------------------- |
| `GET/POST /clubs`, `GET/PATCH /clubs/:id`                       | Clubes                                        |
| `GET/POST /club-subscriptions`, `GET .../:id`                   | Assinantes, com situação, saldo e mensalidade |
| `GET /club-subscriptions/eligible-appointments`                 | Horários que podem passar para o clube        |
| `POST /club-subscriptions/:id/change-preview` e `/change`       | Prévia (não grava) e troca de clube           |
| `GET .../:id/cancel-preview`, `POST .../:id/cancel`             | Prévia e cancelamento                         |
| `POST /club-subscriptions/appointments/:id/return-credit`       | Devolve o crédito de uma falta                |
| `GET /appointments/club-member?clientId=`                       | O clube do cliente (ou nulo)                  |
| `GET /appointments/club-coverage`                               | O clube cobre este serviço neste horário?     |
| `GET/PUT /club-settings`                                        | Dias de tolerância                            |
| `GET /club-overview`                                            | Números da Visão geral                        |
| `GET /club-overview/away`                                       | Quem está sumindo                             |
| `GET /club-subscriptions/client/:clientId`                      | Assinatura e frequência do cliente            |
| `GET /club-subscriptions/client/:clientId/visits` e `/payments` | Visitas e pagamentos do cliente               |

A baixa é a de sempre (`PATCH /payments/settle`).
