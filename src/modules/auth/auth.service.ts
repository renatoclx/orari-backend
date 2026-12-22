import { randomBytes, createHash } from "node:crypto";
import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { JwtService } from "@nestjs/jwt";
import * as bcrypt from "bcrypt";
import ms, { type StringValue } from "ms";
import {
  type CompanySegment,
  PeopleType,
  UserType,
} from "../../../generated/prisma/enums";
import { USER_EVENTS } from "../../common/events/user-events";
import { PrismaService } from "../../prisma/prisma.service";
import { CompanyService } from "../company/company.service";
import {
  CompanyAccessService,
  type FeatureAccessEntry,
} from "../company-access/company-access.service";
import {
  SubscriptionService,
  type SubscriptionSummary,
} from "../subscription/subscription.service";
import { UserService } from "../user/user.service";
import { ChangePasswordDto } from "./dto/change-password.dto";
import { LoginDto } from "./dto/login.dto";
import { ProfessionalLoginDto } from "./dto/professional-login.dto";
import { normalizePortalPhone } from "../portal/portal-phone";
import { RefreshTokenDto } from "./dto/refresh-token.dto";
import { JwtPayload } from "./jwt-payload.interface";

/**
 * Hash bcrypt de um texto qualquer, com o mesmo custo das senhas. Quando o
 * e-mail não existe, a senha é comparada com ele para o login levar o mesmo
 * tempo nos dois casos: sem isso, a resposta mais rápida revelaria quais
 * e-mails têm conta.
 */
const TIMING_PLACEHOLDER_HASH =
  "$2b$10$XmRU9YoHggPHKfhUuaInaOJmQbcemEM0nCmq9lkAKJq6Wd6tLdsnq";

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

// Resposta do GET /auth/me: quem está logado e em qual empresa.
export interface MeResponse {
  id: string;
  name: string;
  email: string;
  type: UserType;
  // Profissional vinculado ativo (o front mostra o menu de anamnese por ele); null se não houver
  // ou se o vínculo for com um funcionário.
  professional: { id: string; name: string } | null;
  // Pessoa vinculada ativa, profissional ou funcionário, com o cargo (base do controle de acesso por função).
  person: {
    id: string;
    name: string;
    type: PeopleType;
    profession: string | null;
  } | null;
  company: {
    id: string;
    // Nome fantasia; sem ele, a razão social.
    name: string;
    // O front exibe os horários da agenda no fuso da empresa.
    timezone: string;
    logoUrl: string | null;
    // Define o visual do sistema (cores e logo).
    segment: CompanySegment;
  };
  // O que a empresa do usuário enxerga; o front esconde menus e botões por aqui.
  access: { features: FeatureAccessEntry[] };
  // Situação da assinatura (a faixa de aviso e o somente leitura da tela); null
  // quando a empresa não tem assinatura e para o SUPER_ADMIN.
  subscription: SubscriptionSummary | null;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly userService: UserService,
    private readonly companyService: CompanyService,
    private readonly companyAccessService: CompanyAccessService,
    private readonly subscriptionService: SubscriptionService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
    private readonly events: EventEmitter2,
  ) {}

  async login(dto: LoginDto): Promise<AuthTokens> {
    const user = await this.userService.findByEmailWithPassword(dto.email);

    // Verifica se o password enviado corresponde ao bcrypt já registrado. A
    // comparação roda mesmo sem usuário (ver TIMING_PLACEHOLDER_HASH).
    const passwordMatches = await bcrypt.compare(
      dto.password,
      user?.password ?? TIMING_PLACEHOLDER_HASH,
    );
    if (!user || !passwordMatches) {
      throw new UnauthorizedException("Credenciais inválidas");
    }

    // Mesma mensagem genérica: não revela a quem tenta logar que a empresa está inativa.
    const companyIsActive = await this.companyService.isActive(user.companyId);
    if (!companyIsActive) {
      throw new UnauthorizedException("Credenciais inválidas");
    }

    // O profissional entra só pelo app (professionalLogin). A recusa vem depois
    // da senha conferida: quem erra a senha recebe a mensagem genérica.
    if (user.type === UserType.PROFESSIONAL) {
      throw new ForbiddenException(
        "Profissionais entram pelo aplicativo do Orari, não pelo sistema web.",
      );
    }

    return this.signedIn(user);
  }

  /**
   * Entrada do usuário PROFESSIONAL pelo telefone ou pelo e-mail (o app). Mesma resposta
   * genérica do login por e-mail: não revela se o telefone tem acesso, e a
   * comparação roda mesmo sem usuário (ver TIMING_PLACEHOLDER_HASH).
   */
  async professionalLogin(dto: ProfessionalLoginDto): Promise<AuthTokens> {
    const login = dto.login.trim();
    // Com "@" é e-mail; sem, telefone (só os dígitos; fora do formato, nem consulta).
    let user: Awaited<
      ReturnType<UserService["findProfessionalByEmailWithPassword"]>
    > = null;
    if (login.includes("@")) {
      user = await this.userService.findProfessionalByEmailWithPassword(login);
    } else {
      const phone = normalizePortalPhone(login);
      if (phone) {
        user =
          await this.userService.findProfessionalByPhoneWithPassword(phone);
      }
    }

    const passwordMatches = await bcrypt.compare(
      dto.password,
      user?.password ?? TIMING_PLACEHOLDER_HASH,
    );
    if (!user || !passwordMatches) {
      throw new UnauthorizedException("Credenciais inválidas");
    }
    if (!(await this.companyService.isActive(user.companyId))) {
      throw new UnauthorizedException("Credenciais inválidas");
    }

    return this.signedIn(user);
  }

  // Entrou: anuncia (as boas-vindas do primeiro acesso escutam) e emite os tokens.
  private signedIn(user: { id: string; email: string }): Promise<AuthTokens> {
    this.events.emit(USER_EVENTS.loggedIn, { userId: user.id });
    return this.issueTokens(user.id, user.email);
  }

  /** Troca da própria senha (ver UserService.changeOwnPassword). */
  changePassword(userId: string, dto: ChangePasswordDto): Promise<void> {
    return this.userService.changeOwnPassword(
      userId,
      dto.currentPassword,
      dto.newPassword,
    );
  }

  /**
   * Perfil do usuário autenticado, para o front montar a sessão. O usuário já
   * foi validado pelo JwtStrategy; se tiver sido excluído nesse meio tempo,
   * responde 401, como um token inválido.
   */
  async me(userId: string): Promise<MeResponse> {
    const profile = await this.userService.findProfile(userId);
    if (!profile) {
      throw new UnauthorizedException();
    }

    const { company, people, ...user } = profile;
    const activePerson = people && !people.deletedAt ? people : null;

    return {
      ...user,
      // Pessoa inativa não conta como vínculo; só o profissional dá acesso à anamnese.
      professional:
        activePerson?.type === PeopleType.PROFESSIONAL
          ? { id: activePerson.id, name: activePerson.name }
          : null,
      person: activePerson
        ? {
            id: activePerson.id,
            name: activePerson.name,
            type: activePerson.type,
            profession: activePerson.profession,
          }
        : null,
      company: {
        id: company.id,
        name: company.fantasyName ?? company.corporateReason,
        timezone: company.timezone,
        logoUrl: company.logoUrl,
        segment: company.segment,
      },
      access: {
        features: await this.companyAccessService.findForUser(
          user.type,
          company.id,
        ),
      },
      subscription:
        user.type === UserType.SUPER_ADMIN
          ? null
          : await this.subscriptionService.summaryOf(company.id),
    };
  }

  /**
   * Troca um refresh token válido por um novo par de tokens. O refresh token
   * usado é revogado nesse momento (rotação): cada token serve uma única vez.
   */
  async refresh(dto: RefreshTokenDto): Promise<AuthTokens> {
    const tokenHash = this.hashToken(dto.refreshToken);
    const now = new Date();

    // Conferir e revogar no mesmo comando: com duas requisições usando o mesmo
    // token ao mesmo tempo, só a primeira encontra o token ainda válido. Ler e
    // revogar em passos separados deixaria as duas passarem. Revogado já aqui,
    // o token não é reaproveitado mesmo que as checagens abaixo falhem.
    const { count } = await this.prisma.refreshToken.updateMany({
      where: { tokenHash, revokedAt: null, expiresAt: { gt: now } },
      data: { revokedAt: now },
    });
    if (count === 0) {
      throw new UnauthorizedException("Refresh token inválido");
    }

    const { userId } = await this.prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash },
      select: { userId: true },
    });
    const user = await this.userService.findActiveById(userId);
    if (!user || !(await this.companyService.isActive(user.companyId))) {
      throw new UnauthorizedException("Refresh token inválido");
    }

    return this.issueTokens(user.id, user.email);
  }

  /** Revoga o refresh token informado. Idempotente: token inexistente ou já revogado não é erro. */
  async logout(dto: RefreshTokenDto): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash: this.hashToken(dto.refreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async issueTokens(
    userId: string,
    email: string,
  ): Promise<AuthTokens> {
    const payload: JwtPayload = { sub: userId, email };
    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(payload),
      this.createRefreshToken(userId),
    ]);

    return { accessToken, refreshToken };
  }

  // Token opaco (não é JWT): só o hash é persistido, e o valor bruto é devolvido uma única vez.
  private async createRefreshToken(userId: string): Promise<string> {
    const rawToken = randomBytes(64).toString("hex");
    const expiresIn = this.configService.get<string>(
      "JWT_REFRESH_EXPIRES_IN",
    ) as StringValue;

    await this.prisma.refreshToken.create({
      data: {
        userId,
        tokenHash: this.hashToken(rawToken),
        expiresAt: new Date(Date.now() + ms(expiresIn)),
      },
    });

    return rawToken;
  }

  // SHA-256: o token já tem entropia alta (512 bits), então não precisa do
  // hash lento do bcrypt — e um hash determinístico permite buscar por igualdade.
  private hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }
}
