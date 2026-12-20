type Wire = {
  events: Record<string, unknown>[];
  defaults?: Record<string, unknown>;
  sentAt?: string;
};

/** A posted batch body as the edge reads it: `defaults` applied to each event (EV-20), `sentAt` lifted out. */
export function unwire<T extends Wire>(body: T): T & { sentAt?: string } {
  const merged = new Set(["context", "subject", "provenance"]);
  const events = body.events.map((e) => {
    const out = { ...e };
    for (const [k, v] of Object.entries(body.defaults ?? {})) {
      if (k === "sentAt") continue;
      if (!(k in out)) out[k] = v;
      else if (merged.has(k)) out[k] = { ...(v as object), ...(out[k] as object) };
    }
    return out;
  });
  const sentAt = (body.defaults?.sentAt as string | undefined) ?? body.sentAt;
  return { ...body, events, ...(sentAt !== undefined && { sentAt }) };
}
