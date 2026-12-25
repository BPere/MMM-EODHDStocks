/* global Module, config */

Module.register("MMM-EODHDStocks", {
  defaults: {
    apiKey: "",
    updatesPerDay: 4,
    stocks: [],
    showStocks: true,
    showName: true,
    showPrice: true,
    showValue: false,
    showProfit: true,
    showPercentage: true,
    showTotal: true,
    totalName: "",
    totalCurrency: "EUR",
    colorized: true
  },

  getTranslations() {
    return { en: "translations/en.json", nl: "translations/nl.json" };
  },

  getStyles() {
    return ["MMM-EODHDStocks.css"];
  },

  start() {
    this.updates = Object.create(null);
    this.requestedRates = new Set();
    this.totalCurrency = this.code(this.config.totalCurrency) || this.defaults.totalCurrency;
    this.stocks = this.config.stocks.map((stock) => {
      // Also accepts the EODHD notation with the exchange behind it, such as MRNA.US
      const [, isin, suffix] = this.code(stock.isin).match(/^(.*?)(?:\.([^.]*))?$/);
      const exchange = this.code(stock.exchange ?? suffix);
      const currency = this.code(stock.currency);
      const purchaseCurrency = this.code(stock.purchaseCurrency);
      return { ...stock, isin, exchange, currency, purchaseCurrency, key: exchange ? `${isin}@${exchange}` : isin };
    }).filter((stock) => stock.isin);

    if (!this.config.apiKey || !this.stocks.length) return;
    this.register(this.stocks.map(({ key, isin, exchange, updatesPerDay }) => ({
      key,
      isin,
      exchange,
      updatesPerDay: updatesPerDay ?? this.config.updatesPerDay
    })));
  },

  register(stocks) {
    this.sendSocketNotification("STOCKS_REGISTER", { apiKey: this.config.apiKey, stocks });
  },

  /** ISINs, exchanges and currencies are always in capitals. */
  code(value) {
    return String(value ?? "").trim().toUpperCase();
  },

  socketNotificationReceived(notification, payload) {
    if (notification !== "STOCK_UPDATE") return;
    const { key } = payload;
    if (!this.stocks.some((stock) => stock.key === key) && !this.requestedRates.has(key)) return;
    this.updates[key] = payload;
    this.requestRates();
    this.updateDom();
  },

  getDom() {
    const wrapper = document.createElement("div");
    if (!this.config.apiKey) {
      wrapper.append(this.line("dimmed small", this.translate("NO_API_KEY")));
    } else if (!this.stocks.length) {
      wrapper.append(this.line("dimmed small", this.translate("NO_STOCKS")));
    } else {
      wrapper.append(...this.stocks.filter((stock) => this.isVisible(stock)).map((stock) => this.stockElement(stock)));
      const total = this.totalElement();
      if (total) wrapper.append(total);
    }
    return wrapper;
  },

  stockElement(stock) {
    const { showName, showPrice, showValue } = this.config;
    const { listing } = this.updates[stock.key] ?? {};
    const name = stock.name || listing?.name || stock.isin;
    const currency = stock.currency || listing?.currency;
    const { value: price, failed } = this.priceIn(stock, currency);
    const className = "eodhdstocks-stock";
    // An error only replaces the price when there is no earlier one to fall back on
    if (price === undefined) return this.messageRow(className, failed ? "NO_DATA" : "LOADING", name);

    const spans = [];
    if (showName) spans.push(this.span("", name));
    if (showPrice) spans.push(this.span("bright", this.money(price, currency)));
    if (showValue && stock.quantity > 0) {
      const value = this.money(price * stock.quantity, currency);
      spans.push(showPrice ? this.span("", `/ ${value}`) : this.span("bright", value));
    }
    const result = this.positions().includes(stock) ? this.result([stock], currency) : {};
    return this.row(className, spans, result, currency, this.sources(stock, currency));
  },

  totalElement() {
    const positions = this.positions();
    if (!this.totalEnabled() || !positions.length) return null;

    const currency = this.totalCurrency;
    const name = this.config.totalName || this.translate("TOTAL");
    const total = this.result(positions, currency);
    const className = "eodhdstocks-stock eodhdstocks-total";
    // A total without all positions would be misleading
    if (total.value === undefined) return this.messageRow(className, total.failed ? "NO_TOTAL" : "LOADING", name);

    const spans = [this.span("", name)];
    if (this.config.showValue) spans.push(this.span("bright", this.money(total.current, currency)));
    return this.row(className, spans, total, currency, positions.flatMap((stock) => this.sources(stock, currency)));
  },

  messageRow(className, message, name) {
    const element = this.line(className);
    element.append(this.line("dimmed small", this.translate(message, { name })));
    return element;
  },

  row(className, spans, result, currency, sources) {
    const element = this.line(className);
    if (spans.length) {
      const first = this.line("eodhdstocks-price");
      first.append(...spans);
      element.append(first);
    }
    if (result.value !== undefined && (this.config.showProfit || this.config.showPercentage)) {
      element.append(this.resultElement(result, currency));
    }
    const outdated = this.outdatedText(sources);
    if (outdated) element.append(this.line("dimmed xsmall", outdated));
    return element;
  },

  resultElement({ value, ratio }, currency) {
    const parts = [];
    if (this.config.showProfit) parts.push(this.money(value, currency, true));
    if (this.config.showPercentage) {
      parts.push(this.format(ratio, { style: "percent", ...this.decimals(2), ...this.signed }));
    }
    const element = this.line("dimmed xsmall", `(${parts.join(" / ")})`);
    if (this.config.colorized && value) {
      element.classList.add(value > 0 ? "eodhdstocks-up" : "eodhdstocks-down");
    }
    return element;
  },

  /** Keys of the price and exchange rates that are used to show a stock in a currency. */
  sources(stock, currency) {
    const listed = this.updates[stock.key].listing.currency;
    const keys = [stock.key, this.conversion(listed, currency).key];
    if (this.positions().includes(stock)) {
      keys.push(this.conversion(stock.purchaseCurrency || listed, currency).key);
    }
    return keys.filter(Boolean);
  },

  /** Warning with the date of the oldest price, when the last update of a price failed. */
  outdatedText(keys) {
    const failed = keys.map((key) => this.updates[key]).filter((update) => update?.error);
    if (!failed.length) return "";
    const times = failed.map(({ quote }) => quote?.time).filter(Boolean);
    const text = this.translate("OUTDATED");
    if (!times.length) return text;
    const date = new Intl.DateTimeFormat(this.locale(), { day: "numeric", month: "short" });
    return `${text} (${date.format(Math.min(...times))})`;
  },

  totalEnabled() {
    const { showTotal, showValue, showProfit, showPercentage } = this.config;
    return showTotal && (showValue || showProfit || showPercentage);
  },

  /** Only about the line of the stock itself: hidden stocks still count in the total. */
  isVisible(stock) {
    return stock.show ?? this.config.showStocks;
  },

  positions() {
    return this.stocks.filter(({ purchasePrice, quantity }) => purchasePrice > 0 && quantity > 0);
  },

  /** How to convert between currencies: key is null when no exchange rate is needed. */
  conversion(from, to) {
    // London prices can be in pence
    const base = (currency) => (currency === "GBX" ? "GBP" : currency);
    const factor = (from === "GBX" ? 0.01 : 1) * (to === "GBX" ? 100 : 1);
    const [source, target] = [base(from), base(to)];
    if (source === target) return { key: null, factor };

    // One fixed direction per pair, so the opposite rate never costs an extra call.
    // The usual market order avoids tiny rates with few significant digits.
    const rank = (currency) => (this.majors.indexOf(currency) + 1) || this.majors.length + 1;
    const inverse = rank(source) > rank(target) || (rank(source) === rank(target) && source > target);
    const pair = inverse ? `${target}${source}` : `${source}${target}`;
    return { key: `${pair}@FOREX`, pair, factor, inverse };
  },

  requestRates() {
    const positions = this.positions();
    for (const stock of this.stocks) {
      const listed = this.updates[stock.key]?.listing?.currency;
      if (!listed) continue;
      const isPosition = positions.includes(stock);
      // The display currency of a hidden stock is not used, so it needs no exchange rate
      const targets = this.isVisible(stock) ? [stock.currency || listed] : [];
      if (isPosition && this.totalEnabled()) targets.push(this.totalCurrency);
      for (const target of targets) {
        this.requestRate(listed, target);
        if (isPosition) this.requestRate(stock.purchaseCurrency || listed, target);
      }
    }
  },

  requestRate(from, to) {
    const { key, pair } = this.conversion(from, to);
    if (!key || this.requestedRates.has(key)) return;
    this.requestedRates.add(key);
    // The symbol is known, so this takes no lookup. One rate per day is accurate enough.
    this.register([{ key, isin: pair, exchange: "FOREX", symbol: `${pair}.FOREX`, updatesPerDay: 1 }]);
  },

  /** Converted amount as { value }, or { failed } while the exchange rate is not known. */
  convert(amount, from, to) {
    const { key, factor, inverse } = this.conversion(from, to);
    if (!key) return { value: amount * factor };
    const { quote, error } = this.updates[key] ?? {};
    if (!quote) return { failed: Boolean(error) };
    return { value: amount * factor * (inverse ? 1 / quote.price : quote.price) };
  },

  /** Current price as { value }, or { failed } while it is not known. */
  priceIn(stock, currency) {
    const { listing, quote, error } = this.updates[stock.key] ?? {};
    if (!quote) return { failed: Boolean(error) };
    return this.convert(quote.price, listing.currency, currency);
  },

  /** Profit on one or more positions as { value, ratio, current }, or { failed } while a price is not known. */
  result(positions, currency) {
    let value = 0;
    let invested = 0;
    for (const stock of positions) {
      const price = this.priceIn(stock, currency);
      if (price.value === undefined) return price;
      const purchaseCurrency = stock.purchaseCurrency || this.updates[stock.key].listing.currency;
      const purchase = this.convert(stock.purchasePrice, purchaseCurrency, currency);
      if (purchase.value === undefined) return purchase;
      value += (price.value - purchase.value) * stock.quantity;
      invested += purchase.value * stock.quantity;
    }
    return { value, ratio: value / invested, current: invested + value };
  },

  majors: ["EUR", "GBP", "AUD", "NZD", "USD", "CAD", "CHF", "JPY"],

  signed: { signDisplay: "exceptZero" },

  decimals(minimum, maximum = minimum) {
    return { minimumFractionDigits: minimum, maximumFractionDigits: maximum };
  },

  money(value, currency, signed = false) {
    // Penny stocks need more than two decimals to be readable
    const digits = !signed && Math.abs(value) < 1 ? this.decimals(2, 4) : this.decimals(2);
    const sign = signed ? this.signed : {};
    try {
      return this.format(value, { style: "currency", currency, ...digits, ...sign });
    } catch {
      return `${this.format(value, { ...digits, ...sign })} ${currency ?? ""}`.trim();
    }
  },

  locale() {
    return config.locale || config.language;
  },

  format(value, options) {
    return new Intl.NumberFormat(this.locale(), options).format(value);
  },

  line(className, text) {
    return this.element("div", className, text);
  },

  span(className, text) {
    return this.element("span", className, text);
  },

  element(tag, className, text = "") {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
  }
});
