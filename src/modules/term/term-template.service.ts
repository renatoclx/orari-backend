import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "../../../generated/prisma/client";
import { AuditAction } from "../../../generated/prisma/enums";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { PaginatedResult } from "../../common/interfaces/paginated-result.interface";
import { buildOrderBy } from "../../common/sort/build-order-by";
import { NAME_ACTIVE_FLAG_ORDER } from "../../common/sort/common-orders";
import { normalizeForSearch } from "../../common/text/normalize-for-search";
import { isUniqueConstraintViolation } from "../../prisma/prisma-errors";
import { PrismaService } from "../../prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import { CreateTermTemplateDto } from "./dto/create-term-template.dto";
import { FindTermTemplatesQueryDto } from "./dto/find-term-templates-query.dto";
import { UpdateTermTemplateDto } from "./dto/update-term-template.dto";
import {
  collectPlaceholders,
  validateTermBody,
  validateTermFields,
} from "./term-content-rules";

const ENTITY_TYPE = "TERM_TEMPLATE";

// A versão vigente é a de maior número; as anteriores só interessam aos termos já assinados.
const withCurrentVersion = {
  omit: { normalizedName: true },
  include: {
    versions: {
      orderBy: { version: "desc" },
      take: 1,
      select: {
        id: true,
        version: true,
        title: true,
        subtitle: true,
        body: true,
        fields: true,
        checkItems: true,
        createdAt: true,
      },
    },
  },
} satisfies Prisma.TermTemplateDefaultArgs;

type TemplateWithVersion = Prisma.TermTemplateGetPayload<
  typeof withCurrentVersion
>;

export type TermTemplateResponse = Omit<TemplateWithVersion, "versions"> & {
  currentVersion: TemplateWithVersion["versions"][number];
};

/** Conteúdo que forma a versão; título, texto, campos e itens andam juntos. */
type TermContent = Pick<
  CreateTermTemplateDto,
  "title" | "subtitle" | "body" | "fields" | "checkItems"
>;

/**
 * Modelos de termo da empresa do usuário autenticado (só o ADMIN, restrito no
 * controller); os de outras empresas se comportam como inexistentes (404). O
 * nome é único na empresa, sem diferenciar acentos nem maiúsculas.
 *
 * O conteúdo fica em versões imutáveis: enviá-lo na edição cria a versão
 * seguinte, e a anterior permanece como estava. Não existe exclusão: o modelo
 * é inativado.
 */
@Injectable()
export class TermTemplateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async create(
    dto: CreateTermTemplateDto,
    currentUser: AuthenticatedUser,
    ip?: string,
  ): Promise<TermTemplateResponse> {
    const { title, subtitle, body, fields, checkItems, ...data } = dto;
    this.validateContent({ title, subtitle, body, fields, checkItems });

    try {
      // Modelo, versão 1 e auditoria na mesma transação.
      const template = await this.prisma.$transaction(async (tx) => {
        const created = await tx.termTemplate.create({
          data: {
            ...data,
            normalizedName: normalizeForSearch(dto.name),
            companyId: currentUser.companyId,
            versions: {
              create: {
                version: 1,
                createdById: currentUser.id,
                ...this.toVersionData({
                  title,
                  subtitle,
                  body,
                  fields,
                  checkItems,
                }),
              },
            },
          },
          ...withCurrentVersion,
        });

        await this.record(
          AuditAction.TERM_TEMPLATE_CREATED,
          created.id,
          currentUser,
          ip,
          tx,
        );

        return created;
      });

      return this.toResponse(template);
    } catch (error) {
      throw this.mapUniqueViolation(error);
    }
  }

  async findAll(
    { page, limit, name, isActive, sortBy, sortDir }: FindTermTemplatesQueryDto,
    currentUser: AuthenticatedUser,
  ): Promise<PaginatedResult<TermTemplateResponse>> {
    const where: Prisma.TermTemplateWhereInput = {
      companyId: currentUser.companyId,
      isActive,
      normalizedName: name ? { contains: normalizeForSearch(name) } : undefined,
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.termTemplate.findMany({
        where,
        ...withCurrentVersion,
        orderBy: buildOrderBy(NAME_ACTIVE_FLAG_ORDER, sortBy, sortDir, "name"),
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.termTemplate.count({ where }),
    ]);

    return {
      items: items.map((template) => this.toResponse(template)),
      total,
      page,
      limit,
    };
  }

  async findOne(
    id: string,
    currentUser: AuthenticatedUser,
  ): Promise<TermTemplateResponse> {
    return this.toResponse(await this.findInCompany(id, currentUser.companyId));
  }

  async update(
    id: string,
    dto: UpdateTermTemplateDto,
    currentUser: AuthenticatedUser,
    ip?: string,
  ): Promise<TermTemplateResponse> {
    const current = await this.findInCompany(id, currentUser.companyId);
    const { title, subtitle, body, fields, checkItems, ...data } = dto;

    // O subtítulo é opcional; o resto do conteúdo vem inteiro ou não vem.
    const sent = [title, body, fields, checkItems].filter(
      (part) => part !== undefined,
    ).length;
    if (sent === 0 && subtitle !== undefined) {
      throw this.incompleteContent();
    }
    if (sent > 0 && sent < 4) throw this.incompleteContent();

    const content =
      title !== undefined &&
      body !== undefined &&
      fields !== undefined &&
      checkItems !== undefined
        ? { title, subtitle, body, fields, checkItems }
        : undefined;
    if (content) this.validateContent(content);

    if (data.name !== undefined) {
      await this.ensureNameIsFree(data.name, currentUser.companyId, id);
    }

    try {
      const template = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.termTemplate.update({
          where: { id },
          data: {
            ...data,
            // Mantém a coluna de busca em sincronia sempre que o nome muda.
            ...(data.name !== undefined && {
              normalizedName: normalizeForSearch(data.name),
            }),
            // Nova versão = a vigente + 1; a unicidade (templateId, version)
            // barra duas edições simultâneas.
            ...(content && {
              versions: {
                create: {
                  version: current.versions[0].version + 1,
                  createdById: currentUser.id,
                  ...this.toVersionData(content),
                },
              },
            }),
            updatedAt: new Date(),
          },
          ...withCurrentVersion,
        });

        await this.record(
          AuditAction.TERM_TEMPLATE_UPDATED,
          id,
          currentUser,
          ip,
          tx,
        );

        return updated;
      });

      return this.toResponse(template);
    } catch (error) {
      if (isUniqueConstraintViolation(error)) {
        // O nome foi conferido antes; sobra a edição simultânea do mesmo modelo.
        throw new ConflictException(
          "O modelo foi alterado por outra pessoa; recarregue e tente novamente",
        );
      }
      throw error;
    }
  }

  // Texto válido e campos coerentes com o texto, antes de qualquer gravação.
  private validateContent(content: TermContent): void {
    const doc = validateTermBody(content.body);
    validateTermFields(content.fields, collectPlaceholders(doc).fields);

    // A escolha do cliente é gravada por chave: repetida, corromperia as respostas.
    const keys = new Set(content.checkItems.map((item) => item.key));
    if (keys.size !== content.checkItems.length) {
      throw new BadRequestException(
        "O texto do documento está em um formato inválido",
      );
    }
  }

  private incompleteContent() {
    return new BadRequestException(
      "O conteúdo do documento é enviado completo (título, texto, campos e itens)",
    );
  }

  private toVersionData(content: TermContent) {
    return {
      title: content.title,
      subtitle: content.subtitle,
      body: content.body as Prisma.InputJsonValue,
      fields: content.fields as unknown as Prisma.InputJsonValue,
      checkItems: content.checkItems as unknown as Prisma.InputJsonValue,
    };
  }

  private async findInCompany(id: string, companyId: string) {
    const template = await this.prisma.termTemplate.findFirst({
      where: { id, companyId },
      ...withCurrentVersion,
    });

    if (!template) {
      throw new NotFoundException("Modelo de documento não encontrado");
    }

    return template;
  }

  // O nome só conflita com outro modelo da empresa (renomear para o mesmo nome é permitido).
  private async ensureNameIsFree(name: string, companyId: string, id: string) {
    const existing = await this.prisma.termTemplate.findFirst({
      where: {
        companyId,
        normalizedName: normalizeForSearch(name),
        id: { not: id },
      },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException(
        "Já existe um modelo com este nome na empresa",
      );
    }
  }

  private record(
    action: AuditAction,
    templateId: string,
    currentUser: AuthenticatedUser,
    ip: string | undefined,
    tx: Prisma.TransactionClient,
  ) {
    return this.auditService.record(
      {
        companyId: currentUser.companyId,
        userId: currentUser.id,
        action,
        entityType: ENTITY_TYPE,
        entityId: templateId,
        ip,
      },
      tx,
    );
  }

  private toResponse(template: TemplateWithVersion): TermTemplateResponse {
    const { versions, ...rest } = template;

    return { ...rest, currentVersion: versions[0] };
  }

  private mapUniqueViolation(error: unknown): unknown {
    return isUniqueConstraintViolation(error)
      ? new ConflictException("Já existe um modelo com este nome na empresa")
      : error;
  }
}
