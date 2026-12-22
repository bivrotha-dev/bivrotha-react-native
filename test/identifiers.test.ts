import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.d/dx-sdk-helpers.json" with { type: "json" };
import {
  hashIdentifier,
  normalizeEmail,
  normalizePhone,
  scrubPii,
  sha256Hex,
} from "../src/identifiers";

type Vec = {
  name: string;
  fn: string;
  kind?: "email" | "phone";
  input: unknown;
  defaultCallingCode?: string;
  allow?: string[];
  deny?: string[];
  expect: unknown;
};

describe("identifier helpers: shared vectors", () => {
  for (const c of whole.identifierHelpers.cases as Vec[])
    it(c.name, async () => {
      const got =
        c.fn === "normalizeEmail"
          ? normalizeEmail(c.input as string)
          : c.fn === "normalizePhone"
            ? normalizePhone(c.input as string, c.defaultCallingCode)
            : c.fn === "hashIdentifier"
              ? await hashIdentifier(c.kind as "email", c.input as string, c.defaultCallingCode)
              : scrubPii(c.input, { allow: c.allow, deny: c.deny });
      expect(got).toEqual(c.expect);
    });
});

describe("sha256Hex", () => {
  it("matches known digests, across a block boundary", () => {
    const enc = new TextEncoder();
    expect(sha256Hex(new Uint8Array())).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Hex(enc.encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Hex(enc.encode("a".repeat(1000)))).toBe(
      "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3",
    );
  });
});
