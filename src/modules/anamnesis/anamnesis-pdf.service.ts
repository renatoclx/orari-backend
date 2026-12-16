import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { Injectable } from "@nestjs/common";
// O pdfmake exporta uma instância (module.exports); só o `import =` a mantém inteira.
// eslint-disable-next-line @typescript-eslint/no-require-imports
import pdfmake = require("pdfmake");
import { Prisma } from "../../../generated/prisma/client";
import { AuditAction } from "../../../generated/prisma/enums";
import { companyLogoDataUrl } from "../../common/pdf/company-logo";
import { configurePdfFonts } from "../../common/pdf/pdf-fonts";
import { detectImageExtension } from "../../common/storage/image-type";
import { LocalFileStorage } from "../../common/storage/local-file-storage.service";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { PrismaService } from "../../prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import { PeopleService } from "../people/people.service";
import {
  ageInYears,
  formatAddress,
  formatDocument,
  formatPhone,
} from "./anamnesis-pdf-format";
import { buildAnamnesisPdf, PdfParty } from "./anamnesis-pdf-document";
import { AnamnesisImageStorage } from "./anamnesis-image-storage.service";
import { AnamnesisService, AnamnesisView } from "./anamnesis.service";
import type { ImageAnswer } from "./image-answer-rules";

const AUDIT_ANAMNESIS = "ANAMNESIS";

const IMAGE_MIME = { jpg: "image/jpeg", png: "image/png" } as const;

// Imagem do rosto do mapa de aplicação (assets/anamnesis), lida uma vez e
// guardada em memória: é fixa, igual para todas as clínicas.
const APPLICATION_MAP_IMAGE_PATH = resolve(
  process.cwd(),
  "assets",
  "anamnesis",
  "mapa-rosto.jpg",
);
let applicationMapImage: Promise<string> | null = null;
const loadApplicationMapImage = () =>
  (applicationMapImage ??= readFile(APPLICATION_MAP_IMAGE_PATH).then(
    (content) => `data:image/jpeg;base64,${content.toString("base64")}`,
  ));

// Contato e endereço principais da clínica, sem soft-deleted.
const companyArgs = {
  select: {
    corporateReason: true,
    fantasyName: true,
    document: true,
    timezone: true,
    logoUrl: true,
    contacts: {
      where: { isPrincipal: true, deletedAt: null },
      select: { phone: true, email: true },
      take: 1,
    },
    addresses: {
      where: { isPrincipal: true, deletedAt: null },
      select: {
        cep: true,
        street: true,
        number: true,
        complement: true,
        neighborhood: true,
        city: {
          select: { name: true, state: { select: { acronym: true } } },
        },
      },
      take: 1,
    },
  },
} satisfies Prisma.CompanyDefaultArgs;

type CompanyForPdf = Prisma.CompanyGetPayload<typeof companyArgs>;
type ClientForPdf = Awaited<ReturnType<PeopleService["findDetail"]>>;

/**
 * PDF da ficha de anamnese, gerado no servidor (a impressão é do frontend). Tem
 * o mesmo acesso da leitura da ficha e deixa o próprio registro de auditoria:
 * se ele falhar, o arquivo não é entregue.
 */
@Injectable()
export class AnamnesisPdfService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly anamnesisService: AnamnesisService,
    private readonly peopleService: PeopleService,
    private readonly auditService: AuditService,
    private readonly storage: LocalFileStorage,
    private readonly imageStorage: AnamnesisImageStorage,
  ) {
    configurePdfFonts();
  }

  async generate(
    id: string,
    { includeHistory }: { includeHistory: boolean },
    currentUser: AuthenticatedUser,
    ip?: string,
  ): Promise<Buffer> {
    const { companyId } = currentUser;
    // A ficha (com o controle de acesso) é montada sem auditar a leitura: o PDF
    // registra a própria ação.
    const view = await this.anamnesisService.getView(id, currentUser);

    const [company, client] = await Promise.all([
      this.prisma.company.findUniqueOrThrow({
        where: { id: companyId },
        ...companyArgs,
      }),
      // Cliente inativo também tem a ficha impressa.
      this.peopleService.findDetail(view.client.id, companyId),
    ]);

    const issuedAt = new Date();
    const definition = buildAnamnesisPdf({
      view,
      issuedAt,
      timeZone: company.timezone,
      includeHistory,
      clinic: this.clinicParty(company),
      clinicLogo: await companyLogoDataUrl(company.logoUrl, this.storage),
      // Só lê a imagem do mapa quando a ficha tem essa pergunta.
      applicationMapImage: view.version.questions.some(
        (question) => question.type === "APPLICATION_MAP",
      )
        ? await loadApplicationMapImage()
        : null,
      answerImages: await this.answerThumbs(view),
      client: this.clientParty(client, issuedAt, company.timezone),
    });
    const pdf = await pdfmake.createPdf(definition).getBuffer();

    await this.auditService.record({
      companyId,
      userId: currentUser.id,
      action: AuditAction.ANAMNESIS_PDF_GENERATED,
      entityType: AUDIT_ANAMNESIS,
      entityId: id,
      clientId: view.client.id,
      ip,
    });

    return pdf;
  }

  /**
   * Miniaturas das fotos citadas nas respostas (já sem as removidas), como
   * data URL. Só lê arquivos quando a ficha tem pergunta do tipo Imagem; foto
   * cujo arquivo sumiu fica de fora, sem impedir o PDF.
   */
  private async answerThumbs(
    view: AnamnesisView,
  ): Promise<Map<string, string>> {
    const imageQuestions = new Set(
      view.version.questions
        .filter((question) => question.type === "IMAGE")
        .map((question) => question.id),
    );
    const thumbs = new Map<string, string>();
    if (imageQuestions.size === 0) return thumbs;

    const ids = new Set(
      view.entries.flatMap((entry) =>
        entry.answers
          .filter((answer) => imageQuestions.has(answer.questionId))
          .flatMap((answer) => (answer.value as ImageAnswer).images)
          .map((image) => image.id),
      ),
    );
    await Promise.all(
      [...ids].map(async (id) => {
        const content = await this.imageStorage.read(id, "thumb");
        const extension = content && detectImageExtension(content);
        if (content && extension) {
          thumbs.set(
            id,
            `data:${IMAGE_MIME[extension]};base64,${content.toString("base64")}`,
          );
        }
      }),
    );
    return thumbs;
  }

  private clinicParty(company: CompanyForPdf): PdfParty {
    const [contact] = company.contacts;
    const [address] = company.addresses;

    return {
      name: company.fantasyName ?? company.corporateReason,
      details: [
        ["Razão social", company.corporateReason],
        ["CPF/CNPJ", formatDocument(company.document)],
        ["Telefone", contact?.phone && formatPhone(contact.phone)],
        ["E-mail", contact?.email],
        ["Endereço", address && formatAddress(address)],
      ],
    };
  }

  private clientParty(
    client: ClientForPdf,
    now: Date,
    timeZone: string,
  ): PdfParty {
    const age = ageInYears(client.birthDate, now, timeZone);

    return {
      name: client.name,
      details: [
        ["Nome", client.name],
        ["Idade", age === null ? null : `${age} anos`],
        ["CPF", client.document && formatDocument(client.document)],
        [
          "Telefone",
          client.principalContact?.phone &&
            formatPhone(client.principalContact.phone),
        ],
        [
          "Endereço",
          client.principalAddress && formatAddress(client.principalAddress),
        ],
      ],
    };
  }
}
