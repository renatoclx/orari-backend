import { ForbiddenException, Injectable } from "@nestjs/common";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { PeopleType } from "../../../generated/prisma/enums";
import { PrismaService } from "../../prisma/prisma.service";
import { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import { validateSignatureImage } from "./term-signature-image";

/**
 * "Minha assinatura": a assinatura desenhada do profissional, guardada cifrada
 * no cadastro dele e usada ao assinar termos pelo painel.
 */
@Injectable()
export class MySignatureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cryptoService: AnamnesisCryptoService,
  ) {}

  async get(user: AuthenticatedUser): Promise<{ image: string | null }> {
    const peopleId = await this.professionalOf(user);
    const person = await this.prisma.people.findUnique({
      where: { id: peopleId },
      select: { signatureImage: true },
    });
    return {
      image: person?.signatureImage
        ? this.cryptoService.decrypt(person.signatureImage)
        : null,
    };
  }

  async save(user: AuthenticatedUser, image: string): Promise<void> {
    const peopleId = await this.professionalOf(user);
    validateSignatureImage(image);
    await this.prisma.people.update({
      where: { id: peopleId },
      data: { signatureImage: this.cryptoService.encrypt(image) },
    });
  }

  // A assinatura pertence ao profissional que o usuário representa; vínculo com
  // outro tipo de pessoa não dá assinatura (ela sairia no termo como profissional).
  private async professionalOf(user: AuthenticatedUser): Promise<string> {
    const account = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { peopleId: true, people: { select: { type: true } } },
    });
    if (
      !account?.peopleId ||
      account.people?.type !== PeopleType.PROFESSIONAL
    ) {
      throw new ForbiddenException("Só quem é profissional tem assinatura");
    }
    return account.peopleId;
  }
}
