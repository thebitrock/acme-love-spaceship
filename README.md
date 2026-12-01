# acme-love-spaceship

Spaceship DNS-01 challenge solver for [acme-love](https://www.npmjs.com/package/acme-love) — automate Let's Encrypt certificates with [Spaceship](https://www.spaceship.com/) DNS.

## Installation

```bash
npm install acme-love acme-love-spaceship
```

## Usage

```typescript
import {
  AcmeClient,
  AcmeAccount,
  provider,
  generateKeyPair,
  createAcmeCsr,
} from "acme-love";
import { createSpaceshipDns01Solver } from "acme-love-spaceship";

const client = new AcmeClient(provider.letsencrypt.production);

const algo = { kind: "ec", namedCurve: "P-256", hash: "SHA-256" } as const;
const accountKeys = await generateKeyPair(algo);
const account = new AcmeAccount(client, accountKeys);
await account.register({
  contact: "admin@example.com",
  termsOfServiceAgreed: true,
});

const order = await account.createOrder(["example.com", "*.example.com"]);

// Create Spaceship DNS-01 solver
const solver = createSpaceshipDns01Solver({
  apiKey: process.env.SPACESHIP_API_KEY!,
  apiSecret: process.env.SPACESHIP_API_SECRET!,
});

// Solve challenges; acme-love removes the TXT records when it is done
const ready = await account.solveDns01(order, solver);

// Finalize and download certificate
const { derBase64Url } = await createAcmeCsr(
  ["example.com", "*.example.com"],
  algo,
);
const finalized = await account.finalize(ready, derBase64Url);
const valid = await account.waitOrder(finalized, ["valid"]);
const cert = await account.downloadCertificate(valid);
```

## Configuration

```typescript
const solver = createSpaceshipDns01Solver({
  // Required: Spaceship API key and secret
  apiKey: process.env.SPACESHIP_API_KEY!,
  apiSecret: process.env.SPACESHIP_API_SECRET!,

  // Optional: registered domain in your Spaceship account.
  // If omitted, it is found in the account's domain list (longest match).
  domain: "example.com",

  // Optional: TXT record TTL in seconds, 60-3600 (default: 60)
  ttl: 60,

  // Optional: DNS propagation check interval (default: 5000ms)
  propagationInterval: 5_000,

  // Optional: max propagation wait time (default: 120000ms)
  propagationTimeout: 120_000,
});
```

## Cleanup

`account.solveDns01()` calls `cleanup` for every record it published, so nothing is left behind. If you call `setDns` yourself, remove the records with:

```typescript
await solver.cleanupAll();
```

To remove a single record, pass the preparation object directly:

```typescript
await solver.cleanup(preparation);
```

## Requirements

- Node.js >= 22
- acme-love >= 4.0.0
- Spaceship API key and secret ([API docs](https://docs.spaceship.dev/)) with these scopes:
  - `dnsrecords:write`
  - `domains:read`, only when `domain` is not set

The domain must use Spaceship nameservers: the records are written to the Spaceship DNS zone.

## License

MIT
