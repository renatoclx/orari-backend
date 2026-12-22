import { DEFAULT_EXPENSE_CATEGORIES } from "../expense-category/expense-category.service";
import { normalizeForSearch } from "../../common/text/normalize-for-search";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Company, Prisma } from "../../../generated/prisma/client";
import {
  isSuperAdmin,
  resolveCompanyScope,
} from "../../common/authorization/company-scope";
import { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { detectImageExtension } from "../../common/storage/image-type";
import { LocalFileStorage } from "../../common/storage/local-file-storage.service";
import { PaginatedResult } from "../../common/interfaces/paginated-result.interface";
import {
  PLAN_LIMITS,
  planFeatureAccessRows,
} from "../company-access/plan-templates";
import { planOfSegment } from "../company-access/segment-plan";
import { isUniqueConstraintViolation } from "../../prisma/prisma-errors";
import { PrismaService } from "../../prisma/prisma.service";
import { CityService } from "../city/city.service";
import { CompanyAddressDto } from "./dto/company-address.dto";
import { CreateCompanyDto } from "./dto/create-company.dto";
import {
  FindCompaniesQueryDto,
  type CompanySortKey,
} from "./dto/find-companies-query.dto";
import { UpdateCompanyDto } from "./dto/update-company.dto";
import { UpdateOwnCompanyDto } from "./dto/update-own-company.dto";
import { buildOrderBy, type SortDir } from "../../common/sort/build-order-by";
import { activeFlagFirst, nullsLast } from "../../common/sort/common-orders";

// Pasta das logos dentro do armazenamento de arquivos (servida em /uploads/companies).
const LOGO_FOLDER = "companies";
const LOGO_PUBLIC_PREFIX = `/uploads/${LOGO_FOLDER}/`;

/**
 * Empresas não são excluídas: são inativadas (ver docs/business-rules/empresa-e-acesso.md).
 * Escrita é exclusiva do SUPER_ADMIN (garantido por @Roles no controller);
 * os demais tipos só enxergam a própria empresa.
 */
// Ordem por coluna da listagem (painel SUPER_ADMIN); nome fantasia vazio vai
// para o fim e o status desempata pela razão social.
const COMPANY_ORDER: Record<
  CompanySortKey,
  (dir: SortDir) => Prisma.CompanyOrderByWithRelationInput[]
> = {
  corporateReason: (dir) => [{ corporateReason: dir }],
  fantasyName: (dir) => [nullsLast("fantasyName", dir)],
  document: (dir) => [{ document: dir }],
  subdomain: (dir) => [{ subdomain: dir }],
  status: (dir) => [activeFlagFirst(dir), { corporateReason: "asc" }],
};

// Endereço principal da empresa, no mesmo formato do endereço principal das pessoas.
const principalAddressSelect = {
  id: true,
  type: true,
  cep: true,
  street: true,
  neighborhood: true,
  number: true,
  complement: true,
  city: {
    select: { id: true, name: true, state: { select: { acronym: true } } },
  },
} satisfies Prisma.AddressSelect;

const principalAddressInclude = {
  addresses: {
    where: { isPrincipal: true, deletedAt: null },
    select: principalAddressSelect,
    take: 1,
  },
} satisfies Prisma.CompanyInclude;

type CompanyWithAddress = Company & {
  address: Prisma.AddressGetPayload<{
    select: typeof principalAddressSelect;
  }> | null;
};

@Injectable()
export class CompanyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: LocalFileStorage,
    private readonly cityService: CityService,
  ) {}

  async create(dto: CreateCompanyDto): Promise<Company> {
    // A empresa nasce com os acessos e limites do segmento; o SUPER_ADMIN ajusta depois.
    const plan = planOfSegment(dto.segment);
    try {
      return await this.prisma.company.create({
        data: {
          ...dto,
          featureAccess: { create: planFeatureAccessRows(plan) },
          limit: { create: PLAN_LIMITS[plan] },
          // Categorias de despesa iniciais das contas a pagar (editáveis).
          expenseCategories: {
            create: DEFAULT_EXPENSE_CATEGORIES.map((name) => ({
              name,
              normalizedName: normalizeForSearch(name),
            })),
          },
        },
      });
    } catch (error) {
      throw this.mapUniqueViolation(error);
    }
  }

  // Busca todas as empresas e retorna a interface genérica baseada na empresa.
  async findAll(
    { page, limit, isActive, sortBy, sortDir }: FindCompaniesQueryDto,
    currentUser: AuthenticatedUser,
  ): Promise<PaginatedResult<Company>> {
    // O filtro por status só faz sentido para quem enxerga várias empresas.
    if (isActive !== undefined && !isSuperAdmin(currentUser)) {
      throw new ForbiddenException(
        "Apenas SUPER_ADMIN pode filtrar empresas por status",
      );
    }

    const where: Prisma.CompanyWhereInput = {
      id: resolveCompanyScope(currentUser),
      isActive,
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.company.findMany({
        where,
        orderBy: buildOrderBy(
          COMPANY_ORDER,
          sortBy,
          sortDir,
          "corporateReason",
        ),
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.company.count({ where }),
    ]);

    return { items, total, page, limit };
  }

  /**
   * Busca uma empresa visível ao usuário. Para quem não é SUPER_ADMIN, outra
   * empresa responde 404 (e não 403) para não revelar que o id existe.
   */
  async findOne(
    id: string,
    currentUser: AuthenticatedUser,
  ): Promise<CompanyWithAddress> {
    if (!isSuperAdmin(currentUser) && id !== currentUser.companyId) {
      throw new NotFoundException("Empresa não encontrada");
    }

    return this.findWithAddress(id);
  }

  /**
   * Garante que a empresa existe e está ativa. Usado quando o SUPER_ADMIN atua
   * sobre dados de outra empresa: os dados de uma empresa inativa ficam
   * inacessíveis até a reativação.
   */
  async findActive(id: string): Promise<Company> {
    const company = await this.prisma.company.findFirst({
      where: { id, isActive: true },
    });

    if (!company) {
      throw new NotFoundException("Empresa não encontrada ou inativa");
    }

    return company;
  }

  // Fuso em que os horários da empresa devem ser interpretados.
  async getTimeZone(id: string): Promise<string> {
    const company = await this.prisma.company.findUnique({
      where: { id },
      select: { timezone: true },
    });

    if (!company) {
      throw new NotFoundException("Empresa não encontrada");
    }

    return company.timezone;
  }

  // Consulta usada pela autenticação a cada requisição.
  async isActive(id: string): Promise<boolean> {
    const company = await this.prisma.company.findUnique({
      where: { id },
      select: { isActive: true },
    });

    return company?.isActive ?? false;
  }

  async update(
    id: string,
    dto: UpdateCompanyDto,
    currentUser: AuthenticatedUser,
  ): Promise<Company> {
    // Inativar a própria empresa derrubaria o acesso do próprio SUPER_ADMIN.
    if (dto.isActive === false && id === currentUser.companyId) {
      throw new ForbiddenException("Não é possível inativar a própria empresa");
    }

    await this.findById(id);

    try {
      const update = this.prisma.company.update({
        where: { id },
        data: { ...dto, updatedAt: new Date() },
      });
      if (!dto.segment) return await update;
      // O plano (interno) acompanha o segmento, se houver assinatura. Acessos,
      // limites e preço não mudam sozinhos: o SUPER_ADMIN confirma na tela.
      const [company] = await this.prisma.$transaction([
        update,
        this.prisma.companySubscription.updateMany({
          where: { companyId: id },
          data: { plan: planOfSegment(dto.segment) },
        }),
      ]);
      return company;
    } catch (error) {
      throw this.mapUniqueViolation(error);
    }
  }

  /**
   * O administrador altera a própria empresa, identificada pelo token (nunca
   * pela URL): nome fantasia e endereço principal. O que não vier no corpo não
   * é alterado.
   */
  async updateOwn(
    companyId: string,
    dto: UpdateOwnCompanyDto,
  ): Promise<CompanyWithAddress> {
    const company = await this.findWithAddress(companyId);
    if (dto.fantasyName === undefined && dto.address === undefined) {
      return company;
    }

    // A cidade é conferida antes de qualquer gravação: erro não deixa o
    // nome alterado e o endereço não.
    if (dto.address) {
      await this.cityService.findOne(dto.address.cityId);
    }
    if (dto.fantasyName !== undefined) {
      await this.prisma.company.update({
        where: { id: companyId },
        data: { fantasyName: dto.fantasyName, updatedAt: new Date() },
      });
    }
    if (dto.address !== undefined) {
      await this.writePrincipalAddress(
        companyId,
        company.address?.id,
        dto.address,
      );
    }

    return this.findWithAddress(companyId);
  }

  /**
   * Cria, atualiza ou remove o endereço principal. Atualiza o registro que já
   * existe (em vez de recriar) para manter um só principal por empresa, regra
   * garantida também pelo índice único parcial do banco.
   */
  private async writePrincipalAddress(
    companyId: string,
    currentId: string | undefined,
    address: CompanyAddressDto | null,
  ): Promise<void> {
    const now = new Date();
    if (address === null) {
      // Remoção lógica; os termos já emitidos guardam o texto congelado.
      if (currentId) {
        await this.prisma.address.update({
          where: { id: currentId },
          data: { deletedAt: now, updatedAt: now },
        });
      }
      return;
    }

    if (currentId) {
      await this.prisma.address.update({
        where: { id: currentId },
        // Campo opcional que não veio é limpo: o formulário envia o estado todo.
        data: {
          ...address,
          neighborhood: address.neighborhood ?? null,
          complement: address.complement ?? null,
          updatedAt: now,
        },
      });
      return;
    }

    await this.prisma.address.create({
      data: { ...address, type: "MAIN", isPrincipal: true, companyId },
    });
  }

  /**
   * Grava a logo da própria empresa e substitui a anterior. O formato é
   * conferido pelo conteúdo (JPEG ou PNG); o tamanho já foi limitado no upload.
   * O arquivo antigo só é apagado depois que o banco aponta para o novo.
   */
  async updateLogo(companyId: string, content: Buffer): Promise<Company> {
    const company = await this.findById(companyId);

    const extension = detectImageExtension(content);
    if (!extension) {
      throw new BadRequestException("A logo deve ser uma imagem JPEG ou PNG");
    }

    const logoUrl = await this.storage.save(LOGO_FOLDER, content, extension);
    const updated = await this.prisma.company.update({
      where: { id: companyId },
      data: { logoUrl, updatedAt: new Date() },
    });

    await this.removeStoredLogo(company.logoUrl);

    return updated;
  }

  // Remove a logo: limpa o caminho no banco e apaga o arquivo.
  async removeLogo(companyId: string): Promise<void> {
    const company = await this.findById(companyId);
    if (!company.logoUrl) {
      return;
    }

    await this.prisma.company.update({
      where: { id: companyId },
      data: { logoUrl: null, updatedAt: new Date() },
    });
    await this.removeStoredLogo(company.logoUrl);
  }

  /**
   * Só apaga arquivo que está na pasta das logos. O SUPER_ADMIN pode ter
   * gravado no logoUrl uma URL externa, ou até o caminho da foto de uma pessoa:
   * isso nunca deve ser apagado do disco por aqui.
   */
  private async removeStoredLogo(logoUrl: string | null): Promise<void> {
    if (logoUrl?.startsWith(LOGO_PUBLIC_PREFIX)) {
      await this.storage.remove(logoUrl);
    }
  }

  // Empresa com o endereço principal exposto como "address" (null se não houver).
  private async findWithAddress(id: string): Promise<CompanyWithAddress> {
    const found = await this.prisma.company.findUnique({
      where: { id },
      include: principalAddressInclude,
    });

    if (!found) {
      throw new NotFoundException("Empresa não encontrada");
    }

    const { addresses, ...company } = found;
    return { ...company, address: addresses[0] ?? null };
  }

  private async findById(id: string): Promise<Company> {
    const company = await this.prisma.company.findUnique({ where: { id } });

    if (!company) {
      throw new NotFoundException("Empresa não encontrada");
    }

    return company;
  }

  private mapUniqueViolation(error: unknown): unknown {
    return isUniqueConstraintViolation(error)
      ? new ConflictException(
          "Já existe uma empresa com este documento ou subdomínio",
        )
      : error;
  }
}
