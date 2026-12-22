import { describe, expect, it } from "vitest";
import { planOfSegment } from "./segment-plan";

describe("planOfSegment", () => {
  it("cada segmento tem o seu plano; Barber e Salon dividem o Plus", () => {
    expect(planOfSegment("ESSENTIAL")).toBe("ESSENTIAL");
    expect(planOfSegment("BARBER")).toBe("PLUS");
    expect(planOfSegment("SALON")).toBe("PLUS");
    expect(planOfSegment("CLINICAL")).toBe("CLINICAL");
  });
});
