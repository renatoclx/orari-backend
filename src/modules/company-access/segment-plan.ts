import type {
  CompanySegment,
  SubscriptionPlan,
} from "../../../generated/prisma/enums";

/**
 * O segmento da empresa define a oferta (docs/business-rules/empresa-e-acesso.md,
 * "Segmentos"). O plano é só interno, até ser removido: sempre sai daqui, nunca
 * do que a tela envia. Barber e Salon têm os mesmos recursos e preço.
 */
const PLAN_OF_SEGMENT: Record<CompanySegment, SubscriptionPlan> = {
  ESSENTIAL: "ESSENTIAL",
  BARBER: "PLUS",
  SALON: "PLUS",
  CLINICAL: "CLINICAL",
};

export function planOfSegment(segment: CompanySegment): SubscriptionPlan {
  return PLAN_OF_SEGMENT[segment];
}
