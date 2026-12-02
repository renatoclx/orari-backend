import { describe, expect, it } from "vitest";
import { pairDays, planClassChange, sortDays } from "./class-change";

// São Paulo (UTC-3): 20h de segunda, 07/12/2026, é 23h UTC.
const TZ = "America/Sao_Paulo";
const at = (iso: string) => new Date(iso);

describe("sortDays", () => {
  it("ordena a partir da segunda e, no mesmo dia, pelo horário", () => {
    expect(
      sortDays([
        { weekDay: "SUNDAY", startTime: "09:00" },
        { weekDay: "MONDAY", startTime: "20:00" },
        { weekDay: "MONDAY", startTime: "08:00" },
      ]),
    ).toEqual([
      { weekDay: "MONDAY", startTime: "08:00" },
      { weekDay: "MONDAY", startTime: "20:00" },
      { weekDay: "SUNDAY", startTime: "09:00" },
    ]);
  });
});

describe("pairDays", () => {
  const mon = { weekDay: "MONDAY" as const, startTime: "09:00" };
  const wed = { weekDay: "WEDNESDAY" as const, startTime: "09:00" };
  const thu = { weekDay: "THURSDAY" as const, startTime: "09:00" };
  const fri = { weekDay: "FRIDAY" as const, startTime: "09:00" };

  it("o dia que continua fica com ele mesmo; o resto vai na ordem", () => {
    expect(pairDays([mon, wed], [mon, thu])).toEqual([
      { from: mon, to: mon },
      { from: wed, to: thu },
    ]);
  });

  it("não cruza o dia mantido com outro (segunda e quarta → quarta e sexta)", () => {
    expect(pairDays([mon, wed], [wed, fri])).toEqual([
      { from: wed, to: wed },
      { from: mon, to: fri },
    ]);
  });
});

describe("planClassChange", () => {
  const base = {
    oldDays: [{ weekDay: "MONDAY" as const, startTime: "20:00" }],
    newDays: [{ weekDay: "THURSDAY" as const, startTime: "19:00" }],
    timeZone: TZ,
    notBefore: at("2026-12-07T12:00:00.000Z"),
    endDate: new Date("2026-12-31"),
    sameClassGroup: false,
  };

  it("leva a aula para o dia novo da mesma semana, no horário novo", () => {
    const plan = planClassChange({
      ...base,
      appointments: [
        { id: "seg-07", startAt: at("2026-12-07T23:00:00.000Z") },
        { id: "seg-14", startAt: at("2026-12-14T23:00:00.000Z") },
      ],
    });

    expect(plan.moves).toEqual([
      // Quinta, 10/12 às 19h (22h UTC).
      { appointmentId: "seg-07", startAt: at("2026-12-10T22:00:00.000Z") },
      { appointmentId: "seg-14", startAt: at("2026-12-17T22:00:00.000Z") },
    ]);
    expect(plan.drops).toEqual([]);
  });

  it("casa os dias um a um, na ordem da semana", () => {
    const plan = planClassChange({
      ...base,
      oldDays: [
        { weekDay: "WEDNESDAY", startTime: "09:00" },
        { weekDay: "MONDAY", startTime: "09:00" },
      ],
      newDays: [
        { weekDay: "FRIDAY", startTime: "10:00" },
        { weekDay: "TUESDAY", startTime: "10:00" },
      ],
      appointments: [
        // Segunda 09h → terça 10h; quarta 09h → sexta 10h.
        { id: "seg", startAt: at("2026-12-14T12:00:00.000Z") },
        { id: "qua", startAt: at("2026-12-16T12:00:00.000Z") },
      ],
    });

    expect(plan.moves).toEqual([
      { appointmentId: "seg", startAt: at("2026-12-15T13:00:00.000Z") },
      { appointmentId: "qua", startAt: at("2026-12-18T13:00:00.000Z") },
    ]);
  });

  it("cancela a aula cujo dia novo já passou na semana", () => {
    // Quinta 10/12 → segunda 07/12, que já passou (agora é 08/12).
    const plan = planClassChange({
      ...base,
      oldDays: base.newDays,
      newDays: base.oldDays,
      notBefore: at("2026-12-08T12:00:00.000Z"),
      appointments: [
        { id: "qui-10", startAt: at("2026-12-10T22:00:00.000Z") },
        { id: "qui-17", startAt: at("2026-12-17T22:00:00.000Z") },
      ],
    });

    expect(plan.drops).toEqual(["qui-10"]);
    expect(plan.moves).toEqual([
      { appointmentId: "qui-17", startAt: at("2026-12-14T23:00:00.000Z") },
    ]);
  });

  it("cancela a aula cujo dia novo passa do fim da recorrência", () => {
    const plan = planClassChange({
      ...base,
      endDate: new Date("2026-12-28"),
      appointments: [
        // Segunda 28/12 → quinta 31/12, depois do fim.
        { id: "seg-28", startAt: at("2026-12-28T23:00:00.000Z") },
      ],
    });

    expect(plan.drops).toEqual(["seg-28"]);
  });

  it("na mesma turma, muda só o dia trocado (segunda e quarta → segunda e quinta)", () => {
    const plan = planClassChange({
      ...base,
      sameClassGroup: true,
      oldDays: [
        { weekDay: "MONDAY", startTime: "20:00" },
        { weekDay: "WEDNESDAY", startTime: "20:00" },
      ],
      newDays: [
        { weekDay: "MONDAY", startTime: "20:00" },
        { weekDay: "THURSDAY", startTime: "20:00" },
      ],
      appointments: [
        { id: "seg", startAt: at("2026-12-14T23:00:00.000Z") },
        { id: "qua", startAt: at("2026-12-16T23:00:00.000Z") },
      ],
    });

    // A segunda fica onde está; a quarta vai para a quinta 17/12 às 20h.
    expect(plan).toEqual({
      moves: [
        { appointmentId: "qua", startAt: at("2026-12-17T23:00:00.000Z") },
      ],
      drops: [],
    });
  });

  it("deixa como está a aula fora dos dias antigos (já remanejada)", () => {
    const plan = planClassChange({
      ...base,
      appointments: [
        // Terça 20h: não é um dos dias da recorrência.
        { id: "ter", startAt: at("2026-12-08T23:00:00.000Z") },
      ],
    });

    expect(plan).toEqual({ moves: [], drops: [] });
  });
});
