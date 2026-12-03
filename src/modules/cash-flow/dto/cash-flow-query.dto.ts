import { IsIn, IsOptional, Matches } from "class-validator";
import type { CashFlowView } from "../cash-flow-summary";

// Visão (um período por dia ou por mês) e o mês de referência, AAAA-MM no fuso
// da empresa. Sem eles: por dia, no mês atual.
export class CashFlowQueryDto {
  @IsOptional()
  @IsIn(["day", "month"], { message: "Visão inválida (use day ou month)" })
  view?: CashFlowView;

  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, {
    message: "Informe o mês no formato AAAA-MM",
  })
  month?: string;
}
