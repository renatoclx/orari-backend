import { ConflictException } from "@nestjs/common";
import type {
  TermSignerRole,
  TermStatus,
} from "../../../generated/prisma/enums";

/** Textos da situação do termo, como aparecem nas telas. */
export const TERM_STATUS_LABELS: Record<TermStatus, string> = {
  AWAITING_BOTH: "Aguardando assinaturas",
  AWAITING_PROFESSIONAL: "Aguardando assinatura do profissional",
  AWAITING_CLIENT: "Aguardando assinatura do cliente",
  SIGNED: "Assinado",
  REVOKED: "Revogado",
  CANCELLED: "Cancelado",
};

/**
 * Situação depois de uma assinatura. As duas partes assinam em qualquer ordem;
 * qualquer outra combinação (já assinou, cancelado, revogado) é recusada.
 */
export function afterSignature(
  status: TermStatus,
  role: TermSignerRole,
): TermStatus {
  if (status === "AWAITING_BOTH") {
    return role === "PROFESSIONAL"
      ? "AWAITING_CLIENT"
      : "AWAITING_PROFESSIONAL";
  }
  if (status === "AWAITING_PROFESSIONAL" && role === "PROFESSIONAL") {
    return "SIGNED";
  }
  if (status === "AWAITING_CLIENT" && role === "CLIENT") return "SIGNED";
  throw new ConflictException("Este documento não aceita mais esta assinatura");
}

/** Só termo ainda sem as duas assinaturas pode ser cancelado. */
export function canCancel(status: TermStatus): boolean {
  return (
    status === "AWAITING_BOTH" ||
    status === "AWAITING_PROFESSIONAL" ||
    status === "AWAITING_CLIENT"
  );
}

/** Revogação vale só para termo já assinado (o documento em si não muda). */
export function canRevoke(status: TermStatus): boolean {
  return status === "SIGNED";
}
