import { IsIn, IsOptional } from "class-validator";
import type { ImageVariant } from "../anamnesis-image-storage.service";

export class FindAnamnesisImageQueryDto {
  /** full: a foto inteira; thumb: a miniatura quadrada (galeria e PDF). */
  @IsOptional()
  @IsIn(["full", "thumb"])
  variant: ImageVariant = "full";
}
