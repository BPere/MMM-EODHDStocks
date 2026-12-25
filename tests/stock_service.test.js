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

function boot({ isin = ISIN, exchange = "", updatesPerDay = 4 } = {}) {
  const service = new StockService({
    cacheFile: path.join(dir, "cache.json"),
    onUpdate: (update) => updates.push(structuredClone(update)),
    fetch: async (url) => { calls.push(new URL(url).pathname); return respond(url); },
    log: { log() {}, error() {} }
  });
  services.push(service);
  const key = exchange ? `${isin}@${exchange}` : isin;
  const register = () => service.register({ apiKey: "k", stocks: [{ key, isin, exchange, updatesPerDay }] });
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

let definition;
global.Module = { register: (name, module) => { definition = module; } };
require("../MMM-EODHDStocks.js");

function frontend(config) {
  const sent = [];
  const module = Object.assign(Object.create(definition), {
    config: { ...definition.defaults, apiKey: "k", ...config },
    sendSocketNotification: (name, payload) => sent.push(payload),
    updateDom() {}
  });
  module.start();
  const receive = (key, price, currency) => module.socketNotificationReceived("STOCK_UPDATE", {
    key, listing: { currency }, quote: { price }
  });
  return { module, sent, receive };
}

test("the config accepts ISINs and symbols with an exchange", () => {
  const { sent } = frontend({ stocks: ["MRNA.US", "LU2485534999.EUFUND", "brk-b.us", ISIN].map((isin) => ({ isin })) });
  assert.deepEqual(sent[0].stocks.map((stock) => stock.key), ["MRNA@US", "LU2485534999@EUFUND", "BRK-B@US", ISIN]);
});

test("the total converts every position and asks for each exchange rate once", () => {
  const { module, sent, receive } = frontend({ stocks: [
    { isin: "A.US", purchasePrice: 100, quantity: 10 },
    { isin: "B.EUFUND", purchasePrice: 50, quantity: 10 },
    { isin: "C.LSE", purchasePrice: 1000, quantity: 10 },
    { isin: "D.US" }
  ] });
  receive("A@US", 150, "USD");
  receive("A@US", 150, "USD");
  receive("B@EUFUND", 40, "EUR");
  receive("C@LSE", 1100, "GBX");
  assert.deepEqual(module.result(module.positions(), "EUR"), { failed: false });
  assert.deepEqual(sent.slice(1).map(({ stocks }) => stocks[0].symbol), ["USDEUR.FOREX", "GBPEUR.FOREX"]);
  receive("USDEUR@FOREX", 0.9);
  receive("GBPEUR@FOREX", 1.2);
  // 500 USD * 0.9 - 100 EUR + 1000 GBX * 0.01 * 1.2 = 362, on 900 + 500 + 120 = 1520
  const { value, ratio } = module.result(module.positions(), "EUR");
  assert.ok(Math.abs(value - 362) < 1e-9);
  assert.ok(Math.abs(ratio - 362 / 1520) < 1e-9);
});

test("no exchange rate is requested when the total is hidden", () => {
  const { sent, receive } = frontend({ showTotal: false, stocks: [{ isin: "A.US", purchasePrice: 1, quantity: 1 }] });
  receive("A@US", 150, "USD");
  assert.equal(sent.length, 1);
});

test("an exchange rate is retrieved without a lookup", async (t) => {
  const { service } = boot();
  await advance(t, 0);
  calls = [];
  service.register({ apiKey: "k", stocks: [{ key: "USDEUR@FOREX", isin: "USDEUR", exchange: "FOREX", symbol: "USDEUR.FOREX", updatesPerDay: 1 }] });
  await advance(t, 0);
  assert.deepEqual(calls, ["/api/real-time/USDEUR.FOREX"]);
});

test("the total is hidden when both showProfit and showPercentage are off", () => {
  const stocks = [{ isin: "A.US", purchasePrice: 1, quantity: 1 }];
  const enabled = (config) => frontend({ stocks, ...config }).module.totalEnabled();
  assert.equal(enabled({ showProfit: false }), true);
  assert.equal(enabled({ showPercentage: false }), true);
  assert.equal(enabled({ showProfit: false, showPercentage: false }), false);
  assert.equal(enabled({ showProfit: false, showPercentage: false, showValue: true }), true);
});

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

test("currency only changes the display, not the meaning of purchasePrice", () => {
  const stocks = [{ isin: "A.US", currency: "eur", purchasePrice: 100, quantity: 10 }];
  const { module, sent, receive } = frontend({ showTotal: false, stocks });
  receive("A@US", 150, "USD");
  assert.equal(module.priceIn(module.stocks[0], "EUR").value, undefined);
  receive("USDEUR@FOREX", 0.8);
  near(module.priceIn(module.stocks[0], "EUR").value, 120);
  const { value, ratio } = module.result(module.stocks, "EUR");
  near(value, 400);
  near(ratio, 0.5);
  assert.deepEqual(sent.slice(1).map(({ stocks: [rate] }) => rate.symbol), ["USDEUR.FOREX"]);
});

test("purchaseCurrency sets the currency of purchasePrice", () => {
  const stocks = [{ isin: "A.US", currency: "EUR", purchaseCurrency: "eur", purchasePrice: 100, quantity: 10 }];
  const { module, receive } = frontend({ stocks });
  receive("A@US", 150, "USD");
  receive("USDEUR@FOREX", 0.8);
  const { value, ratio } = module.result(module.stocks, "EUR");
  near(value, 200);
  near(ratio, 0.2);
  near(module.result(module.stocks, "EUR").current, 1200);
});

test("one exchange rate serves both directions", () => {
  // Shown in dollar, paid in euro, total in euro
  const stocks = [{ isin: "A.US", purchaseCurrency: "EUR", purchasePrice: 100, quantity: 10 }];
  const { module, sent, receive } = frontend({ stocks });
  receive("A@US", 150, "USD");
  assert.deepEqual(sent.slice(1).map(({ stocks: [rate] }) => rate.symbol), ["EURUSD.FOREX"]);
  receive("EURUSD@FOREX", 1.25);
  near(module.result(module.stocks, "USD").value, 250);
  near(module.result(module.stocks, "EUR").value, 200);
});

test("pence and pounds are converted without an exchange rate", () => {
  const { module, sent, receive } = frontend({ showTotal: false, stocks: [{ isin: "C.LSE", currency: "GBP" }] });
  receive("C@LSE", 1100, "GBX");
  assert.equal(module.priceIn(module.stocks[0], "GBP").value, 11);
  assert.equal(sent.length, 1);
});
