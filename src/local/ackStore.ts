import { isValidSlug } from "./outboxQueue";

export interface AckResult {
  ok: boolean;
  statusCode: number;
  slug?: string;
  last_seen_at?: string;
  last_seen_map?: Record<string, string>;
  error?: string;
}

export class LocalFactoryAckStore {
  private readonly timestamps = new Map<string, string>();

  ack(slug: string, seenAt?: string): AckResult {
    const clean = slug.trim();
    if (!clean || !isValidSlug(clean)) {
      return { ok: false, statusCode: 400, error: "Invalid factory slug." };
    }
    const ts =
      seenAt && Number.isFinite(Date.parse(seenAt)) ? seenAt : new Date().toISOString();
    this.timestamps.set(clean, ts);
    return {
      ok: true,
      statusCode: 200,
      slug: clean,
      last_seen_at: ts,
      last_seen_map: this.toRecord(),
    };
  }

  get(slug: string): string | undefined {
    return this.timestamps.get(slug);
  }

  toRecord(): Record<string, string> {
    return Object.fromEntries(this.timestamps.entries());
  }
}
