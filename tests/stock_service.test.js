const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const StockService = require("../stock_service");

const HOUR = 60 * 60 * 1000;
const ISIN = "US0378331005";
const LISTINGS = [
  { Code: "APC", Exchange: "XETRA", Name: "Apple Inc", Currency: "EUR", ISIN, isPrimary: false },
  { Code: "AAPL", Exchange: "US", Name: "Apple Inc.", Currency: "USD", ISIN, isPrimary: true }
];

let dir, calls, updates, respond, services;

const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const advance = async (t, ms) => { t.mock.timers.tick(ms); await flush(); };

function boot({ isin = ISIN, exchange = "", symbol, ...options } = {}) {
  const updatesPerDay = "updatesPerDay" in options ? options.updatesPerDay : 4;
  const service = new StockService({
    cacheFile: path.join(dir, "cache.json"),
    onUpdate: (update) => updates.push(structuredClone(update)),
    fetch: async (url) => { calls.push(new URL(url).pathname); return respond(url); },
    log: { log() {}, warn() {}, error() {} }
  });
  services.push(service);
  const key = exchange ? `${isin}@${exchange}` : isin;
  const register = () => service.register({ apiKey: "k", stocks: [{ key, isin, exchange, symbol, updatesPerDay }] });
  register();
  return { service, register };
}

beforeEach((t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2026, 0, 5) });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "eodhdstocks-"));
  calls = []; updates = []; services = [];
  respond = (url) => json(url.includes("/search/") ? LISTINGS : { close: 200, timestamp: 1 });
});
afterEach(() => {
  services.forEach((service) => service.stop());
  fs.rmSync(dir, { recursive: true });
});

test("first start looks up the ISIN once, then updates every 6 hours", async (t) => {
  boot();
  await advance(t, 0);
  assert.deepEqual(calls, [`/api/search/${ISIN}`, "/api/real-time/AAPL.US"]);
  assert.equal(updates.at(-1).quote.price, 200);
  await advance(t, 6 * HOUR - 1);
  assert.equal(calls.length, 2);
  await advance(t, 1);
  assert.equal(calls.length, 3);
});

test("a restart shows the stored price without a call and keeps the schedule", async (t) => {
  const { service } = boot();
  await advance(t, 0);
  service.stop();
  await advance(t, 2 * HOUR);
  calls = []; updates = [];
  boot();
  assert.equal(updates[0].quote.price, 200);
  await advance(t, 4 * HOUR - 1);
  assert.equal(calls.length, 0);
  await advance(t, 1);
  assert.deepEqual(calls, ["/api/real-time/AAPL.US"]);
});

test("reloading the browser does not cause calls, also not during a request", async (t) => {
  const { register } = boot();
  t.mock.timers.tick(0);
  register();
  await flush();
  register();
  await advance(t, 0);
  assert.equal(calls.length, 2);
});

test("a refused request is not repeated after a restart and keeps the old price", async (t) => {
  const { service } = boot();
  await advance(t, 0);
  respond = () => json({}, 402);
  await advance(t, 6 * HOUR);
  assert.equal(updates.at(-1).quote.price, 200);
  assert.match(updates.at(-1).error, /daily API limit/);
  service.stop();
  calls = [];
  boot();
  await advance(t, HOUR);
  assert.equal(calls.length, 0);
});

test("a rejected API key is tried again right after a restart", async (t) => {
  const working = respond;
  respond = () => json({}, 401);
  const { service } = boot();
  await advance(t, 0);
  await advance(t, HOUR);
  assert.equal(calls.length, 1);
  service.stop();
  respond = working;
  boot();
  await advance(t, 0);
  assert.equal(updates.at(-1).quote.price, 200);
});

test("no connection is retried after one minute", async (t) => {
  const working = respond;
  respond = () => { throw new Error("offline"); };
  boot();
  await advance(t, 0);
  respond = working;
  await advance(t, 60 * 1000);
  assert.equal(updates.at(-1).quote.price, 200);
  assert.equal(updates.at(-1).error, undefined);
});

test("uses the configured exchange", async (t) => {
  boot({ exchange: "XETRA" });
  await advance(t, 0);
  assert.equal(calls[1], "/api/real-time/APC.XETRA");
  assert.equal(updates.at(-1).listing.currency, "EUR");
});

test("an unknown exchange lists the available ones", async (t) => {
  boot({ exchange: "NOPE" });
  await advance(t, 0);
  assert.match(updates.at(-1).error, /XETRA \(EUR\), US \(USD\)/);
});

test("falls back to the previous close when close is NA", async (t) => {
  respond = (url) => json(url.includes("/search/") ? LISTINGS : { close: "NA", previousClose: 190 });
  boot();
  await advance(t, 0);
  assert.equal(updates.at(-1).quote.price, 190);
});

test("a corrupt cache file does not stop the module", async (t) => {
  fs.writeFileSync(path.join(dir, "cache.json"), "{ half");
  boot();
  await advance(t, 0);
  assert.equal(updates.at(-1).quote.price, 200);
});

test("finds a ticker on its exchange, not the same ticker elsewhere", async (t) => {
  const other = { Code: "AAPL", Exchange: "BA", Name: "Other", Currency: "ARS", ISIN: "X" };
  respond = (url) => json(url.includes("/search/") ? [other, ...LISTINGS] : { close: 200 });
  boot({ isin: "AAPL", exchange: "US" });
  await advance(t, 0);
  assert.deepEqual(calls, ["/api/search/AAPL", "/api/real-time/AAPL.US"]);
  assert.equal(updates.at(-1).listing.currency, "USD");
});

test("a European fund uses the latest closing price, also when its ISIN field is empty", async (t) => {
  const fund = { Code: "LU2485534999", Exchange: "EUFUND", Name: "Fund", Currency: "EUR", ISIN: null };
  respond = (url) => json(url.includes("/search/") ? [fund] : [{ date: "2026-01-02", close: 12.5 }, { date: "2026-01-01", close: 12 }]);
  boot({ isin: "LU2485534999", exchange: "EUFUND" });
  await advance(t, 0);
  assert.deepEqual(calls, ["/api/search/LU2485534999", "/api/eod/LU2485534999.EUFUND"]);
  assert.equal(updates.at(-1).quote.price, 12.5);
});

test("an exchange rate is retrieved without a lookup", async (t) => {
  const { service } = boot();
  await advance(t, 0);
  calls = [];
  service.register({ apiKey: "k", stocks: [{ key: "USDEUR@FOREX", isin: "USDEUR", exchange: "FOREX", symbol: "USDEUR.FOREX", updatesPerDay: 1 }] });
  await advance(t, 0);
  assert.deepEqual(calls, ["/api/real-time/USDEUR.FOREX"]);
});

test("an invalid updatesPerDay never leads to a burst of calls", async (t) => {
  for (const [updatesPerDay, hours] of [[undefined, 6], [0, 6], ["9", 6], [1e9, 0.25]]) {
    calls = [];
    const { service } = boot({ isin: `RATE${updatesPerDay}`, exchange: "FOREX", symbol: "EURUSD.FOREX", updatesPerDay });
    await advance(t, 0);
    await advance(t, hours * HOUR - 1);
    assert.equal(calls.length, 1, String(updatesPerDay));
    await advance(t, 1);
    assert.equal(calls.length, 2, String(updatesPerDay));
    service.stop();
  }
});

test("invalid registrations are ignored", async (t) => {
  const { service } = boot();
  await advance(t, 0);
  calls = [];
  for (const payload of [undefined, null, {}, { apiKey: "k" }, { apiKey: {}, stocks: [] }, { apiKey: "k", stocks: [null, {}, { key: 1, isin: "A" }] }]) {
    service.register(payload);
  }
  await advance(t, 0);
  assert.deepEqual(calls, []);
  assert.equal(service.stocks.size, 1);
});

test("a key can not change the prototype of all objects", async (t) => {
  boot({ isin: "__proto__" });
  await advance(t, 0);
  assert.equal({}.attemptedAt, undefined);
});

test("a symbol that is no longer found is looked up again with the next update", async (t) => {
  boot();
  await advance(t, 0);
  respond = () => json({}, 404);
  await advance(t, 6 * HOUR);
  assert.equal(updates.at(-1).quote.price, 200);
  calls = [];
  respond = (url) => json(url.includes("/search/") ? [{ ...LISTINGS[1], Code: "NEW" }] : { close: 210 });
  await advance(t, 6 * HOUR);
  assert.deepEqual(calls, [`/api/search/${ISIN}`, "/api/real-time/NEW.US"]);
  assert.equal(updates.at(-1).quote.price, 210);
  await advance(t, 6 * HOUR);
  assert.equal(calls.length, 3);
});

test("the old price does not show in the currency of a new listing", async (t) => {
  boot();
  await advance(t, 0);
  respond = () => json({}, 404);
  await advance(t, 6 * HOUR);
  respond = (url) => (url.includes("/search/") ? json([LISTINGS[0]]) : json({}, 402));
  await advance(t, 6 * HOUR);
  assert.equal(updates.at(-1).listing.currency, "EUR");
  assert.equal(updates.at(-1).quote, undefined);
});

test("an interrupted answer is retried after one minute, an invalid one is not", async (t) => {
  for (const [error, expected] of [[new TypeError("terminated"), 2], [new SyntaxError("Unexpected token"), 1]]) {
    calls = [];
    respond = () => ({ ok: true, status: 200, json: async () => { throw error; } });
    const { service } = boot({ isin: error.name });
    await advance(t, 0);
    await advance(t, 60 * 1000);
    assert.equal(calls.length, expected, error.name);
    service.stop();
  }
});

test("a network error includes its cause", async (t) => {
  respond = () => { throw new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND eodhd.com") }); };
  boot();
  await advance(t, 0);
  assert.equal(updates.at(-1).error, "EODHD unreachable (fetch failed: getaddrinfo ENOTFOUND eodhd.com)");
});
