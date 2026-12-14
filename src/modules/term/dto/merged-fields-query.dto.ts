import { Transform } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsUUID,
} from "class-validator";
import { MAX_TEMPLATES_PER_SEND } from "./preview-terms.dto";

export class MergedFieldsQueryDto {
  // A query chega como "id1,id2"; vira lista antes de validar.
  @Transform(({ value }: { value: unknown }) =>
    typeof value === "string" ? value.split(",") : value,
  )
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_TEMPLATES_PER_SEND)
  @ArrayUnique()
  @IsUUID("all", { each: true })
  ids!: string[];
}
