/* global Module, Log, config */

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
    this.updates = {};
    this.requestedRates = new Set();
    this.stocks = this.config.stocks.map((stock) => {
      // Also accepts the EODHD notation with the exchange behind it, such as MRNA.US
      const [, isin, suffix] = String(stock.isin ?? "").trim().toUpperCase().match(/^(.*?)(?:\.([^.]*))?$/);
      const exchange = String(stock.exchange ?? suffix ?? "").trim().toUpperCase();
      const currency = String(stock.currency ?? "").trim().toUpperCase();
      const purchaseCurrency = String(stock.purchaseCurrency ?? "").trim().toUpperCase();
      return { ...stock, isin, exchange, currency, purchaseCurrency, key: exchange ? `${isin}@${exchange}` : isin };
    }).filter((stock) => stock.isin);

    if (!this.config.apiKey || !this.stocks.length) return;
    this.register(this.stocks.map(({ key, isin, exchange, updatesPerDay }) => ({
      key,
      isin,
      exchange,
      updatesPerDay: this.validRate(updatesPerDay ?? this.config.updatesPerDay)
    })));
  },

  register(stocks) {
    this.sendSocketNotification("STOCKS_REGISTER", { apiKey: this.config.apiKey, stocks });
  },

  validRate(value) {
    if (Number.isFinite(value) && value > 0) return value;
    Log.warn(`${this.name}: updatesPerDay must be a number above 0, using ${this.defaults.updatesPerDay}`);
    return this.defaults.updatesPerDay;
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
    const { listing } = this.updates[stock.key] ?? {};
    const name = stock.name || listing?.name || stock.isin;
    const currency = stock.currency || listing?.currency;
    const { value: price, failed } = this.priceIn(stock, currency);
    const element = this.line("eodhdstocks-stock");

    // An error only shows when there is no earlier price to fall back on
    if (price === undefined) {
      element.append(this.line("dimmed small", this.translate(failed ? "NO_DATA" : "LOADING", { name })));
      return element;
    }

    const first = this.line("eodhdstocks-price");
    if (this.config.showName) first.append(this.span("", name));
    if (this.config.showPrice) {
      first.append(this.span("bright", this.money(price, currency)));
    }
    if (this.config.showValue && stock.quantity > 0) {
      const value = this.money(price * stock.quantity, currency);
      first.append(this.config.showPrice ? this.span("", `/ ${value}`) : this.span("bright", value));
    }
    if (first.children.length) element.append(first);

    const { showProfit, showPercentage } = this.config;
    const result = this.positions().includes(stock) ? this.result([stock], currency) : {};
    if (result.value !== undefined && (showProfit || showPercentage)) {
      element.append(this.resultElement(result, currency, showProfit, showPercentage));
    }
    return element;
  },

  totalElement() {
    const { showValue, showProfit, showPercentage, totalCurrency } = this.config;
    if (!this.totalEnabled() || !this.positions().length) return null;

    const name = this.config.totalName || this.translate("TOTAL");
    const element = this.line("eodhdstocks-stock eodhdstocks-total");
    const total = this.result(this.positions(), totalCurrency);
    // A total without all positions would be misleading
    if (total.value === undefined) {
      const text = this.translate(total.failed ? "NO_TOTAL" : "LOADING", { name });
      element.append(this.line("dimmed small", text));
      return element;
    }
    const first = this.line("eodhdstocks-price");
    first.append(this.span("", name));
    if (showValue) first.append(this.span("bright", this.money(total.current, totalCurrency)));
    element.append(first);
    if (showProfit || showPercentage) {
      element.append(this.resultElement(total, totalCurrency, showProfit, showPercentage));
    }
    return element;
  },

  resultElement({ value, ratio }, currency, showValue, showRatio) {
    const parts = [];
    if (showValue) parts.push(this.money(value, currency, true));
    if (showRatio) {
      parts.push(this.format(ratio, { style: "percent", ...this.decimals(2), ...this.signed }));
    }
    const element = this.line("dimmed xsmall", `(${parts.join(" / ")})`);
    if (this.config.colorized && value) {
      element.classList.add(value > 0 ? "eodhdstocks-up" : "eodhdstocks-down");
    }
    return element;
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
    const pair = `${base(from)}${base(to)}`;
    return { key: base(from) === base(to) ? null : `${pair}@FOREX`, pair, factor };
  },

  requestRates() {
    const positions = this.positions();
    for (const stock of this.stocks) {
      const listed = this.updates[stock.key]?.listing?.currency;
      if (!listed) continue;
      const isPosition = positions.includes(stock);
      // The display currency of a hidden stock is not used, so it needs no exchange rate
      const targets = this.isVisible(stock) ? [stock.currency || listed] : [];
      if (isPosition && this.totalEnabled()) targets.push(this.config.totalCurrency);
      for (const target of targets) {
        this.requestRate(listed, target);
        if (isPosition) this.requestRate(stock.purchaseCurrency || listed, target);
      }
    }
  },

  requestRate(from, to) {
    const { key, pair } = this.conversion(from, to);
    // The opposite rate is just as good and saves a call
    if (!key || this.requestedRates.has(key) || this.requestedRates.has(this.conversion(to, from).key)) return;
    this.requestedRates.add(key);
    // The symbol is known, so this takes no lookup. One rate per day is accurate enough.
    this.register([{ key, isin: pair, exchange: "FOREX", symbol: `${pair}.FOREX`, updatesPerDay: 1 }]);
  },

  /** Converted amount as { value }, or { failed } while the exchange rate is not known. */
  convert(amount, from, to) {
    const { key, factor } = this.conversion(from, to);
    if (!key) return { value: amount * factor };
    const { quote, error } = this.updates[key] ?? {};
    if (quote) return { value: amount * quote.price * factor };
    const opposite = this.updates[this.conversion(to, from).key]?.quote;
    if (opposite) return { value: (amount / opposite.price) * factor };
    return { failed: Boolean(error || this.updates[this.conversion(to, from).key]?.error) };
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

  format(value, options) {
    return new Intl.NumberFormat(config.locale || config.language, options).format(value);
  },

  line(className, text = "") {
    const element = document.createElement("div");
    element.className = className;
    element.textContent = text;
    return element;
  },

  span(className, text) {
    const element = document.createElement("span");
    element.className = className;
    element.textContent = text;
    return element;
  }
});
