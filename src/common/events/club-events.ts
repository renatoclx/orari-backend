/**
 * Anúncio de que um pagamento do clube mudou (baixa, baixa desfeita ou
 * cancelamento). O módulo de pagamentos só anuncia, depois de gravar; o do
 * clube escuta e atualiza a assinatura, sem que os módulos dependam um do outro.
 */
export const CLUB_EVENTS = {
  paymentChanged: "club.payment-changed",
} as const;

export interface ClubPaymentChangedEvent {
  subscriptionIds: string[];
}
