import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import type { TermSignatureStyleValue } from "./dto/term-signature-style";

/**
 * Assinatura guardada do cliente do app: a última que ele usou ao assinar,
 * cifrada na conta (vale em todos os locais dele). O app a oferece como "Usar
 * a mesma assinatura" e o cliente pode apagá-la.
 */
@Injectable()
export class ClientSignatureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cryptoService: AnamnesisCryptoService,
  ) {}

  async get(accountId: string): Promise<{
    image: string | null;
    style: TermSignatureStyleValue | null;
  }> {
    const account = await this.prisma.clientAccount.findUnique({
      where: { id: accountId },
      select: { signatureImage: true, signatureStyle: true },
    });
    if (!account?.signatureImage) return { image: null, style: null };
    return {
      image: this.cryptoService.decrypt(account.signatureImage),
      style: account.signatureStyle ?? "DRAWN",
    };
  }

  // Chamado depois de o termo ser assinado: a imagem já passou pela validação
  // da assinatura (formato e tamanho), então aqui só cifra e grava.
  async remember(
    accountId: string,
    image: string,
    style: TermSignatureStyleValue = "DRAWN",
  ): Promise<void> {
    await this.prisma.clientAccount.update({
      where: { id: accountId },
      data: {
        signatureImage: this.cryptoService.encrypt(image),
        signatureStyle: style,
      },
    });
  }

  async remove(accountId: string): Promise<void> {
    await this.prisma.clientAccount.update({
      where: { id: accountId },
      data: { signatureImage: null, signatureStyle: null },
    });
  }
}
