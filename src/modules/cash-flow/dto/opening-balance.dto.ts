import { Type } from "class-transformer";
import { IsNumber, Matches, Max, Min } from "class-validator";

// Saldo inicial do fluxo de caixa: valor (pode ser negativo, conta no vermelho)
// e o dia em que ele vale (o dinheiro no começo desse dia; hoje ou antes).
export class OpeningBalanceDto {
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: "Informe o valor com até duas casas decimais" },
  )
  @Min(-9999999999.99, { message: "Valor fora do limite" })
  @Max(9999999999.99, { message: "Valor fora do limite" })
  amount!: number;

  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: "Informe a data no formato AAAA-MM-DD",
  })
  startDate!: string;
}
