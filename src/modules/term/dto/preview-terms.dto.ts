import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsObject,
  IsUUID,
  registerDecorator,
} from "class-validator";

export const MAX_TEMPLATES_PER_SEND = 10;
export const FIELD_VALUE_MAX = 200;

// Cada valor preenchido é texto de até 200 caracteres.
function IsFieldValues() {
  return (object: object, propertyName: string) => {
    registerDecorator({
      name: "isFieldValues",
      target: object.constructor,
      propertyName,
      validator: {
        validate: (value: unknown) =>
          typeof value === "object" &&
          value !== null &&
          Object.values(value).every(
            (item) =>
              typeof item === "string" && item.length <= FIELD_VALUE_MAX,
          ),
        defaultMessage: () =>
          `Cada valor deve ser texto de até ${FIELD_VALUE_MAX} caracteres`,
      },
    });
  };
}

// Empresa e usuário vêm do login; nada disso é informado no corpo.
export class PreviewTermsDto {
  @IsUUID()
  clientId!: string;

  @IsUUID()
  professionalId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_TEMPLATES_PER_SEND)
  @ArrayUnique()
  @IsUUID("all", { each: true })
  templateIds!: string[];

  // Chave = mergeKey do campo (tipo + rótulo normalizado).
  @IsObject()
  @IsFieldValues()
  fieldValues!: Record<string, string>;
}
