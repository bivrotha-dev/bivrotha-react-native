import { describe, expect, it } from "vitest";
import vectors from "../testdata/flags-v2-vectors.json" with { type: "json" };
import { evaluateIn, type Level3Context, type Level4Flag } from "../src/flags-level3";
import { bucket, type Decision, evaluateWith, type Flag } from "../src/index";

type Case = { name: string; flag: string; ctx: Level3Context; expect: Decision };
const v5 = (vectors as unknown as { v5: { flags: Level4Flag[]; cases: Case[] } }).v5;
const run = (flags: Level4Flag[], key: string, ctx: Level3Context) =>
  evaluateIn(evaluateWith, bucket, flags, key, ctx);

describe("flags level 4 vectors (AJ-74)", () => {
  it.each(v5.cases)("$name", (c) => {
    // the vectors predate `rule_id` (AJ-71), which the other flag tests cover
    const { rule_id: _ruleId, ...got } = run(v5.flags, c.flag, c.ctx) as unknown as Record<
      string,
      unknown
    >;
    expect(got).toEqual(c.expect);
  });

  it("an unknown flag is undefined and a flag above this level serves its default", () => {
    const ctx = { subject: "alice", personalization: true };
    expect(run(v5.flags, "no_such_flag", ctx)).toBeUndefined();
    const base = v5.flags.find((x) => x.key === "base") as Flag;
    expect(run([{ ...base, min_sdk: 99 }], "base", ctx)?.exposure).toBe(false);
  });

  it("two flags of one exclusion group never assign the same id", () => {
    let left = 0;
    let right = 0;
    for (let i = 0; i < 1000; i++) {
      const ctx = { subject: `user-${i}`, personalization: true };
      const a = run(v5.flags, "layer_left", ctx)?.exposure ?? false;
      const b = run(v5.flags, "layer_right", ctx)?.exposure ?? false;
      expect(a && b).toBe(false);
      left += a ? 1 : 0;
      right += b ? 1 : 0;
    }
    expect(left).toBeGreaterThan(300);
    expect(right).toBeGreaterThan(300);
  });
});
