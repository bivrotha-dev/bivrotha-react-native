import { describe, expect, it } from "vitest";
import vectors from "../testdata/flags-v2-vectors.json" with { type: "json" };
import {
  evaluateLevel3,
  FLAGS_SDK_LEVEL,
  FlagsAge,
  groupOf,
  type Level3Context,
  matchesLevel3,
  parseSemver,
} from "../src/flags-level3";
import { type Decision, type EvalContext, evaluateWith, type Flag } from "../src/index";

type Case = { name: string; flag: string; ctx: Level3Context; expect: Decision };
const v4 = (vectors as unknown as { v4: { flags: Flag[]; cases: Case[] } }).v4;

describe("flags level 3 vectors (AJ-70, AJ-73)", () => {
  it.each(v4.cases)("$name", (c) => {
    const f = v4.flags.find((x) => x.key === c.flag) as Flag;
    // rule_id (AJ-P32) names the rule that decided; the shared vectors predate it
    const { rule_id: _r, ...got } = evaluateLevel3(evaluateWith, f, c.ctx);
    expect(got).toEqual(c.expect);
  });
});

describe("level 3 pieces", () => {
  it("parses versions", () => {
    expect(parseSemver("v3.2")).toEqual([3, 2, 0]);
    expect(parseSemver("1.2.3-rc.1+b5")).toEqual([1, 2, 3]);
    for (const bad of ["", "abc", "1..2", "1.2.3.4", "v", 3, null])
      expect(parseSemver(bad)).toBeNull();
  });
  it("matches a condition against traits and preferences", () => {
    const ctx: EvalContext = { subject: "u1", personalization: true, traits: { v: "3.10.0" } };
    expect(matchesLevel3({ attr: "trait.v", op: "semver_gte", value: "3.2.0" }, ctx)).toBe(true);
    expect(matchesLevel3({ attr: "trait.v", op: "semver_lt", value: "3.2.0" }, ctx)).toBe(false);
    expect(matchesLevel3({ attr: "trait.nope", op: "semver_eq", value: "1" }, ctx)).toBe(false);
  });
  it("serves the default of a flag above this level", () => {
    const f: Flag = {
      key: "x",
      enabled: true,
      default_variant: "control",
      variants: [
        { key: "control", weight: 1 },
        { key: "b", weight: 1 },
      ],
    };
    const ctx = { subject: "u10", personalization: true };
    const at = (min_sdk: number) => evaluateLevel3(evaluateWith, { ...f, min_sdk }, ctx);
    expect(at(FLAGS_SDK_LEVEL + 1).exposure).toBe(false);
    expect(at(FLAGS_SDK_LEVEL).exposure).toBe(true);
  });
  it("names the group of an exposure", () => {
    const f = { bucket_by: "group:store" } as Flag;
    expect(groupOf(f, { store: "s_9" })).toEqual({ group_kind: "store", group_id: "s_9" });
    expect(groupOf(f, { team: "s_9" })).toBeUndefined();
    expect(groupOf({ bucket_by: "subject" } as Flag, { store: "s_9" })).toBeUndefined();
  });
});

describe("a document older than the max age is revalidated (AJ-Q9)", () => {
  it("is due 30 s after the last check and not before", () => {
    const a = new FlagsAge();
    expect(a.due(1_000)).toBe(false); // nothing held yet
    a.fetched(1_000);
    expect(a.due(31_000)).toBe(false);
    expect(a.due(31_001)).toBe(true);
  });
  it("is not due while a revalidation runs, and a failed one counts as a check", () => {
    const a = new FlagsAge();
    a.fetched(0);
    a.start();
    expect(a.due(60_000)).toBe(false);
    a.done(60_000);
    expect(a.due(60_001)).toBe(false);
    expect(a.due(90_001)).toBe(true);
  });
  it("honours the max age: at least 5 s, 0 = never", () => {
    const at = (v: number) => {
      const a = new FlagsAge(() => v);
      a.fetched(1_000); // 0 means nothing is held
      return a;
    };
    expect(at(100).due(6_000)).toBe(false);
    expect(at(100).due(6_001)).toBe(true);
    expect(at(120_000).due(100_000)).toBe(false);
    expect(at(0).due(3_600_000_000)).toBe(false);
  });
  it("forgets the document on clear", () => {
    const a = new FlagsAge();
    a.fetched(0);
    a.clear();
    expect(a.due(1_000_000)).toBe(false);
  });
});
