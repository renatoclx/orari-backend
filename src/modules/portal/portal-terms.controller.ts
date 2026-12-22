import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Ip,
  Param,
  ParseUUIDPipe,
  Post,
  StreamableFile,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { Public } from "../../common/decorators/public.decorator";
import {
  SignInPersonDto,
  VerifyIdentityDto,
} from "../term/dto/sign-in-person.dto";
import { ClientSignatureService } from "../term/client-signature.service";
import { TermClientAppService } from "../term/term-client-app.service";
import { CurrentAccount } from "./current-account.decorator";
import { PortalAuthGuard } from "./portal-auth.guard";
import type { PortalAccount } from "./portal-auth.service";

// Termos da conta do cliente em todos os locais (só os de locais com `terms`).
@ApiTags("Portal do cliente")
@Public()
@ApiBearerAuth()
@UseGuards(PortalAuthGuard)
@Controller("portal-account/terms")
export class PortalTermsController {
  constructor(
    private readonly terms: TermClientAppService,
    private readonly signature: ClientSignatureService,
  ) {}

  @Get()
  @ApiOperation({
    summary: "Termos da conta: para assinar e já assinados",
    description:
      "`toSign` (AWAITING_BOTH, AWAITING_CLIENT) e `signed` (AWAITING_PROFESSIONAL, SIGNED, REVOKED), do envio mais recente ao mais antigo. Cancelados não aparecem.",
  })
  list(@CurrentAccount() account: PortalAccount) {
    return this.terms.list(account.accountId);
  }

  // Assinatura guardada da conta (a última usada no app). Antes de :id para
  // não ser lida como id. Dado pessoal: sem cache.
  @Get("my-signature")
  @Header("Cache-Control", "no-store")
  @ApiOperation({
    summary: "Assinatura guardada da conta ({ image, style }, nulos se não há)",
  })
  mySignature(@CurrentAccount() account: PortalAccount) {
    return this.signature.get(account.accountId);
  }

  @Delete("my-signature")
  @HttpCode(204)
  @ApiOperation({ summary: "Apaga a assinatura guardada da conta" })
  async removeMySignature(@CurrentAccount() account: PortalAccount) {
    await this.signature.remove(account.accountId);
  }

  // Documento com dado de saúde: sem cache; nome genérico. Antes de :id para
  // não ser lida como id (o pipe de UUID também a recusaria).
  @Get(":id/pdf")
  @Header("Cache-Control", "no-store")
  @ApiOperation({
    summary: "PDF do termo assinado (409 se ainda não está pronto)",
  })
  async pdf(
    @CurrentAccount() account: PortalAccount,
    @Param("id", ParseUUIDPipe) id: string,
    @Ip() ip: string,
  ) {
    const pdf = await this.terms.pdf(account.accountId, id, ip);
    return new StreamableFile(pdf, {
      type: "application/pdf",
      disposition: 'inline; filename="documento.pdf"',
    });
  }

  // Comprovante de revogação (gerado na hora); também antes de :id.
  @Get(":id/revocation-pdf")
  @Header("Cache-Control", "no-store")
  @ApiOperation({
    summary:
      "Comprovante de revogação em PDF (409 se o termo não foi revogado)",
  })
  async revocationPdf(
    @CurrentAccount() account: PortalAccount,
    @Param("id", ParseUUIDPipe) id: string,
    @Ip() ip: string,
  ) {
    const pdf = await this.terms.revocationPdf(account.accountId, id, ip);
    return new StreamableFile(pdf, {
      type: "application/pdf",
      disposition: 'inline; filename="comprovante-revogacao.pdf"',
    });
  }

  @Get(":id")
  @ApiOperation({ summary: "Detalhe do termo (outra conta ou sem terms: 404)" })
  findOne(
    @CurrentAccount() account: PortalAccount,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.terms.findOne(account.accountId, id);
  }

  @Post(":id/verify-identity")
  @HttpCode(200)
  @ApiOperation({
    summary: "Confere CPF e nascimento antes de assinar (não assina)",
  })
  verifyIdentity(
    @CurrentAccount() account: PortalAccount,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: VerifyIdentityDto,
  ) {
    return this.terms.verifyIdentity(account.accountId, id, dto);
  }

  @Post(":id/sign")
  @HttpCode(200)
  @ApiOperation({ summary: "Assina o termo pelo app (método APP)" })
  sign(
    @CurrentAccount() account: PortalAccount,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: SignInPersonDto,
    @Ip() ip: string,
    @Headers("user-agent") userAgent?: string,
  ) {
    return this.terms.sign(account.accountId, id, dto, ip, userAgent);
  }

  @Post(":id/revoke")
  @HttpCode(200)
  @ApiOperation({
    summary: "Revoga um termo assinado (sem corpo; 409 se não está assinado)",
  })
  revoke(
    @CurrentAccount() account: PortalAccount,
    @Param("id", ParseUUIDPipe) id: string,
    @Ip() ip: string,
  ) {
    return this.terms.revoke(account.accountId, id, ip);
  }
}
