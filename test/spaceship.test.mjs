/* global URL, Response */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSpaceshipDns01Solver } from "../dist/index.js";

/** In-memory Spaceship API. DELETE of an unknown record fails, so a double delete shows up. */
function fakeSpaceship(domains = ["example.com"]) {
  const records = []; // { domain, type, name, value, ttl }
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    calls.push(`${method} ${u.pathname}${u.search}`);
    assert.equal(init.headers["X-API-Key"], "k");
    assert.equal(init.headers["X-API-Secret"], "s");
    const body = init.body && JSON.parse(init.body);
    if (method === "GET" && u.pathname === "/api/v1/domains") {
      const skip = Number(u.searchParams.get("skip"));
      const take = Number(u.searchParams.get("take"));
      const items = domains.slice(skip, skip + take).map((name) => ({ name }));
      return Response.json({ items, total: domains.length });
    }
    const domain = decodeURIComponent(u.pathname.split("/").pop());
    if (method === "PUT") {
      for (const r of body.items) {
        const same = records.find(
          (x) =>
            x.domain === domain && x.name === r.name && x.value === r.value,
        );
        if (!same) records.push({ domain, ...r });
      }
      return new Response(null, { status: 204 });
    }
    if (method === "DELETE") {
      for (const r of body) {
        const i = records.findIndex(
          (x) =>
            x.domain === domain && x.name === r.name && x.value === r.value,
        );
        if (i < 0)
          return Response.json({ detail: "Record not found" }, { status: 404 });
        records.splice(i, 1);
      }
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected request ${method} ${u.pathname}`);
  };
  return { records, calls };
}

const opts = { apiKey: "k", apiSecret: "s" };
const apex = { target: "_acme-challenge.example.com", value: "value-apex" };
const wildcard = {
  target: "_acme-challenge.example.com",
  value: "value-wildcard",
};

test("a domain and its wildcard: both records are published and removed", async () => {
  const { records } = fakeSpaceship();
  const solver = createSpaceshipDns01Solver({ ...opts, domain: "example.com" });
  await solver.setDns(apex);
  await solver.setDns(wildcard);
  assert.deepEqual(
    records.map((r) => [r.domain, r.type, r.name, r.value, r.ttl]),
    [
      ["example.com", "TXT", "_acme-challenge", "value-apex", 60],
      ["example.com", "TXT", "_acme-challenge", "value-wildcard", 60],
    ],
  );

  await solver.cleanup(apex);
  await solver.cleanup(wildcard);
  assert.equal(records.length, 0);
});

test("cleanupAll after acme-love already ran cleanup does not fail", async () => {
  const { records } = fakeSpaceship();
  const solver = createSpaceshipDns01Solver({ ...opts, domain: "example.com" });
  await solver.setDns(apex);
  await solver.setDns(wildcard);
  await solver.cleanup(apex); // what solveDns01 does
  await solver.cleanupAll();
  assert.equal(records.length, 0);
});

test("domain is found in the account: longest match, list fetched once", async () => {
  const many = Array.from({ length: 150 }, (_, i) => `d${i}.net`);
  const { records, calls } = fakeSpaceship([
    ...many,
    "example.com",
    "sub.example.com",
  ]);
  const solver = createSpaceshipDns01Solver(opts);
  await solver.setDns({
    target: "_acme-challenge.a.sub.example.com.",
    value: "v1",
  });
  await solver.setDns({ target: "_acme-challenge.example.com", value: "v2" });
  assert.deepEqual(
    records.map((r) => [r.domain, r.name]),
    [
      ["sub.example.com", "_acme-challenge.a"],
      ["example.com", "_acme-challenge"],
    ],
  );
  assert.equal(calls.filter((c) => c.startsWith("GET")).length, 2); // 2 pages, cached
});

test("unknown domain and API errors are reported", async () => {
  fakeSpaceship(["example.com"]);
  const solver = createSpaceshipDns01Solver(opts);
  await assert.rejects(
    solver.setDns({ target: "_acme-challenge.other.org", value: "v" }),
    /No Spaceship domain in this account matches _acme-challenge\.other\.org/,
  );

  globalThis.fetch = async () =>
    Response.json({ detail: "Invalid API key" }, { status: 401 });
  await assert.rejects(
    createSpaceshipDns01Solver({ ...opts, domain: "example.com" }).setDns(apex),
    /Spaceship API error 401 PUT \/dns\/records\/example\.com: Invalid API key/,
  );
});
