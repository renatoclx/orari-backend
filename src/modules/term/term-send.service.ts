import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { Prisma } from "../../../generated/prisma/client";
import { AuditAction, PeopleType } from "../../../generated/prisma/enums";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { JOB_QUEUE } from "../../common/jobs/job-queue";
import type { JobQueue } from "../../common/jobs/job-queue";
import { PrismaService } from "../../prisma/prisma.service";
import { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import { formatAddress } from "../anamnesis/anamnesis-pdf-format";
import { AuditService } from "../audit/audit.service";
import { CompanyAccessService } from "../company-access/company-access.service";
import { PeopleService } from "../people/people.service";
import { PreviewTermsDto } from "./dto/preview-terms.dto";
import { SendTermsDto } from "./dto/send-terms.dto";
import type { TermDoc } from "./term-content-rules";
import type { MergedField, TermField } from "./term-fill";
import {
  fillTermDoc,
  mergeFields,
  mergeKeyOf,
  missingVariables,
  resolveVariables,
} from "./term-fill";
import { TermSignService } from "./term-sign.service";
import {
  TERM_VARIABLE_KEYS,
  TERM_VARIABLE_LABELS,
  type TermVariableKey,
} from "./term-variables";

type CheckItem = { key: string; label: string };
type FrozenField = {
  mergeKey: string;
  label: string;
  type: "TEXT" | "DATE";
  value: string;
};

/** Um termo pronto para enviar: texto já preenchido e o que será congelado. */
type PreparedTerm = {
  templateId: string;
  templateVersionId: string;
  title: string;
  subtitle: string | null;
  body: TermDoc;
  checkItems: CheckItem[];
  // Só os campos deste modelo: o documento não carrega os dos outros do lote.
  fields: FrozenField[];
};

type Prepared = {
  terms: PreparedTerm[];
  client: { name: string; document: string; birthDate: string };
  professional: { name: string; registration: string | null };
  // O cadastro do cliente está ligado a uma conta do app.
  clientHasApp: boolean;
};

const NOT_FOUND_TEMPLATE = "Modelo de documento não encontrado";

// Contato e endereço principais da empresa (para as variáveis do texto).
const companyArgs = {
  select: {
    corporateReason: true,
    fantasyName: true,
    document: true,
    timezone: true,
    contacts: {
      where: { isPrincipal: true, deletedAt: null },
      select: { phone: true },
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
        city: { select: { name: true, state: { select: { acronym: true } } } },
      },
      take: 1,
    },
  },
} satisfies Prisma.CompanyDefaultArgs;

/** "aaaa-mm-dd" que existe no calendário (31/02 não vale). */
function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/**
 * Envio de termos: monta (prévia) e grava (envio) os termos de um cliente em
 * nome de um profissional. No envio, texto, campos e dados do cliente ficam
 * congelados e cifrados no documento; nada é relido do modelo ou do cadastro.
 */
@Injectable()
export class TermSendService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly peopleService: PeopleService,
    private readonly auditService: AuditService,
    private readonly cryptoService: AnamnesisCryptoService,
    private readonly signService: TermSignService,
    private readonly companyAccessService: CompanyAccessService,
    @Inject(JOB_QUEUE) private readonly jobQueue: JobQueue,
  ) {}

  /** Campos dos modelos escolhidos, juntando os de mesmo rótulo e tipo. */
  async mergedFields(
    ids: string[],
    currentUser: AuthenticatedUser,
  ): Promise<MergedField[]> {
    const templates = await this.loadTemplates(ids, currentUser.companyId);
    return mergeFields(
      templates.map((template) => ({
        fields: template.versions[0].fields as TermField[],
      })),
    );
  }

  async preview(dto: PreviewTermsDto, currentUser: AuthenticatedUser) {
    const { terms, clientHasApp } = await this.prepare(dto, currentUser);
    return {
      items: terms.map(({ templateId, title, subtitle, body, checkItems }) => ({
        templateId,
        title,
        subtitle,
        body,
        checkItems,
      })),
      // O painel avisa quando o cliente ainda não recebe o termo no app.
      clientHasApp,
    };
  }

  async send(
    dto: SendTermsDto,
    currentUser: AuthenticatedUser,
    ip?: string,
    userAgent?: string,
  ) {
    // Assinar é "Edita": o guard da rota só conferiu "Cria".
    if (
      dto.signNow &&
      !(await this.companyAccessService.can(
        currentUser.companyId,
        "terms",
        "edit",
      ))
    ) {
      throw new ForbiddenException({
        statusCode: 403,
        error: "Forbidden",
        code: "FEATURE_NOT_IN_PLAN",
        message: "Esta funcionalidade não está disponível para a sua empresa",
      });
    }

    const prepared = await this.prepare(dto, currentUser);
    const batchId = randomUUID();

    // Todos os documentos, auditorias e (com signNow) assinaturas ou nenhum.
    const documents = await this.prisma.$transaction(async (tx) => {
      const created: { id: string; title: string; status: string }[] = [];
      for (const term of prepared.terms) {
        const content = JSON.stringify({
          body: term.body,
          checkItems: term.checkItems,
          fields: term.fields,
          client: prepared.client,
          professional: prepared.professional,
        });
        const document = await tx.termDocument.create({
          data: {
            companyId: currentUser.companyId,
            clientId: dto.clientId,
            professionalId: dto.professionalId,
            templateVersionId: term.templateVersionId,
            batchId,
            title: term.title,
            subtitle: term.subtitle,
            content: this.cryptoService.encrypt(content),
            sentById: currentUser.id,
          },
          select: { id: true, title: true, status: true },
        });
        await this.auditService.record(
          {
            companyId: currentUser.companyId,
            userId: currentUser.id,
            action: AuditAction.TERM_SENT,
            entityType: "TERM",
            entityId: document.id,
            clientId: dto.clientId,
            ip,
          },
          tx,
        );
        const status = dto.signNow
          ? await this.signService.signAsProfessional(
              tx,
              document.id,
              currentUser,
              ip,
              userAgent,
            )
          : document.status;
        // Avisar cliente e profissional é na fila, na mesma transação: sem
        // envio gravado não há aviso, e o aviso não atrasa a resposta.
        await this.jobQueue.enqueue(
          "term.notify",
          { documentId: document.id },
          tx,
        );
        created.push({ id: document.id, title: document.title, status });
      }
      return created;
    });

    return { batchId, documents };
  }

  /**
   * Valida na ordem do envio e preenche o texto de cada modelo. Compartilhado
   * pela prévia e pelo envio: a prévia mostra exatamente o que será gravado.
   */
  private async prepare(
    dto: PreviewTermsDto,
    currentUser: AuthenticatedUser,
  ): Promise<Prepared> {
    const { companyId } = currentUser;

    const client = await this.loadPerson(
      dto.clientId,
      companyId,
      PeopleType.CLIENT,
      "Cliente não encontrado",
    );
    const professional = await this.loadPerson(
      dto.professionalId,
      companyId,
      PeopleType.PROFESSIONAL,
      "Profissional não encontrado",
    );
    const templates = await this.loadTemplates(dto.templateIds, companyId);

    // O termo é assinado e conferido pelo CPF e pela data de nascimento.
    if (!client.document || !client.birthDate) {
      throw new BadRequestException(
        "Cadastre o CPF e a data de nascimento do cliente antes de enviar",
      );
    }

    const merged = mergeFields(
      templates.map((t) => ({ fields: t.versions[0].fields as TermField[] })),
    );
    const fieldValues: Record<string, string> = {};
    for (const field of merged) {
      fieldValues[field.mergeKey] = (
        dto.fieldValues[field.mergeKey] ?? ""
      ).trim();
    }

    const empty = merged.filter((f) => f.required && !fieldValues[f.mergeKey]);
    if (empty.length > 0) {
      throw new BadRequestException(
        `Preencha: ${empty.map((f) => f.label).join(", ")}`,
      );
    }
    const badDates = merged.filter(
      (f) =>
        f.type === "DATE" &&
        fieldValues[f.mergeKey] &&
        !isValidDate(fieldValues[f.mergeKey]),
    );
    if (badDates.length > 0) {
      throw new BadRequestException(
        `Data inválida: ${badDates.map((f) => f.label).join(", ")}`,
      );
    }

    const company = await this.prisma.company.findUniqueOrThrow({
      where: { id: companyId },
      ...companyArgs,
    });
    const [address] = company.addresses;
    const values = resolveVariables({
      client: {
        name: client.name,
        document: client.document,
        birthDate: client.birthDate,
        phone: client.principalContact?.phone ?? null,
        email: client.principalContact?.email ?? null,
        address: client.principalAddress
          ? formatAddress(client.principalAddress)
          : null,
      },
      company: {
        name: company.fantasyName ?? company.corporateReason,
        document: company.document,
        phone: company.contacts[0]?.phone ?? null,
        address: address ? formatAddress(address) : null,
        city: address
          ? `${address.city.name}/${address.city.state.acronym}`
          : null,
      },
      professional: {
        name: professional.name,
        registration: professional.professionalRegistration,
      },
      now: new Date(),
      timeZone: company.timezone,
    });

    // Antes de preencher: fillTermDoc troca variável sem valor por "—".
    const missing = new Set<TermVariableKey>();
    for (const template of templates) {
      for (const key of missingVariables(
        template.versions[0].body as unknown as TermDoc,
        values,
      )) {
        missing.add(key);
      }
    }
    if (missing.size > 0) {
      // Na ordem fixa das variáveis, para a tela agrupar por dono do dado
      // (cliente, profissional, empresa) e apontar o cadastro certo.
      const missingFields = TERM_VARIABLE_KEYS.filter((key) =>
        missing.has(key),
      );
      throw new BadRequestException({
        statusCode: 400,
        error: "Bad Request",
        message: `Falta no cadastro: ${missingFields
          .map((key) => TERM_VARIABLE_LABELS[key])
          .join(", ")}`,
        missingFields,
      });
    }

    const terms = templates.map((template): PreparedTerm => {
      const version = template.versions[0];
      const ownKeys = new Set(
        (version.fields as TermField[]).map((field) => mergeKeyOf(field)),
      );
      return {
        templateId: template.id,
        templateVersionId: version.id,
        title: version.title,
        subtitle: version.subtitle,
        body: fillTermDoc(
          version.body as unknown as TermDoc,
          values,
          // fillTermDoc procura o valor de cada campo por mergeKeyOf.
          fieldValues,
          version.fields as TermField[],
        ),
        checkItems: version.checkItems as CheckItem[],
        // Rótulo e tipo congelados com o valor: o detalhe não relê o modelo.
        fields: merged
          .filter(({ mergeKey }) => ownKeys.has(mergeKey))
          .map(({ mergeKey, label, type }) => ({
            mergeKey,
            label,
            type,
            value: fieldValues[mergeKey],
          })),
      };
    });

    return {
      terms,
      clientHasApp: client.clientAccountId !== null,
      client: {
        name: client.name,
        document: client.document,
        birthDate: client.birthDate.toISOString().slice(0, 10),
      },
      professional: {
        name: professional.name,
        registration: professional.professionalRegistration,
      },
    };
  }

  /** Pessoa da empresa, ativa e do tipo esperado; senão 404 com a mensagem dada. */
  private async loadPerson(
    id: string,
    companyId: string,
    type: PeopleType,
    notFound: string,
  ) {
    let person: Awaited<ReturnType<PeopleService["findDetail"]>>;
    try {
      person = await this.peopleService.findDetail(id, companyId);
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw new NotFoundException(notFound);
      }
      throw error;
    }
    if (person.type !== type || person.deletedAt) {
      throw new NotFoundException(notFound);
    }
    return person;
  }

  /** Modelos ativos da empresa, na ordem pedida, com a versão vigente. */
  private async loadTemplates(ids: string[], companyId: string) {
    const found = await this.prisma.termTemplate.findMany({
      where: { id: { in: ids }, companyId, isActive: true },
      select: {
        id: true,
        versions: {
          orderBy: { version: "desc" },
          take: 1,
          select: {
            id: true,
            title: true,
            subtitle: true,
            body: true,
            fields: true,
            checkItems: true,
          },
        },
      },
    });
    const byId = new Map(found.map((template) => [template.id, template]));
    const ordered = ids.map((id) => byId.get(id));
    if (ordered.some((template) => !template?.versions[0])) {
      throw new NotFoundException(NOT_FOUND_TEMPLATE);
    }
    return ordered as NonNullable<(typeof ordered)[number]>[];
  }
}
