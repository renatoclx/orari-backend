import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "../../../generated/prisma/client";
import {
  AnamnesisEntryKind,
  AnamnesisQuestionType,
  AuditAction,
  PeopleType,
} from "../../../generated/prisma/enums";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { PaginatedResult } from "../../common/interfaces/paginated-result.interface";
import { normalizeForSearch } from "../../common/text/normalize-for-search";
import { toZonedParts } from "../../common/time/time-zone";
import { isUniqueConstraintViolation } from "../../prisma/prisma-errors";
import { PrismaService } from "../../prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import { AppointmentService } from "../appointment/appointment.service";
import { CompanyService } from "../company/company.service";
import { PeopleService } from "../people/people.service";
import { parseIsoDate } from "./anamnesis-parse";
import {
  AnswerValue,
  ResolvedAnswer,
  resolveAnswers,
} from "./anamnesis-answer-rules";
import {
  ApplicationMapAnswer,
  checkApplicationMapHistory,
} from "./application-map-rules";
import { currentFichas, replacementOf } from "./anamnesis-replacement";
import { AnamnesisAccessService } from "./anamnesis-access.service";
import { AnamnesisCryptoService } from "./anamnesis-crypto.service";
import { AnamnesisImageService } from "./anamnesis-image.service";
import {
  buildImageAnswer,
  ImageAnswer,
  ImageAnswerInput,
} from "./image-answer-rules";
import { CreateAnamnesisEntryDto } from "./dto/create-anamnesis-entry.dto";
import { CreateAnamnesisDto } from "./dto/create-anamnesis.dto";
import { FindAnamnesesQueryDto } from "./dto/find-anamneses-query.dto";
import { FindAnamnesisClientsQueryDto } from "./dto/find-anamnesis-clients-query.dto";
import { FindEntryAppointmentsQueryDto } from "./dto/find-entry-appointments-query.dto";

const AUDIT_ANAMNESIS = "ANAMNESIS";
const AUDIT_ENTRY = "ANAMNESIS_ENTRY";
const AUDIT_CLIENT = "CLIENT";
const AUDIT_COMPANY = "COMPANY";

// Perguntas como o front as recebe (as mesmas do modelo, na versão da ficha).
const questionSelect = {
  id: true,
  position: true,
  label: true,
  helpText: true,
  type: true,
  isRequired: true,
  options: true,
  detailLabel: true,
} satisfies Prisma.AnamnesisQuestionSelect;

// Tudo o que a ficha completa precisa; as respostas e a evolução chegam cifradas.
const viewArgs = {
  include: {
    client: { select: { id: true, name: true } },
    template: { select: { id: true, name: true } },
    version: {
      select: {
        id: true,
        version: true,
        responsibilityTerm: true,
        questions: { orderBy: { position: "asc" }, select: questionSelect },
      },
    },
    entries: {
      // Ordem do histórico: data da consulta e, no mesmo dia, a de gravação.
      orderBy: [{ consultationDate: "asc" }, { createdAt: "asc" }],
      include: {
        authorUser: { select: { id: true, name: true } },
        authorProfessional: { select: { id: true, name: true } },
        answers: { select: { questionId: true, value: true } },
      },
    },
    // Fotos removidas pelo ADMIN: as respostas guardadas ainda as citam.
    images: { where: { removedAt: { not: null } }, select: { id: true } },
  },
} satisfies Prisma.AnamnesisDefaultArgs;

type StoredAnamnesis = Prisma.AnamnesisGetPayload<typeof viewArgs>;

export interface AnamnesisAnswerView {
  questionId: string;
  value: AnswerValue;
}

export interface AnamnesisEntryView {
  id: string;
  kind: AnamnesisEntryKind;
  consultationDate: Date;
  appointmentId: string | null;
  evolution: string | null;
  authorUser: { id: string; name: string };
  authorProfessional: { id: string; name: string } | null;
  createdAt: Date;
  answers: AnamnesisAnswerView[];
}

export interface AnamnesisView {
  id: string;
  createdAt: Date;
  client: { id: string; name: string };
  template: { id: string; name: string };
  version: StoredAnamnesis["version"];
  /** Situação atual: a resposta mais recente de cada pergunta. */
  current: (AnamnesisAnswerView & {
    entryId: string;
    consultationDate: Date;
  })[];
  /** Histórico em ordem de data, do registro inicial ao último acompanhamento. */
  entries: AnamnesisEntryView[];
  /** Ficha atual do mesmo modelo, se esta foi atualizada (fica só para consulta). */
  replacedBy: { id: string; version: number } | null;
  /** Fichas de versões anteriores do mesmo modelo, da mais recente à mais antiga. */
  previous: { id: string; version: number }[];
}

export interface AnamnesisSummary {
  id: string;
  createdAt: Date;
  template: { id: string; name: string };
  templateVersion: number;
  entriesCount: number;
  lastConsultationDate: Date | null;
}

export interface AnamnesisClientSummary {
  clientId: string;
  clientName: string;
  isActive: boolean;
  anamnesisCount: number;
}

/**
 * Fichas de anamnese (ver docs/business-rules/anamnese.md, "Anamnese"). Pertencem à
 * empresa do usuário; as de outras empresas se comportam como inexistentes (404).
 * Todo acesso exige a permissão da anamnese e deixa registro de auditoria. As
 * respostas e a evolução são guardadas criptografadas e decifradas só aqui, ao
 * montar a resposta. Os registros são imutáveis: não há edição nem exclusão.
 */
@Injectable()
export class AnamnesisService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accessService: AnamnesisAccessService,
    private readonly cryptoService: AnamnesisCryptoService,
    private readonly auditService: AuditService,
    private readonly peopleService: PeopleService,
    private readonly companyService: CompanyService,
    private readonly appointmentService: AppointmentService,
    private readonly imageService: AnamnesisImageService,
  ) {}

  /** Abre a ficha do cliente no modelo, gravando o registro inicial. */
  async create(
    dto: CreateAnamnesisDto,
    currentUser: AuthenticatedUser,
    ip?: string,
  ): Promise<AnamnesisView> {
    await this.accessService.ensureAccess(currentUser);
    const { companyId } = currentUser;

    const client = await this.peopleService.findOne(dto.clientId, companyId);
    if (client.type !== PeopleType.CLIENT) {
      throw new BadRequestException(
        "clientId deve ser uma pessoa do tipo CLIENT",
      );
    }

    // A ficha nasce presa à versão vigente do modelo (a de maior número).
    const template = await this.prisma.anamnesisTemplate.findFirst({
      where: { id: dto.templateId, companyId },
      include: {
        versions: {
          orderBy: { version: "desc" },
          take: 1,
          select: { id: true, questions: { select: questionSelect } },
        },
      },
    });
    if (!template) {
      throw new NotFoundException("Modelo de anamnese não encontrado");
    }
    if (!template.isActive) {
      throw new ConflictException("O modelo de anamnese está inativo");
    }
    const version = template.versions[0];

    const consultationDate = await this.resolveConsultationDate(
      dto.consultationDate,
      companyId,
    );
    const answers = resolveAnswers(version.questions, dto.answers, {
      requireAll: true,
    });
    await this.checkApplicationMaps(
      null,
      version.questions,
      answers,
      consultationDate,
    );
    const newImageIds = await this.prepareImages(
      null,
      version.questions,
      answers,
      consultationDate,
    );
    const professionalId =
      await this.accessService.findProfessionalId(currentUser);

    try {
      // Ficha, registro inicial e auditoria na mesma transação.
      const anamnesisId = await this.prisma.$transaction(async (tx) => {
        const created = await tx.anamnesis.create({
          data: {
            companyId,
            clientId: client.id,
            templateId: template.id,
            versionId: version.id,
            entries: {
              create: {
                kind: AnamnesisEntryKind.INITIAL,
                consultationDate,
                authorUserId: currentUser.id,
                authorProfessionalId: professionalId,
                answers: { create: this.encryptAnswers(answers) },
              },
            },
          },
          select: { id: true, entries: { select: { id: true } } },
        });
        await this.imageService.attach(tx, newImageIds, {
          companyId,
          clientId: client.id,
          userId: currentUser.id,
          anamnesisId: created.id,
          entryId: created.entries[0].id,
        });

        await this.auditService.record(
          {
            companyId,
            userId: currentUser.id,
            action: AuditAction.ANAMNESIS_ENTRY_CREATED,
            entityType: AUDIT_ENTRY,
            entityId: created.entries[0].id,
            clientId: client.id,
            ip,
          },
          tx,
        );

        return created.id;
      });

      return await this.buildView(anamnesisId, companyId);
    } catch (error) {
      throw isUniqueConstraintViolation(error)
        ? new ConflictException(
            "O cliente já tem uma ficha desta versão do modelo",
          )
        : error;
    }
  }

  /**
   * Clientes da empresa que têm ficha, com a quantidade (a tela "Fichas
   * preenchidas"). Não há listagem geral de fichas: aqui vão só nome e contagem,
   * nenhum conteúdo. Uma única consulta de auditoria cobre a página inteira, em
   * vez de uma por cliente.
   */
  async findClients(
    { page, limit, name }: FindAnamnesisClientsQueryDto,
    currentUser: AuthenticatedUser,
    ip?: string,
  ): Promise<PaginatedResult<AnamnesisClientSummary>> {
    await this.accessService.ensureAccess(currentUser);
    const { companyId } = currentUser;

    // Cliente inativo entra: as fichas dele continuam legíveis.
    const where: Prisma.PeopleWhereInput = {
      companyId,
      type: PeopleType.CLIENT,
      anamnesesAsClient: { some: {} },
      normalizedName: name ? { contains: normalizeForSearch(name) } : undefined,
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.people.findMany({
        where,
        select: {
          id: true,
          name: true,
          deletedAt: true,
          // Só as fichas atuais contam: uma por modelo (a substituída sai).
          anamnesesAsClient: { select: { templateId: true } },
        },
        orderBy: { name: "asc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.people.count({ where }),
    ]);

    // O registro de auditoria vem antes da resposta: se falhar, nada é entregue.
    await this.auditService.record({
      companyId,
      userId: currentUser.id,
      action: AuditAction.ANAMNESIS_LISTED,
      entityType: AUDIT_COMPANY,
      entityId: companyId,
      ip,
    });

    return {
      items: items.map((client) => ({
        clientId: client.id,
        clientName: client.name,
        isActive: client.deletedAt === null,
        anamnesisCount: new Set(
          client.anamnesesAsClient.map((ficha) => ficha.templateId),
        ).size,
      })),
      total,
      page,
      limit,
    };
  }

  /** Fichas de um cliente (resumo, sem respostas). */
  async findByClient(
    { page, limit, clientId }: FindAnamnesesQueryDto,
    currentUser: AuthenticatedUser,
    ip?: string,
  ): Promise<PaginatedResult<AnamnesisSummary>> {
    await this.accessService.ensureAccess(currentUser);
    const { companyId } = currentUser;

    // Cliente inativo também pode ter as fichas consultadas.
    const client = await this.prisma.people.findFirst({
      where: { id: clientId, companyId, type: PeopleType.CLIENT },
      select: { id: true },
    });
    if (!client) {
      throw new NotFoundException("Cliente não encontrado");
    }

    // Só as fichas atuais (a substituída por uma versão nova sai da lista). A
    // regra compara versões entre fichas, o que o filtro do banco não expressa:
    // as fichas de um cliente são poucas, então o corte e a página são feitos aqui.
    const all = await this.prisma.anamnesis.findMany({
      where: { companyId, clientId },
      select: {
        id: true,
        createdAt: true,
        template: { select: { id: true, name: true } },
        version: { select: { version: true } },
        _count: { select: { entries: true } },
        entries: {
          orderBy: { consultationDate: "desc" },
          take: 1,
          select: { consultationDate: true },
        },
      },
      orderBy: { createdAt: "asc" },
    });
    const current = currentFichas(
      all.map((item) => ({
        ...item,
        templateId: item.template.id,
        version: item.version.version,
      })),
    );
    const total = current.length;
    const items = current.slice((page - 1) * limit, page * limit);

    // O registro de auditoria vem antes da resposta: se falhar, nada é entregue.
    await this.auditService.record({
      companyId,
      userId: currentUser.id,
      action: AuditAction.ANAMNESIS_LISTED,
      entityType: AUDIT_CLIENT,
      entityId: clientId,
      clientId,
      ip,
    });

    return {
      items: items.map((item) => ({
        id: item.id,
        createdAt: item.createdAt,
        template: item.template,
        templateVersion: item.version,
        entriesCount: item._count.entries,
        lastConsultationDate: item.entries[0]?.consultationDate ?? null,
      })),
      total,
      page,
      limit,
    };
  }

  /**
   * Quais dos agendamentos informados já têm acompanhamento (a agenda
   * do frontend avisa, no cartão de hover, os atendimentos que ainda não têm).
   * Devolve só ids de agendamento: nenhum conteúdo da ficha, nem o cliente ou o
   * modelo, por isso não entra na auditoria (a agenda consultaria a cada
   * carregamento). Exige o acesso à anamnese: quem não o tem
   * não pode saber se um cliente tem ficha.
   */
  async findAppointmentsWithEntry(
    { appointmentIds }: FindEntryAppointmentsQueryDto,
    currentUser: AuthenticatedUser,
  ): Promise<{ appointmentIds: string[] }> {
    await this.accessService.ensureAccess(currentUser);

    // A empresa vem da ficha: id de agendamento de outra empresa não casa.
    const entries = await this.prisma.anamnesisEntry.findMany({
      where: {
        appointmentId: { in: appointmentIds },
        anamnesis: { companyId: currentUser.companyId },
      },
      select: { appointmentId: true },
      distinct: ["appointmentId"],
    });

    return {
      appointmentIds: entries.flatMap((entry) =>
        entry.appointmentId ? [entry.appointmentId] : [],
      ),
    };
  }

  /**
   * Ficha completa decifrada, com o controle de acesso mas **sem auditar**: quem
   * a entrega (a leitura ou o PDF) registra a própria ação.
   */
  async getView(
    id: string,
    currentUser: AuthenticatedUser,
  ): Promise<AnamnesisView> {
    await this.accessService.ensureAccess(currentUser);

    return this.buildView(id, currentUser.companyId);
  }

  /** Ficha completa: perguntas, situação atual e histórico. */
  async findOne(
    id: string,
    currentUser: AuthenticatedUser,
    ip?: string,
  ): Promise<AnamnesisView> {
    const view = await this.getView(id, currentUser);

    await this.auditService.record({
      companyId: currentUser.companyId,
      userId: currentUser.id,
      action: AuditAction.ANAMNESIS_VIEWED,
      entityType: AUDIT_ANAMNESIS,
      entityId: id,
      clientId: view.client.id,
      ip,
    });

    return view;
  }

  /**
   * Acompanhamento de uma consulta: a evolução e, se algo mudou, as respostas
   * atualizadas (só das perguntas alteradas). Cliente inativo não recebe novos
   * registros, mas as fichas continuam legíveis.
   */
  async addEntry(
    id: string,
    dto: CreateAnamnesisEntryDto,
    currentUser: AuthenticatedUser,
    ip?: string,
  ): Promise<AnamnesisView> {
    await this.accessService.ensureAccess(currentUser);
    const { companyId } = currentUser;

    const anamnesis = await this.prisma.anamnesis.findFirst({
      where: { id, companyId },
      select: {
        clientId: true,
        templateId: true,
        client: { select: { deletedAt: true } },
        version: {
          select: { version: true, questions: { select: questionSelect } },
        },
        // A data do registro inicial é o piso das datas de consulta.
        entries: {
          where: { kind: AnamnesisEntryKind.INITIAL },
          select: { consultationDate: true },
        },
      },
    });
    if (!anamnesis) {
      throw new NotFoundException("Ficha de anamnese não encontrada");
    }
    if (anamnesis.client.deletedAt) {
      throw new ConflictException(
        "O cliente está inativo: a ficha não recebe novos registros",
      );
    }
    // Ficha substituída por uma versão nova fica só para consulta: a evolução
    // continua na atual, para não se dividir entre as duas.
    const newer = await this.prisma.anamnesis.count({
      where: {
        companyId,
        clientId: anamnesis.clientId,
        templateId: anamnesis.templateId,
        version: { version: { gt: anamnesis.version.version } },
      },
    });
    if (newer > 0) {
      throw new ConflictException(
        "Esta ficha foi atualizada para uma versão mais nova; registre o acompanhamento na ficha atual",
      );
    }

    if (dto.appointmentId) {
      const appointment = await this.appointmentService.findOne(
        dto.appointmentId,
        companyId,
      );
      if (appointment.clientId !== anamnesis.clientId) {
        throw new BadRequestException(
          "O agendamento deve ser do mesmo cliente da ficha",
        );
      }
    }

    const consultationDate = await this.resolveConsultationDate(
      dto.consultationDate,
      companyId,
      anamnesis.entries[0].consultationDate,
    );
    const answers = resolveAnswers(
      anamnesis.version.questions,
      dto.answers ?? [],
      { requireAll: false },
    );
    await this.checkApplicationMaps(
      id,
      anamnesis.version.questions,
      answers,
      consultationDate,
    );
    const newImageIds = await this.prepareImages(
      id,
      anamnesis.version.questions,
      answers,
      consultationDate,
    );
    const professionalId =
      await this.accessService.findProfessionalId(currentUser);

    // Registro e auditoria na mesma transação.
    await this.prisma.$transaction(async (tx) => {
      const entry = await tx.anamnesisEntry.create({
        data: {
          anamnesisId: id,
          kind: AnamnesisEntryKind.FOLLOW_UP,
          consultationDate,
          appointmentId: dto.appointmentId,
          evolution: this.cryptoService.encrypt(dto.evolution),
          authorUserId: currentUser.id,
          authorProfessionalId: professionalId,
          answers: { create: this.encryptAnswers(answers) },
        },
        select: { id: true },
      });
      await this.imageService.attach(tx, newImageIds, {
        companyId,
        clientId: anamnesis.clientId,
        userId: currentUser.id,
        anamnesisId: id,
        entryId: entry.id,
      });

      await this.auditService.record(
        {
          companyId,
          userId: currentUser.id,
          action: AuditAction.ANAMNESIS_ENTRY_CREATED,
          entityType: AUDIT_ENTRY,
          entityId: entry.id,
          clientId: anamnesis.clientId,
          ip,
        },
        tx,
      );
    });

    return this.buildView(id, companyId);
  }

  /**
   * Data da consulta: a informada (que exista e não seja futura) ou, sem
   * informar, hoje no fuso da empresa. Pelo texto AAAA-MM-DD a comparação é
   * direta, sem converter fusos. Num acompanhamento, também não pode ser anterior
   * ao registro inicial (`notBefore`).
   */
  private async resolveConsultationDate(
    input: string | undefined,
    companyId: string,
    notBefore?: Date,
  ): Promise<Date> {
    const timeZone = await this.companyService.getTimeZone(companyId);
    const { year, month, day } = toZonedParts(new Date(), timeZone);
    const pad = (value: number) => String(value).padStart(2, "0");
    const today = `${year}-${pad(month)}-${pad(day)}`;

    if (input === undefined) {
      return parseIsoDate(today)!;
    }

    const date = parseIsoDate(input);
    if (!date) {
      throw new BadRequestException("consultationDate não é uma data válida");
    }
    if (input > today) {
      throw new BadRequestException("A data da consulta não pode ser futura");
    }

    if (notBefore && date < notBefore) {
      throw new BadRequestException(
        "A data da consulta não pode ser anterior ao registro inicial da ficha",
      );
    }

    return date;
  }

  /**
   * Mapa de aplicação: um só por ficha, que só cresce (ver
   * checkApplicationMapHistory). No acompanhamento, compara com o último
   * registro que respondeu o mapa, na mesma ordem em que a ficha é montada.
   */
  private async checkApplicationMaps(
    anamnesisId: string | null,
    questions: { id: string; label: string; type: string }[],
    answers: ResolvedAnswer[],
    consultationDate: Date,
  ): Promise<void> {
    const date = consultationDate.toISOString().slice(0, 10);
    for (const answer of answers) {
      const question = questions.find((item) => item.id === answer.questionId);
      if (question?.type !== AnamnesisQuestionType.APPLICATION_MAP) continue;

      const stored = await this.latestStoredAnswer<ApplicationMapAnswer>(
        anamnesisId,
        question.id,
      );
      const previous = stored
        ? {
            points: stored.value.points,
            consultationDate: stored.consultationDate,
          }
        : undefined;

      checkApplicationMapHistory(
        question.label,
        answer.value as ApplicationMapAnswer,
        date,
        previous,
      );
    }
  }

  /**
   * Pergunta do tipo Imagem: as fotos se acumulam. Troca o valor enviado pelo
   * que será gravado (anteriores + novas, cada uma com a data em que entrou) e
   * devolve os ids das novas, para ligá-las ao registro na transação.
   */
  private async prepareImages(
    anamnesisId: string | null,
    questions: { id: string; label: string; type: string }[],
    answers: ResolvedAnswer[],
    consultationDate: Date,
  ): Promise<string[]> {
    const date = consultationDate.toISOString().slice(0, 10);
    const newIds: string[] = [];
    for (const answer of answers) {
      const question = questions.find((item) => item.id === answer.questionId);
      if (question?.type !== AnamnesisQuestionType.IMAGE) continue;

      const stored = await this.latestStoredAnswer<ImageAnswer>(
        anamnesisId,
        question.id,
      );
      const next = answer.value as ImageAnswerInput;
      // Basta olhar as já gravadas: foto nova removida é barrada no attach.
      const removed = await this.imageService.removedIds(
        (stored?.value.images ?? []).map((image) => image.id),
      );
      const built = buildImageAnswer(
        question.label,
        next,
        date,
        stored?.value,
        removed,
      );
      answer.value = built.value;
      newIds.push(...built.newIds);
    }
    return newIds;
  }

  /**
   * Última resposta guardada da pergunta na ficha, na mesma ordem em que a
   * ficha é montada (data da consulta e, no mesmo dia, a de gravação).
   */
  private async latestStoredAnswer<T>(
    anamnesisId: string | null,
    questionId: string,
  ): Promise<{ value: T; consultationDate: string } | null> {
    if (!anamnesisId) return null;
    const stored = await this.prisma.anamnesisAnswer.findFirst({
      where: { questionId, entry: { anamnesisId } },
      orderBy: [
        { entry: { consultationDate: "desc" } },
        { entry: { createdAt: "desc" } },
      ],
      select: { value: true, entry: { select: { consultationDate: true } } },
    });
    if (!stored) return null;
    return {
      value: JSON.parse(this.cryptoService.decrypt(stored.value)) as T,
      consultationDate: stored.entry.consultationDate
        .toISOString()
        .slice(0, 10),
    };
  }

  private encryptAnswers(
    answers: { questionId: string; value: AnswerValue }[],
  ): Prisma.AnamnesisAnswerCreateWithoutEntryInput[] {
    return answers.map(({ questionId, value }) => ({
      question: { connect: { id: questionId } },
      value: this.cryptoService.encrypt(JSON.stringify(value)),
    }));
  }

  // Monta a ficha decifrada. Não audita: quem expõe os dados registra o acesso.
  private async buildView(
    id: string,
    companyId: string,
  ): Promise<AnamnesisView> {
    const anamnesis = await this.prisma.anamnesis.findFirst({
      where: { id, companyId },
      ...viewArgs,
    });
    if (!anamnesis) {
      throw new NotFoundException("Ficha de anamnese não encontrada");
    }

    // Foto removida pelo ADMIN some das respostas (o arquivo já foi apagado).
    const removedImages = new Set(anamnesis.images.map((image) => image.id));
    const imageQuestions = new Set(
      anamnesis.version.questions
        .filter((question) => question.type === AnamnesisQuestionType.IMAGE)
        .map((question) => question.id),
    );
    const readValue = (questionId: string, stored: string): AnswerValue => {
      const value = JSON.parse(
        this.cryptoService.decrypt(stored),
      ) as AnswerValue;
      if (!imageQuestions.has(questionId) || removedImages.size === 0) {
        return value;
      }
      return {
        images: (value as ImageAnswer).images.filter(
          (image) => !removedImages.has(image.id),
        ),
      };
    };

    const entries = anamnesis.entries.map(
      ({ answers, evolution, ...entry }): AnamnesisEntryView => ({
        ...entry,
        evolution: evolution && this.cryptoService.decrypt(evolution),
        answers: answers.map(({ questionId, value }) => ({
          questionId,
          value: readValue(questionId, value),
        })),
      }),
    );

    // As outras fichas do cliente no mesmo modelo dizem se esta foi substituída
    // e quais versões vieram antes.
    const siblings = await this.prisma.anamnesis.findMany({
      where: {
        companyId,
        clientId: anamnesis.client.id,
        templateId: anamnesis.template.id,
        id: { not: anamnesis.id },
      },
      select: { id: true, version: { select: { version: true } } },
    });
    const { replacedBy, previous } = replacementOf(
      anamnesis.version,
      siblings.map((item) => ({ id: item.id, version: item.version.version })),
    );

    // Os registros estão em ordem de data: a última resposta de cada pergunta vence.
    const latest = new Map<string, AnamnesisView["current"][number]>();
    for (const entry of entries) {
      for (const answer of entry.answers) {
        latest.set(answer.questionId, {
          ...answer,
          entryId: entry.id,
          consultationDate: entry.consultationDate,
        });
      }
    }

    return {
      id: anamnesis.id,
      createdAt: anamnesis.createdAt,
      client: anamnesis.client,
      template: anamnesis.template,
      version: anamnesis.version,
      current: [...latest.values()],
      entries,
      replacedBy,
      previous,
    };
  }
}
