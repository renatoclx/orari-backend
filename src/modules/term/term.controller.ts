import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Ip,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { UserType } from "../../../generated/prisma/enums";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import {
  Feature,
  FeatureAction,
} from "../../common/decorators/feature.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { FindTermsQueryDto } from "./dto/find-terms-query.dto";
import { PreviewTermsDto } from "./dto/preview-terms.dto";
import { SendTermsDto } from "./dto/send-terms.dto";
import { SignInPersonDto, VerifyIdentityDto } from "./dto/sign-in-person.dto";
import { TermReasonDto } from "./dto/term-reason.dto";
import { TermDocumentService } from "./term-document.service";
import { TermPdfService } from "./term-pdf.service";
import { TermSendService } from "./term-send.service";

// Termos enviados são do ADMIN (painel).
@ApiTags("Termos")
@ApiBearerAuth()
@Feature("terms")
@Roles(UserType.ADMIN)
@Controller("terms")
export class TermController {
  constructor(
    private readonly sendService: TermSendService,
    private readonly documentService: TermDocumentService,
    private readonly pdfService: TermPdfService,
  ) {}

  // Prévia do texto preenchido; POST, mas só lê (por isso a ação é "create" explícita).
  @Post("preview")
  @FeatureAction("create")
  preview(
    @Body() dto: PreviewTermsDto,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.sendService.preview(dto, currentUser);
  }

  @Post()
  send(
    @Body() dto: SendTermsDto,
    @CurrentUser() currentUser: AuthenticatedUser,
    @Ip() ip: string,
    @Headers("user-agent") userAgent?: string,
  ) {
    return this.sendService.send(dto, currentUser, ip, userAgent);
  }

  @Get()
  findAll(
    @Query() query: FindTermsQueryDto,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.documentService.findAll(query, currentUser);
  }

  // Documento com dado de saúde: sem cache; nome genérico (sem dado pessoal).
  @Get(":id/pdf")
  @Header("Cache-Control", "no-store")
  async pdf(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() currentUser: AuthenticatedUser,
    @Ip() ip: string,
  ) {
    const pdf = await this.pdfService.download(id, currentUser, ip);
    return new StreamableFile(pdf, {
      type: "application/pdf",
      disposition: 'inline; filename="documento.pdf"',
    });
  }

  // Comprovante de revogação, gerado na hora; mesma feature/ação do PDF assinado.
  @Get(":id/revocation-pdf")
  @Header("Cache-Control", "no-store")
  async revocationPdf(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() currentUser: AuthenticatedUser,
    @Ip() ip: string,
  ) {
    const pdf = await this.pdfService.downloadRevocation(id, currentUser, ip);
    return new StreamableFile(pdf, {
      type: "application/pdf",
      disposition: 'inline; filename="comprovante-revogacao.pdf"',
    });
  }

  // Gerar o PDF de novo depois de a tarefa desistir: mexe no termo, por isso "Edita".
  @Post(":id/pdf/retry")
  @HttpCode(200)
  @FeatureAction("edit")
  retryPdf(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.documentService.retryPdf(id, currentUser);
  }

  @Get(":id")
  findOne(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.documentService.findOne(id, currentUser);
  }

  // Assinar é "Edita" (o verbo POST diria "Cria").
  @Post(":id/sign-professional")
  @HttpCode(200)
  @FeatureAction("edit")
  signAsProfessional(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() currentUser: AuthenticatedUser,
    @Ip() ip: string,
    @Headers("user-agent") userAgent?: string,
  ) {
    return this.documentService.signAsProfessional(
      id,
      currentUser,
      ip,
      userAgent,
    );
  }

  // Passo "Confirme seus dados": mesma permissão da assinatura presencial. Rota
  // própria (sufixo fixo), sem colisão com GET/POST :id.
  @Post(":id/verify-identity")
  @HttpCode(200)
  @FeatureAction("edit")
  verifyIdentity(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: VerifyIdentityDto,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.documentService.verifyIdentity(id, dto, currentUser);
  }

  @Post(":id/sign-in-person")
  @HttpCode(200)
  @FeatureAction("edit")
  signInPerson(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: SignInPersonDto,
    @CurrentUser() currentUser: AuthenticatedUser,
    @Ip() ip: string,
    @Headers("user-agent") userAgent?: string,
  ) {
    return this.documentService.signInPerson(
      id,
      dto,
      currentUser,
      ip,
      userAgent,
    );
  }

  // Cancelar e revogar são "Exclui/Inativa".
  @Post(":id/cancel")
  @HttpCode(200)
  @FeatureAction("remove")
  cancel(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: TermReasonDto,
    @CurrentUser() currentUser: AuthenticatedUser,
    @Ip() ip: string,
  ) {
    return this.documentService.cancel(id, dto.reason, currentUser, ip);
  }

  @Post(":id/revoke")
  @HttpCode(200)
  @FeatureAction("remove")
  revoke(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: TermReasonDto,
    @CurrentUser() currentUser: AuthenticatedUser,
    @Ip() ip: string,
  ) {
    return this.documentService.revoke(id, dto.reason, currentUser, ip);
  }
}
