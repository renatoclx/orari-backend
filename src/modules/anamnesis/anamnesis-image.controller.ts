import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Ip,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
  UploadedFiles,
  UseInterceptors,
} from "@nestjs/common";
import { FileFieldsInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from "@nestjs/swagger";
import { UserType } from "../../../generated/prisma/enums";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Feature } from "../../common/decorators/feature.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { AnamnesisImageService } from "./anamnesis-image.service";
import { FindAnamnesisImageQueryDto } from "./dto/find-anamnesis-image-query.dto";
import { RemoveAnamnesisImageDto } from "./dto/remove-anamnesis-image.dto";
import { UploadAnamnesisImageDto } from "./dto/upload-anamnesis-image.dto";

type UploadedImages = {
  image?: Express.Multer.File[];
  thumb?: Express.Multer.File[];
};

// Fotos das perguntas do tipo Imagem. Os arquivos ficam cifrados e só saem
// por aqui, com a sessão; nunca pela pasta pública /uploads.
@ApiTags("Anamnese")
@ApiBearerAuth()
@Feature("anamnesis")
@Controller("anamnesis/images")
export class AnamnesisImageController {
  constructor(private readonly imageService: AnamnesisImageService) {}

  // Enviada antes de gravar a ficha: a foto reduzida e a miniatura quadrada.
  @Post()
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: "image", maxCount: 1 },
        { name: "thumb", maxCount: 1 },
      ],
      { limits: { fileSize: 5 * 1024 * 1024 } },
    ),
  )
  @ApiConsumes("multipart/form-data")
  @ApiBody({
    schema: {
      type: "object",
      required: ["clientId", "image", "thumb"],
      properties: {
        clientId: { type: "string", format: "uuid" },
        image: { type: "string", format: "binary" },
        thumb: { type: "string", format: "binary" },
      },
    },
  })
  upload(
    @Body() dto: UploadAnamnesisImageDto,
    @UploadedFiles() files: UploadedImages | undefined,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    const image = files?.image?.[0];
    const thumb = files?.thumb?.[0];
    if (!image || !thumb) {
      throw new BadRequestException("Envie a foto nos campos image e thumb");
    }
    return this.imageService.upload(
      currentUser,
      dto.clientId,
      image.buffer,
      thumb.buffer,
    );
  }

  @Get(":id")
  // Dado de saúde: só no navegador de quem abriu, por pouco tempo.
  @Header("Cache-Control", "private, max-age=300")
  async read(
    @Param("id", ParseUUIDPipe) id: string,
    @Query() query: FindAnamnesisImageQueryDto,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    const { bytes, contentType } = await this.imageService.read(
      currentUser,
      id,
      query.variant,
    );
    return new StreamableFile(bytes, { type: contentType });
  }

  // Só o ADMIN remove, com motivo (fica na auditoria).
  @Roles(UserType.ADMIN)
  @Delete(":id")
  @HttpCode(204)
  remove(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: RemoveAnamnesisImageDto,
    @CurrentUser() currentUser: AuthenticatedUser,
    @Ip() ip: string,
  ) {
    return this.imageService.remove(currentUser, id, dto.reason, ip);
  }
}
