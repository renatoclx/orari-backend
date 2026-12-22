import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { Prisma } from "../../../generated/prisma/client";
import type { PaginatedResult } from "../../common/interfaces/paginated-result.interface";
import { normalizeForSearch } from "../../common/text/normalize-for-search";
import { isUniqueConstraintViolation } from "../../prisma/prisma-errors";
import { PrismaService } from "../../prisma/prisma.service";
import { LONG_TRANSACTION_TIMEOUT_MS } from "../../prisma/transaction-options";
import { ServiceService } from "../service/service.service";
import { ClubSubscriptionService } from "./club-subscription.service";
import { DEFAULT_TOLERANCE_DAYS } from "./club-state";
import type {
  ClubBenefitDto,
  ClubPriceDto,
  CreateClubDto,
} from "./dto/create-club.dto";
import type { ClubSettingsDto } from "./dto/club-subscription.dto";
import type { FindClubsQueryDto } from "./dto/find-clubs-query.dto";
import type { UpdateClubDto } from "./dto/update-club.dto";

const clubInclude = {
  benefits: {
    include: {
      services: { select: { service: { select: { id: true, name: true } } } },
    },
    orderBy: { position: "asc" },
  },
  prices: { orderBy: { months: "asc" } },
} satisfies Prisma.ClubInclude;

type ClubRow = Prisma.ClubGetPayload<{ include: typeof clubInclude }>;

/**
 * Os clubes que a empresa oferece. Benefícios e preços são gravados com o clube
 * e substituídos em bloco: a assinatura guarda uma cópia e não depende deles.
 * Não há exclusão: o clube é inativado (quem assina continua; não entra mais
 * ninguém).
 */
@Injectable()
export class ClubService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly serviceService: ServiceService,
    private readonly subscriptionService: ClubSubscriptionService,
  ) {}

  async create(dto: CreateClubDto, companyId: string) {
    const { benefits, prices, ...data } = dto;
    await this.ensureBenefits(benefits, companyId);
    this.ensurePrices(prices);
    try {
      const club = await this.prisma.club.create({
        data: {
          ...data,
          description: data.description || null,
          normalizedName: normalizeForSearch(data.name),
          companyId,
          benefits: { create: this.toBenefits(benefits) },
          prices: { create: prices },
        },
        include: clubInclude,
      });
      return this.toResponse(club, 0);
    } catch (error) {
      throw this.mapUniqueViolation(error);
    }
  }

  async findAll(
    { page, limit, search, isActive }: FindClubsQueryDto,
    companyId: string,
  ): Promise<PaginatedResult<ReturnType<ClubService["toResponse"]>>> {
    const where: Prisma.ClubWhereInput = {
      companyId,
      isActive,
      normalizedName: search
        ? { contains: normalizeForSearch(search) }
        : undefined,
    };
    const [clubs, total] = await this.prisma.$transaction([
      this.prisma.club.findMany({
        where,
        include: clubInclude,
        orderBy: [{ isActive: "desc" }, { normalizedName: "asc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.club.count({ where }),
    ]);
    const counts = await this.subscriptionService.countByClub(
      companyId,
      clubs.map((club) => club.id),
    );
    return {
      items: clubs.map((club) =>
        this.toResponse(club, counts.get(club.id) ?? 0),
      ),
      total,
      page,
      limit,
    };
  }

  async findOne(id: string, companyId: string) {
    const club = await this.prisma.club.findFirst({
      where: { id, companyId },
      include: clubInclude,
    });
    if (!club) throw new NotFoundException("Clube não encontrado");
    const counts = await this.subscriptionService.countByClub(companyId, [id]);
    return this.toResponse(club, counts.get(id) ?? 0);
  }

  async update(id: string, dto: UpdateClubDto, companyId: string) {
    await this.findOne(id, companyId);
    const { benefits, prices, applyToCurrent, ...data } = dto;
    if (benefits) await this.ensureBenefits(benefits, companyId);
    if (prices) this.ensurePrices(prices);
    try {
      await this.prisma.$transaction(
        async (tx) => {
          await tx.club.update({
            where: { id },
            data: {
              ...data,
              ...(data.name !== undefined && {
                normalizedName: normalizeForSearch(data.name),
              }),
              ...(benefits && {
                benefits: { deleteMany: {}, create: this.toBenefits(benefits) },
              }),
              ...(prices && { prices: { deleteMany: {}, create: prices } }),
              updatedAt: new Date(),
            },
          });
          if (applyToCurrent) {
            await this.subscriptionService.applyClubToCurrent(tx, id);
          }
        },
        // Uma versão nova das regras para cada assinante.
        { timeout: LONG_TRANSACTION_TIMEOUT_MS },
      );
    } catch (error) {
      throw this.mapUniqueViolation(error);
    }
    return this.findOne(id, companyId);
  }

  async settings(companyId: string): Promise<ClubSettingsDto> {
    const settings = await this.prisma.clubSettings.findUnique({
      where: { companyId },
      select: { toleranceDays: true },
    });
    return settings ?? { toleranceDays: DEFAULT_TOLERANCE_DAYS };
  }

  saveSettings(
    { toleranceDays }: ClubSettingsDto,
    companyId: string,
  ): Promise<ClubSettingsDto> {
    return this.prisma.clubSettings.upsert({
      where: { companyId },
      create: { companyId, toleranceDays },
      update: { toleranceDays, updatedAt: new Date() },
      select: { toleranceDays: true },
    });
  }

  private async ensureBenefits(benefits: ClubBenefitDto[], companyId: string) {
    for (const { allServices, serviceIds } of benefits) {
      if (allServices !== (serviceIds.length === 0)) {
        throw new BadRequestException(
          "Escolha os serviços do benefício, ou marque todos os serviços",
        );
      }
    }
    for (const id of new Set(benefits.flatMap((b) => b.serviceIds))) {
      await this.serviceService.findActive(id, companyId);
    }
  }

  private ensurePrices(prices: ClubPriceDto[]) {
    for (const { billing, months } of prices) {
      if ((billing === "MONTHLY") !== (months === 1)) {
        throw new BadRequestException(
          "O mensal é de 1 mês, e o adiantado, de 2 a 24 meses",
        );
      }
    }
    if (new Set(prices.map((price) => price.months)).size !== prices.length) {
      throw new BadRequestException(
        "Cada prazo pode ter um preço só: há prazos repetidos",
      );
    }
  }

  private toBenefits(benefits: ClubBenefitDto[]) {
    return benefits.map(
      ({ allServices, serviceIds, quantity, period }, position) => ({
        allServices,
        quantity: quantity ?? null,
        period,
        position,
        services: { create: serviceIds.map((serviceId) => ({ serviceId })) },
      }),
    );
  }

  private toResponse(club: ClubRow, activeSubscribers: number) {
    return {
      id: club.id,
      name: club.name,
      description: club.description,
      weekDays: club.weekDays,
      commissionPercent: club.commissionPercent.toFixed(2),
      showInApp: club.showInApp,
      isActive: club.isActive,
      activeSubscribers,
      benefits: club.benefits.map((benefit) => ({
        id: benefit.id,
        allServices: benefit.allServices,
        services: benefit.services.map(({ service }) => service),
        quantity: benefit.quantity,
        period: benefit.period,
      })),
      prices: club.prices.map(({ id, billing, months, monthlyPrice }) => ({
        id,
        billing,
        months,
        monthlyPrice: monthlyPrice.toFixed(2),
      })),
    };
  }

  private mapUniqueViolation(error: unknown): unknown {
    return isUniqueConstraintViolation(error)
      ? new ConflictException("Já existe um clube com este nome")
      : error;
  }
}
