import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json" with { type: "json" };
import {
  RISK_FLAG_EVENTS,
  type RiskFlagAction,
  type RiskFlagInput,
  riskFlagAttrs,
} from "../src/risk-flag";

describe("riskFlagAttrs (MK-102)", () => {
  it("keeps the reason and, for a set, the reference", () => {
    expect(riskFlagAttrs("set", "k", { reason: "address_mismatch", ref: "case_9" })).toEqual({
      key: "k",
      reason: "address_mismatch",
      ref: "case_9",
    });
    expect(riskFlagAttrs("clear", "k", { ref: "case_9" })).toEqual({ key: "k" });
  });
  it("sends the confirming event and all only for a corroboration", () => {
    expect(riskFlagAttrs("corroborate", "k", { corroboratedByEventId: "ev_1", all: true })).toEqual(
      { key: "k", corroborated_by_event_id: "ev_1", all: true },
    );
  });
  it("refuses a bad key and maps the moves to the vocabulary events", () => {
    expect(() => riskFlagAttrs("set", "Bad Key")).toThrow(TypeError);
    expect(RISK_FLAG_EVENTS.corroborate).toBe("risk_flag_corroborated");
  });
});

interface Case {
  name: string;
  call: { action: RiskFlagAction; key: string; input?: RiskFlagInput };
  attrs?: Record<string, unknown>;
  throws?: true;
}
const cases = (whole as unknown as { riskFlag: { cases: Case[] } }).riskFlag.cases;

describe("shared conformance suite: riskFlag", () => {
  for (const c of cases) {
    it(c.name, () => {
      const { action, key, input } = c.call;
      if (c.throws) expect(() => riskFlagAttrs(action, key, input)).toThrow(TypeError);
      else expect(riskFlagAttrs(action, key, input)).toEqual(c.attrs);
    });
  }
});
