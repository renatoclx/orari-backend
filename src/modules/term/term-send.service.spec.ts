import { BadRequestException, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminUser,
  COMPANY_ID,
} from "../../../test/fixtures/authenticated-users";
import { JOB_QUEUE } from "../../common/jobs/job-queue";
import { PrismaService } from "../../prisma/prisma.service";
import { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import { AuditService } from "../audit/audit.service";
import { CompanyAccessService } from "../company-access/company-access.service";
import { PeopleService } from "../people/people.service";
import { SendTermsDto } from "./dto/send-terms.dto";
import { TermSendService } from "./term-send.service";
import { TermSignService } from "./term-sign.service";

const crypto = new AnamnesisCryptoService({
  getOrThrow: () => "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
} as unknown as ConfigService);

const variable = (key: string) => ({
  type: "placeholder",
  attrs: { source: "variable", key },
});
const field = (key: string) => ({
  type: "placeholder",
  attrs: { source: "field", key },
});
const doc = (...inline: unknown[]) => ({
  type: "doc",
  content: [{ type: "paragraph", content: inline }],
});

const version = (
  id: string,
  title: string,
  fields: unknown[],
  body: unknown,
) => ({
  id: `v-${id}`,
  title,
  subtitle: null,
  body,
  fields,
  checkItems: [{ key: "aceite", label: "Li e concordo" }],
  template: { id },
});
const returnField = {
  key: "retorno",
  label: "Data do retorno",
  type: "DATE",
  required: true,
};
const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const templates = [
  {
    id: T1,
    versions: [
      version(
        T1,
        "Termo A",
        [returnField],
        doc(variable("client.name"), field("retorno")),
      ),
    ],
  },
  {
    id: T2,
    versions: [
      version(
        T2,
        "Termo B",
        [{ ...returnField, key: "volta", required: false }],
        doc(variable("professional.name"), field("volta")),
      ),
    ],
  },
];

const clientPerson = {
  id: "client-1",
  type: "CLIENT",
  deletedAt: null,
  clientAccountId: null as string | null,
  name: "Maria Souza",
  document: "12345678901",
  birthDate: new Date("1990-05-17T00:00:00Z"),
  principalContact: { phone: "81999998888", email: "m@x.com" },
  principalAddress: null,
};
const professionalPerson = {
  id: "prof-1",
  type: "PROFESSIONAL",
  deletedAt: null,
  name: "Dra. Ana",
  professionalRegistration: "Coren 123",
  principalContact: null,
  principalAddress: null,
};

// Forma do conteúdo congelado, para tipar a leitura nos testes.
type Content = {
  client: unknown;
  professional: unknown;
  fields: unknown;
  checkItems: unknown;
  body: { content: { content: unknown[] }[] };
};

const dateKey = "DATE:data do retorno";
const dto: SendTermsDto = {
  clientId: "client-1",
  professionalId: "prof-1",
  templateIds: [T1, T2],
  fieldValues: { [dateKey]: "2026-12-20" },
};

describe("TermSendService", () => {
  let service: TermSendService;
  const prismaMock = {
    $transaction: vi.fn((fn: (tx: unknown) => unknown) => fn(prismaMock)),
    termTemplate: { findMany: vi.fn() },
    company: { findUniqueOrThrow: vi.fn() },
    termDocument: { create: vi.fn() },
    people: { findFirst: vi.fn() },
  };
  const queueMock = { enqueue: vi.fn() };
  const peopleMock = { findDetail: vi.fn() };
  const auditMock = { record: vi.fn() };
  const signMock = { signAsProfessional: vi.fn() };
  const accessMock = { can: vi.fn() };

  beforeEach(async () => {
    vi.resetAllMocks();
    prismaMock.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
      fn(prismaMock),
    );
    peopleMock.findDetail.mockImplementation((id: string) =>
      id === "client-1"
        ? Promise.resolve(clientPerson)
        : id === "prof-1"
          ? Promise.resolve(professionalPerson)
          : Promise.reject(new NotFoundException("Pessoa não encontrada")),
    );
    accessMock.can.mockResolvedValue(true);
    prismaMock.termTemplate.findMany.mockResolvedValue(templates);
    prismaMock.company.findUniqueOrThrow.mockResolvedValue({
      corporateReason: "Clínica LTDA",
      fantasyName: "Clínica Aurora",
      document: "12345678000190",
      timezone: "America/Sao_Paulo",
      contacts: [],
      addresses: [],
    });
    let n = 0;
    prismaMock.termDocument.create.mockImplementation(
      ({ data }: { data: { title: string } }) =>
        Promise.resolve({
          id: `doc-${++n}`,
          title: data.title,
          status: "AWAITING_BOTH",
        }),
    );
    const module = await Test.createTestingModule({
      providers: [
        TermSendService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: PeopleService, useValue: peopleMock },
        { provide: AuditService, useValue: auditMock },
        { provide: AnamnesisCryptoService, useValue: crypto },
        { provide: TermSignService, useValue: signMock },
        { provide: CompanyAccessService, useValue: accessMock },
        { provide: JOB_QUEUE, useValue: queueMock },
      ],
    }).compile();
    service = module.get(TermSendService);
  });

  describe("send", () => {
    it("cria uma tarefa de aviso por documento, na mesma transação", async () => {
      await service.send(dto, adminUser);
      expect(queueMock.enqueue).toHaveBeenCalledTimes(2);
      expect(queueMock.enqueue).toHaveBeenNthCalledWith(
        1,
        "term.notify",
        { documentId: "doc-1" },
        prismaMock,
      );
      expect(queueMock.enqueue).toHaveBeenNthCalledWith(
        2,
        "term.notify",
        { documentId: "doc-2" },
        prismaMock,
      );
    });

    it("grava um documento por modelo (mesmo lote), cifrado e preenchido, e audita cada um", async () => {
      const result = await service.send(dto, adminUser, "10.0.0.1", "UA");

      expect(result.documents).toEqual([
        { id: "doc-1", title: "Termo A", status: "AWAITING_BOTH" },
        { id: "doc-2", title: "Termo B", status: "AWAITING_BOTH" },
      ]);
      const [first, second] = prismaMock.termDocument.create.mock.calls.map(
        (call) => (call[0] as { data: Record<string, string> }).data,
      );
      expect(first).toMatchObject({
        companyId: COMPANY_ID,
        clientId: "client-1",
        professionalId: "prof-1",
        templateVersionId: `v-${T1}`,
        batchId: result.batchId,
        title: "Termo A",
        sentById: adminUser.id,
      });
      expect(second.batchId).toBe(result.batchId);

      const content = JSON.parse(crypto.decrypt(first.content)) as Content;
      expect(content.client).toEqual({
        name: "Maria Souza",
        document: "12345678901",
        birthDate: "1990-05-17",
      });
      expect(content.professional).toEqual({
        name: "Dra. Ana",
        registration: "Coren 123",
      });
      // Rótulo e tipo congelados junto do valor enviado.
      expect(content.fields).toEqual([
        {
          mergeKey: dateKey,
          label: "Data do retorno",
          type: "DATE",
          value: "2026-12-20",
        },
      ]);
      expect(content).not.toHaveProperty("fieldValues");
      expect(content.checkItems).toEqual([
        { key: "aceite", label: "Li e concordo" },
      ]);
      expect(content.body.content[0].content).toEqual([
        { type: "text", text: "Maria Souza" },
        { type: "text", text: "20/12/2026" },
      ]);
      // Campo "Data do retorno" de outro modelo recebe o mesmo valor.
      const second2 = JSON.parse(crypto.decrypt(second.content)) as Content;
      expect(second2.body.content[0].content[1]).toEqual({
        type: "text",
        text: "20/12/2026",
      });

      expect(auditMock.record).toHaveBeenCalledTimes(2);
      expect(auditMock.record).toHaveBeenCalledWith(
        {
          companyId: COMPANY_ID,
          userId: adminUser.id,
          action: "TERM_SENT",
          entityType: "TERM",
          entityId: "doc-1",
          clientId: "client-1",
          ip: "10.0.0.1",
        },
        prismaMock,
      );
      expect(signMock.signAsProfessional).not.toHaveBeenCalled();
    });

    it("cada documento congela só os campos do próprio modelo", async () => {
      // Dois modelos com campos diferentes (sem rótulo em comum).
      prismaMock.termTemplate.findMany.mockResolvedValue([
        templates[0],
        {
          id: T2,
          versions: [
            version(
              T2,
              "Termo B",
              [
                {
                  key: "area",
                  label: "Área tratada",
                  type: "TEXT",
                  required: true,
                },
              ],
              doc(field("area")),
            ),
          ],
        },
      ]);
      const areaKey = "TEXT:area tratada";

      await service.send(
        {
          ...dto,
          fieldValues: { [dateKey]: "2026-12-20", [areaKey]: "Rosto" },
        },
        adminUser,
      );

      const [first, second] = prismaMock.termDocument.create.mock.calls.map(
        (call) =>
          JSON.parse(
            crypto.decrypt(
              (call[0] as { data: { content: string } }).data.content,
            ),
          ) as Content,
      );
      expect(first.fields).toEqual([
        {
          mergeKey: dateKey,
          label: "Data do retorno",
          type: "DATE",
          value: "2026-12-20",
        },
      ]);
      expect(second.fields).toEqual([
        {
          mergeKey: areaKey,
          label: "Área tratada",
          type: "TEXT",
          value: "Rosto",
        },
      ]);
    });

    it("com signNow assina cada documento como profissional e devolve a nova situação", async () => {
      signMock.signAsProfessional.mockResolvedValue("AWAITING_CLIENT");

      const result = await service.send(
        { ...dto, signNow: true },
        adminUser,
        "10.0.0.1",
        "UA",
      );

      expect(signMock.signAsProfessional).toHaveBeenCalledWith(
        prismaMock,
        "doc-1",
        adminUser,
        "10.0.0.1",
        "UA",
      );
      expect(result.documents.map((d) => d.status)).toEqual([
        "AWAITING_CLIENT",
        "AWAITING_CLIENT",
      ]);
    });

    it("signNow sem a ação Edita em Termos: 403 antes de gravar qualquer coisa", async () => {
      accessMock.can.mockResolvedValue(false);

      await expect(
        service.send({ ...dto, signNow: true }, adminUser),
      ).rejects.toMatchObject({
        status: 403,
        response: {
          code: "FEATURE_NOT_IN_PLAN",
          message: "Esta funcionalidade não está disponível para a sua empresa",
        },
      });
      expect(accessMock.can).toHaveBeenCalledWith(COMPANY_ID, "terms", "edit");
      expect(prismaMock.termDocument.create).not.toHaveBeenCalled();
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("sem signNow não consulta a ação Edita", async () => {
      accessMock.can.mockResolvedValue(false);
      await service.send(dto, adminUser);
      expect(accessMock.can).not.toHaveBeenCalled();
    });

    it("cliente inexistente, de outro tipo ou inativo: 404", async () => {
      await expect(
        service.send({ ...dto, clientId: "x" }, adminUser),
      ).rejects.toThrow(new NotFoundException("Cliente não encontrado"));
      peopleMock.findDetail.mockResolvedValueOnce({
        ...clientPerson,
        type: "EMPLOYEE",
      });
      await expect(service.send(dto, adminUser)).rejects.toThrow(
        "Cliente não encontrado",
      );
      peopleMock.findDetail.mockResolvedValueOnce({
        ...clientPerson,
        deletedAt: new Date(),
      });
      await expect(service.send(dto, adminUser)).rejects.toThrow(
        "Cliente não encontrado",
      );
    });

    it("profissional inexistente ou de outro tipo: 404", async () => {
      await expect(
        service.send({ ...dto, professionalId: "x" }, adminUser),
      ).rejects.toThrow(new NotFoundException("Profissional não encontrado"));
      peopleMock.findDetail
        .mockResolvedValueOnce(clientPerson)
        .mockResolvedValueOnce({ ...professionalPerson, type: "CLIENT" });
      await expect(service.send(dto, adminUser)).rejects.toThrow(
        "Profissional não encontrado",
      );
    });

    it("modelo inativo, inexistente ou de outra empresa: 404", async () => {
      prismaMock.termTemplate.findMany.mockResolvedValue([templates[0]]);
      await expect(service.send(dto, adminUser)).rejects.toThrow(
        new NotFoundException("Modelo de documento não encontrado"),
      );
      expect(prismaMock.termTemplate.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: { in: dto.templateIds },
            companyId: COMPANY_ID,
            isActive: true,
          },
        }),
      );
    });

    it("cliente sem CPF ou sem nascimento: 400", async () => {
      for (const missing of [{ document: null }, { birthDate: null }]) {
        peopleMock.findDetail
          .mockResolvedValueOnce({ ...clientPerson, ...missing })
          .mockResolvedValueOnce(professionalPerson);
        await expect(service.send(dto, adminUser)).rejects.toThrow(
          new BadRequestException(
            "Cadastre o CPF e a data de nascimento do cliente antes de enviar",
          ),
        );
      }
    });

    it("campo obrigatório vazio: 400 com os rótulos", async () => {
      await expect(
        service.send({ ...dto, fieldValues: { [dateKey]: "  " } }, adminUser),
      ).rejects.toThrow(new BadRequestException("Preencha: Data do retorno"));
    });

    it("data inexistente: 400", async () => {
      await expect(
        service.send(
          { ...dto, fieldValues: { [dateKey]: "2026-02-31" } },
          adminUser,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it("variável sem valor no cadastro: 400 com os rótulos e nada gravado", async () => {
      peopleMock.findDetail
        .mockResolvedValueOnce(clientPerson)
        .mockResolvedValueOnce({ ...professionalPerson, name: "" });
      await expect(service.send(dto, adminUser)).rejects.toMatchObject({
        message: "Falta no cadastro: Nome do profissional",
        response: expect.objectContaining({
          missingFields: ["professional.name"],
        }) as unknown,
      });
      expect(prismaMock.termDocument.create).not.toHaveBeenCalled();
    });

    it("dados faltando: devolve missingFields sem repetição, na ordem das variáveis", async () => {
      // Variável repetida entre os modelos e fora da ordem da lista.
      prismaMock.termTemplate.findMany.mockResolvedValue([
        {
          id: T1,
          versions: [
            version(
              T1,
              "Termo A",
              [],
              doc(
                variable("professional.registration"),
                variable("company.city"),
              ),
            ),
          ],
        },
        {
          id: T2,
          versions: [
            version(
              T2,
              "Termo B",
              [],
              doc(variable("company.city"), variable("client.email")),
            ),
          ],
        },
      ]);
      peopleMock.findDetail
        .mockResolvedValueOnce({ ...clientPerson, principalContact: null })
        .mockResolvedValueOnce({
          ...professionalPerson,
          professionalRegistration: null,
        });

      const error = await service
        .send({ ...dto, fieldValues: {} }, adminUser)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getStatus()).toBe(400);
      expect((error as BadRequestException).getResponse()).toEqual({
        statusCode: 400,
        error: "Bad Request",
        message:
          "Falta no cadastro: E-mail do cliente, Cidade/UF da empresa, Registro profissional",
        missingFields: [
          "client.email",
          "company.city",
          "professional.registration",
        ],
      });
    });
  });

  describe("preview", () => {
    it("devolve o texto preenchido de cada modelo sem gravar nada", async () => {
      const { items: result } = await service.preview(dto, adminUser);

      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({
        templateId: T1,
        title: "Termo A",
        subtitle: null,
        checkItems: [{ key: "aceite", label: "Li e concordo" }],
      });
      expect(result[0].body.content[0]).toEqual({
        type: "paragraph",
        content: [
          { type: "text", text: "Maria Souza" },
          { type: "text", text: "20/12/2026" },
        ],
      });
      expect(prismaMock.termDocument.create).not.toHaveBeenCalled();
      expect(auditMock.record).not.toHaveBeenCalled();
    });

    it("informa se o cliente já tem acesso ao app", async () => {
      expect((await service.preview(dto, adminUser)).clientHasApp).toBe(false);

      peopleMock.findDetail.mockImplementation((id: string) =>
        Promise.resolve(
          id === "client-1"
            ? { ...clientPerson, clientAccountId: "account-1" }
            : professionalPerson,
        ),
      );
      expect((await service.preview(dto, adminUser)).clientHasApp).toBe(true);
    });
  });

  describe("mergedFields", () => {
    it("junta os campos dos modelos ativos", async () => {
      const result = await service.mergedFields([T1, T2], adminUser);
      expect(result).toEqual([
        {
          mergeKey: dateKey,
          label: "Data do retorno",
          type: "DATE",
          required: true,
        },
      ]);
    });

    it("id inválido, inativo ou de outra empresa: 404", async () => {
      prismaMock.termTemplate.findMany.mockResolvedValue([templates[0]]);
      await expect(service.mergedFields([T1, T2], adminUser)).rejects.toThrow(
        new NotFoundException("Modelo de documento não encontrado"),
      );
    });
  });
});
