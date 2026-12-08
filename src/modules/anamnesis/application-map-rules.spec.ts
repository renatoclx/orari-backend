import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import {
  ApplicationPoint,
  checkApplicationMapHistory,
} from "./application-map-rules";

describe("checkApplicationMapHistory: pontos de consultas anteriores", () => {
  const p = (region: string, date: string) => ({
    x: 10,
    y: 10,
    region,
    dose: 2,
    unit: "U" as const,
    via: "IM" as const,
    color: "#EF4444",
    date,
  });
  const a = p("Corrugador E", "2026-12-01");
  const previous = { points: [a], consultationDate: "2026-12-01" };
  const snapshot = { date: a.date, dose: a.dose, unit: a.unit, via: a.via };
  // Nova aplicação no ponto `a`: os valores dele vão para o histórico.
  const reapplied = (date: string, extra: object = {}) => ({
    ...a,
    dose: 3,
    via: "ID" as const,
    date,
    history: [snapshot],
    ...extra,
  });
  const check =
    (
      points: ApplicationPoint[],
      consultationDate: string,
      before?: { points: ApplicationPoint[]; consultationDate: string },
    ) =>
    () =>
      checkApplicationMapHistory(
        "Pontos",
        { points },
        consultationDate,
        before,
      );
  const rejects = (fn: () => void, message: string) => {
    expect(fn).toThrow(BadRequestException);
    expect(fn).toThrow(message);
  };

  it("acompanhamento: mantém os anteriores e acrescenta com a data da consulta", () => {
    expect(
      check([a, p("Retoque", "2026-12-15")], "2026-12-15", previous),
    ).not.toThrow();
  });

  it("acompanhamento: recusa ponto anterior removido ou mudado de lugar", () => {
    const message =
      "os pontos de consultas anteriores não podem ser removidos nem mudar de lugar";
    rejects(check([], "2026-12-15", previous), message);
    rejects(check([{ ...a, x: 11 }], "2026-12-15", previous), message);
  });

  it("acompanhamento: nova aplicação num ponto anterior leva os valores antigos ao histórico", () => {
    expect(
      check([reapplied("2026-12-15")], "2026-12-15", previous),
    ).not.toThrow();
    // Região e cor podem mudar junto com a nova aplicação.
    expect(
      check(
        [reapplied("2026-12-15", { region: "Corrugador", color: "#2563EB" })],
        "2026-12-15",
        previous,
      ),
    ).not.toThrow();
  });

  it("acompanhamento: ponto anterior alterado sem ir para o histórico é recusado", () => {
    rejects(
      check([{ ...a, dose: 3 }], "2026-12-15", previous),
      "ponto 1: o histórico de aplicações não pode ser alterado",
    );
    rejects(
      check([reapplied("2026-12-15", { history: [] })], "2026-12-15", previous),
      "ponto 1: o histórico de aplicações não pode ser alterado",
    );
    rejects(
      check(
        [reapplied("2026-12-15", { history: [{ ...snapshot, dose: 9 }] })],
        "2026-12-15",
        previous,
      ),
      "ponto 1: o histórico de aplicações não pode ser alterado",
    );
  });

  it("acompanhamento: o histórico anterior se mantém e cresce", () => {
    const twice = {
      points: [reapplied("2026-12-10")],
      consultationDate: "2026-12-10",
    };
    const third = {
      ...a,
      dose: 1,
      date: "2026-12-15",
      history: [
        snapshot,
        { date: "2026-12-10", dose: 3, unit: "U" as const, via: "ID" as const },
      ],
    };
    expect(check([third], "2026-12-15", twice)).not.toThrow();
    rejects(
      check(
        [{ ...third, history: third.history.slice(1) }],
        "2026-12-15",
        twice,
      ),
      "ponto 1: o histórico de aplicações não pode ser alterado",
    );
  });

  it("acompanhamento: a nova aplicação fica entre a última do ponto e a consulta", () => {
    expect(
      check([reapplied("2026-12-01")], "2026-12-15", previous),
    ).not.toThrow();
    rejects(
      check([reapplied("2026-11-30")], "2026-12-15", previous),
      "ponto 1: a nova aplicação não pode ser anterior à última",
    );
    rejects(
      check([reapplied("2026-12-16")], "2026-12-15", previous),
      "ponto 1: a data não pode ser depois da consulta",
    );
  });

  it("acompanhamento: ponto novo tem a data informada, até a da consulta", () => {
    expect(
      check([a, p("Retoque", "2026-12-10")], "2026-12-15", previous),
    ).not.toThrow();
    rejects(
      check([a, p("Retoque", "2026-12-16")], "2026-12-15", previous),
      "ponto 2: a data não pode ser depois da consulta",
    );
  });

  it("acompanhamento: a consulta não pode ser anterior ao último registro do mapa", () => {
    rejects(
      check([a, p("Retoque", "2026-11-30")], "2026-11-30", previous),
      "a data da consulta não pode ser anterior à do último registro do mapa",
    );
  });

  it("registro inicial: aceita pontos de datas anteriores (ficha atualizada), não posteriores", () => {
    expect(check([a, p("Hoje", "2026-12-15")], "2026-12-15")).not.toThrow();
    rejects(
      check([p("Futuro", "2026-12-20")], "2026-12-15"),
      "ponto 1: a data não pode ser depois da consulta",
    );
  });
});
