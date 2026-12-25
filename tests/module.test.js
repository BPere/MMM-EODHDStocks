const { test } = require("node:test");
const assert = require("node:assert/strict");
const { frontend, text } = require("./frontend");

const ISIN = "US0378331005";
const STOCKS = [
  { isin: "AAA", name: "Alpha", purchasePrice: 50, quantity: 10 },
  { isin: "BBB", name: "Beta", currency: "GBP", purchasePrice: 100, quantity: 2 }
];
const PRICES = {
  AAA: { listing: { currency: "EUR" }, quote: { price: 60 } },
  BBB: { listing: { currency: "USD" }, quote: { price: 150 } },
  "EURUSD@FOREX": { quote: { price: 2 } },
  "GBPUSD@FOREX": { quote: { price: 2.5 } }
};

function render(options, show = []) {
  const { module, sent } = frontend({
    showValue: true,
    stocks: STOCKS.map((stock, i) => ({ ...stock, show: show[i] })),
    ...options
  });
  for (const [key, update] of Object.entries(PRICES)) {
    module.socketNotificationReceived("STOCK_UPDATE", { key, ...update });
  }
  const lines = module.getDom().children.map(text);
  const registered = sent.flatMap(({ stocks }) => stocks.map(({ key }) => key));
  return { stocks: lines.slice(0, -1), total: lines.at(-1), registered };
}

test("all stock lines show by default", () => {
  const { stocks, total } = render();
  assert.equal(stocks.length, 2);
  assert.match(total, /^TOTAL €750\.00 \(\+€150\.00 \/ \+25\.00%\)$/);
});

test("a hidden stock still counts in the total", () => {
  const { stocks, total, registered } = render({}, [undefined, false]);
  assert.equal(stocks.length, 1);
  assert.match(stocks[0], /^Alpha/);
  assert.equal(total, render().total);
  // No exchange rate for a display currency that does not show
  assert.deepEqual(registered, ["AAA", "BBB", "EURUSD@FOREX"]);
});

test("showStocks false leaves only the total", () => {
  const { stocks, total } = render({ showStocks: false });
  assert.deepEqual(stocks, []);
  assert.equal(total, render().total);
});

test("show on a stock overrides showStocks", () => {
  const { stocks, total } = render({ showStocks: false }, [undefined, true]);
  assert.equal(stocks.length, 1);
  assert.match(stocks[0], /^Beta/);
  assert.equal(total, render().total);
});

test("totalName changes the label of the total", () => {
  assert.match(render({ totalName: "Portfolio" }).total, /^Portfolio €750\.00 /);
});

test("the config accepts ISINs and symbols with an exchange", () => {
  const { sent } = frontend({ stocks: ["MRNA.US", "LU2485534999.EUFUND", "brk-b.us", ISIN].map((isin) => ({ isin })) });
  assert.deepEqual(sent[0].stocks.map((stock) => stock.key), ["MRNA@US", "LU2485534999@EUFUND", "BRK-B@US", ISIN]);
});

test("the total converts every position and asks for each exchange rate once", () => {
  const { module, receive, rates } = frontend({ stocks: [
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
  assert.deepEqual(rates(), ["EURUSD.FOREX", "EURGBP.FOREX"]);
  receive("EURUSD@FOREX", 1 / 0.9);
  receive("EURGBP@FOREX", 1 / 1.2);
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
  const { module, receive, rates } = frontend({ showTotal: false, stocks });
  receive("A@US", 150, "USD");
  assert.equal(module.priceIn(module.stocks[0], "EUR").value, undefined);
  receive("EURUSD@FOREX", 1 / 0.8);
  near(module.priceIn(module.stocks[0], "EUR").value, 120);
  const { value, ratio } = module.result(module.stocks, "EUR");
  near(value, 400);
  near(ratio, 0.5);
  assert.deepEqual(rates(), ["EURUSD.FOREX"]);
});

test("purchaseCurrency sets the currency of purchasePrice", () => {
  const stocks = [{ isin: "A.US", currency: "EUR", purchaseCurrency: "eur", purchasePrice: 100, quantity: 10 }];
  const { module, receive } = frontend({ stocks });
  receive("A@US", 150, "USD");
  receive("EURUSD@FOREX", 1 / 0.8);
  const { value, ratio } = module.result(module.stocks, "EUR");
  near(value, 200);
  near(ratio, 0.2);
  near(module.result(module.stocks, "EUR").current, 1200);
});

test("one exchange rate serves both directions", () => {
  // Shown in dollar, paid in euro, total in euro
  const stocks = [{ isin: "A.US", purchaseCurrency: "EUR", purchasePrice: 100, quantity: 10 }];
  const { module, receive, rates } = frontend({ stocks });
  receive("A@US", 150, "USD");
  assert.deepEqual(rates(), ["EURUSD.FOREX"]);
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

test("the order in which prices arrive does not change the exchange rate that is used", () => {
  const stocks = [
    { isin: "A.US", purchaseCurrency: "EUR", purchasePrice: 1, quantity: 1 },
    { isin: "B.US", purchasePrice: 1, quantity: 1 }
  ];
  for (const order of [["A@US", "B@US"], ["B@US", "A@US"]]) {
    const { receive, rates } = frontend({ stocks });
    for (const key of order) receive(key, 2, "USD");
    assert.deepEqual(rates(), ["EURUSD.FOREX"]);
  }
});

test("totalCurrency is not case sensitive", () => {
  const { module, receive, rates } = frontend({ totalCurrency: "eur", stocks: [{ isin: "A.XETRA", purchasePrice: 1, quantity: 1 }] });
  receive("A@XETRA", 2, "EUR");
  assert.deepEqual(rates(), []);
  assert.match(text(module.getDom().children.at(-1)), /^TOTAL \(\+€1\.00/);
});

test("an old price is marked with its date when the last update failed", () => {
  const { module, receive } = frontend({ stocks: [{ isin: "A.XETRA", name: "Alpha", purchasePrice: 1, quantity: 1 }] });
  const lines = () => module.getDom().children.map(text);
  const quote = { price: 2, time: Date.UTC(2026, 0, 5, 12) };
  receive("A@XETRA", 2, "EUR", { quote, error: "daily API limit reached" });
  assert.equal(lines().length, 2);
  for (const line of lines()) assert.match(line, /OUTDATED \(Jan 5\)$/);
  receive("A@XETRA", 2, "EUR", { quote });
  for (const line of lines()) assert.doesNotMatch(line, /OUTDATED/);
});

test("a failed exchange rate marks only the lines that use it", () => {
  const { module, receive } = frontend({ stocks: [{ isin: "A.US", name: "Alpha", purchasePrice: 1, quantity: 1 }] });
  receive("A@US", 2, "USD");
  receive("EURUSD@FOREX", 1.25, undefined, { error: "daily API limit reached" });
  const [stock, total] = module.getDom().children.map(text);
  assert.doesNotMatch(stock, /OUTDATED/);
  assert.match(total, /OUTDATED$/);
});
