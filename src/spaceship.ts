import type { ChallengePreparation } from "acme-love";

const API = "https://spaceship.dev/api/v1";

export interface SpaceshipConfig {
  /** Spaceship API key (needs the dnsrecords:write scope, plus domains:read when `domain` is omitted) */
  apiKey: string;
  /** Spaceship API secret */
  apiSecret: string;
  /** Registered domain in your Spaceship account (e.g. "example.com"). If omitted, resolved from the account's domain list. */
  domain?: string;
  /** TTL of the TXT record in seconds, 60–3600 (default: 60) */
  ttl?: number;
  /** Propagation check interval in ms (default: 5000) */
  propagationInterval?: number;
  /** Maximum propagation wait time in ms (default: 120000) */
  propagationTimeout?: number;
}

export interface SpaceshipDns01Solver {
  setDns: (preparation: ChallengePreparation) => Promise<void>;
  waitFor: (preparation: ChallengePreparation) => Promise<void>;
  cleanup: (preparation: ChallengePreparation) => Promise<void>;
  /** Remove all TXT records created during this solver's lifetime. */
  cleanupAll: () => Promise<void>;
}

interface TxtRecord {
  type: "TXT";
  name: string;
  value: string;
}

const normalize = (name: string): string =>
  name.replace(/\.$/, "").toLowerCase();

/**
 * Creates a Spaceship DNS-01 challenge solver for use with acme-love.
 *
 * @see https://docs.spaceship.dev/#tag/DNS-records
 *
 * @example
 * ```ts
 * import { createSpaceshipDns01Solver } from 'acme-love-spaceship';
 *
 * const solver = createSpaceshipDns01Solver({
 *   apiKey: process.env.SPACESHIP_API_KEY!,
 *   apiSecret: process.env.SPACESHIP_API_SECRET!,
 * });
 *
 * const ready = await account.solveDns01(order, solver);
 * ```
 */
export function createSpaceshipDns01Solver(
  config: SpaceshipConfig,
): SpaceshipDns01Solver {
  const {
    apiKey,
    apiSecret,
    ttl = 60,
    propagationInterval = 5_000,
    propagationTimeout = 120_000,
  } = config;
  // Keyed by name and value: a domain and its wildcard share one TXT name.
  const published = new Map<string, { domain: string; record: TxtRecord }>();
  const key = (p: ChallengePreparation): string => `${p.target} ${p.value}`;
  let accountDomains: Promise<string[]> | undefined;

  async function api<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: {
        "X-API-Key": apiKey,
        "X-API-Secret": apiSecret,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (!res.ok) {
      let detail = text;
      try {
        detail = (JSON.parse(text) as { detail?: string }).detail ?? text;
      } catch {
        // Not a problem+json body: report the raw text.
      }
      throw new Error(
        `Spaceship API error ${res.status} ${method} ${path}: ${detail}`,
      );
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async function listDomains(): Promise<string[]> {
    const names: string[] = [];
    for (let skip = 0; ; skip += 100) {
      const page = await api<{ items: Array<{ name: string }>; total: number }>(
        "GET",
        `/domains?take=100&skip=${skip}`,
      );
      names.push(...page.items.map((d) => normalize(d.name)));
      if (page.items.length === 0 || names.length >= page.total) return names;
    }
  }

  async function resolveDomain(fqdn: string): Promise<string> {
    if (config.domain) return normalize(config.domain);
    accountDomains ??= listDomains();
    // Longest match wins, so sub.example.com beats example.com if both are registered.
    const match = (await accountDomains)
      .filter((d) => fqdn === d || fqdn.endsWith(`.${d}`))
      .sort((a, b) => b.length - a.length)[0];
    if (!match) {
      accountDomains = undefined; // a later call may succeed after a domain is added
      throw new Error(`No Spaceship domain in this account matches ${fqdn}`);
    }
    return match;
  }

  const setDns = async (preparation: ChallengePreparation): Promise<void> => {
    const fqdn = normalize(preparation.target);
    const domain = await resolveDomain(fqdn);
    if (fqdn !== domain && !fqdn.endsWith(`.${domain}`)) {
      throw new Error(`${fqdn} is not inside the domain ${domain}`);
    }
    const record: TxtRecord = {
      type: "TXT",
      name: fqdn === domain ? "@" : fqdn.slice(0, -(domain.length + 1)),
      value: preparation.value,
    };

    await api("PUT", `/dns/records/${encodeURIComponent(domain)}`, {
      items: [{ ...record, ttl }],
    });
    published.set(key(preparation), { domain, record });
  };

  const waitFor = async (preparation: ChallengePreparation): Promise<void> => {
    const { resolve } = await import("node:dns/promises");
    const start = Date.now();

    while (Date.now() - start < propagationTimeout) {
      try {
        const records = await resolve(preparation.target, "TXT");
        if (records.map((r) => r.join("")).includes(preparation.value)) return;
      } catch {
        // DNS not propagated yet
      }
      await new Promise((r) => setTimeout(r, propagationInterval));
    }

    throw new Error(
      `DNS propagation timeout after ${propagationTimeout}ms for ${preparation.target}`,
    );
  };

  const cleanup = async (preparation: ChallengePreparation): Promise<void> => {
    // acme-love calls cleanup itself; a second call for the same record is a no-op.
    const entry = published.get(key(preparation));
    if (!entry) return;

    await api("DELETE", `/dns/records/${encodeURIComponent(entry.domain)}`, [
      entry.record,
    ]);
    published.delete(key(preparation));
  };

  const cleanupAll = async (): Promise<void> => {
    for (const [k, entry] of [...published]) {
      await api("DELETE", `/dns/records/${encodeURIComponent(entry.domain)}`, [
        entry.record,
      ]);
      published.delete(k);
    }
  };

  return { setDns, waitFor, cleanup, cleanupAll };
}
