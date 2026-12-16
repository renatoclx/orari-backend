import { PickType } from "@nestjs/swagger";
import { CreateAddressDto } from "../../address/dto/create-address.dto";

/**
 * Endereço da própria empresa, enviado junto com os dados dela. As mesmas
 * validações do endereço avulso; dono, tipo e "principal" ficam de fora porque
 * o servidor os define (é sempre o principal, do tipo MAIN, da empresa do token).
 */
export class CompanyAddressDto extends PickType(CreateAddressDto, [
  "cep",
  "street",
  "number",
  "neighborhood",
  "complement",
  "cityId",
] as const) {}
