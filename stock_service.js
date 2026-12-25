const fs = require("fs");

const API = "https://eodhd.com/api";
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const REQUEST_TIMEOUT = 15 * 1000;

const isNumber = (value) => typeof value === "number" && Number.isFinite(value);

/**
 * Fetches quotes from EODHD and remembers the latest one per stock on disk.
 *
 * Every API call counts against a small daily budget, so the time of the last
 * attempt is stored too: a restart never triggers a call that is not due yet.
 */
class StockService {
  constructor({ cacheFile, onUpdate, fetch = globalThis.fetch, log = console }) {
    this.cacheFile = cacheFile;
    this.onUpdate = onUpdate;
    this.fetch = fetch;
    this.log = log;
    this.stocks = new Map();
    this.cache = this.loadCache();
  }

  /** Called on every (re)load of a browser, so it must not fetch by itself. */
  register({ apiKey, stocks }) {
    for (const { key, isin, exchange, symbol, updatesPerDay } of stocks) {
      const interval = DAY / updatesPerDay;
      const stock = this.stocks.get(key) ?? { key, isin, exchange, symbol, interval, busy: false };
      stock.apiKey = apiKey;
      // The same stock can be shown by several module instances
      stock.interval = Math.min(stock.interval, interval);
      this.stocks.set(key, stock);

      this.publish(stock);
      if (!stock.busy) this.schedule(stock);
    }
  }

  stop() {
    for (const stock of this.stocks.values()) clearTimeout(stock.timer);
  }

  entry(stock) {
    return (this.cache[stock.key] ??= {});
  }

  publish(stock) {
    const { listing, quote, error } = this.entry(stock);
    if (quote || error) this.onUpdate({ key: stock.key, listing, quote, error });
  }

  /** Milliseconds until the next API call for this stock is allowed. */
  delay(stock) {
    const { attemptedAt, failures = 0, retryable } = this.entry(stock);
    if (!attemptedAt) return 0;
    const wait = retryable
      ? Math.min(stock.interval, HOUR, MINUTE * 2 ** (failures - 1))
      : stock.interval;
    // The upper bound covers a system clock that is behind after a power cut
    return Math.min(wait, Math.max(0, attemptedAt + wait - Date.now()));
  }

  schedule(stock) {
    clearTimeout(stock.timer);
    // setTimeout can not handle more than 2^31-1 ms
    const delay = Math.min(this.delay(stock), 2 ** 31 - 1);
    stock.timer = setTimeout(() => {
      if (this.delay(stock) > 0) this.schedule(stock);
      else this.update(stock);
    }, delay);
  }

  async update(stock) {
    const entry = this.entry(stock);
    stock.busy = true;
    // Saved before the call, so a crash or power cut does not repeat it
    entry.attemptedAt = Date.now();
    entry.retryable = false;
    this.saveCache();

    try {
      if (!entry.listing) {
        entry.listing = stock.symbol ? { symbol: stock.symbol } : await this.findListing(stock);
        this.saveCache();
      }
      entry.quote = await this.getQuote(entry.listing.symbol, stock.apiKey);
      entry.failures = 0;
      delete entry.error;
      delete entry.keyRejected;
    } catch (error) {
      entry.failures = (entry.failures ?? 0) + 1;
      entry.retryable = Boolean(error.retryable);
      entry.error = error.message;
      entry.keyRejected = error.status === 401;
      this.log.error(`MMM-EODHDStocks: ${stock.key}: ${error.message}`);
    }

    entry.attemptedAt = Date.now();
    this.saveCache();
    stock.busy = false;
    this.publish(stock);
    this.schedule(stock);
  }

  async findListing({ isin, exchange, apiKey }) {
    const results = await this.request(`search/${encodeURIComponent(isin)}`, apiKey, { limit: 100 });
    const listings = (Array.isArray(results) ? results : []).filter(
      // A ticker is only unique together with its exchange
      (item) => item.ISIN === isin || (item.Code === isin && item.Exchange === exchange)
    );
    if (!listings.length) throw new Error("ISIN or symbol not found");

    const match = exchange
      ? listings.find((item) => item.Exchange === exchange)
      : (listings.find((item) => item.isPrimary) ?? listings[0]);
    const available = listings.map((item) => `${item.Exchange} (${item.Currency})`).join(", ");
    if (!match) throw new Error(`not listed on ${exchange}, available exchanges: ${available}`);

    this.log.log(`MMM-EODHDStocks: ${isin}: using ${match.Exchange}, available exchanges: ${available}`);
    return { symbol: `${match.Code}.${match.Exchange}`, name: match.Name, currency: match.Currency };
  }

  async getQuote(symbol, apiKey) {
    // European funds have one price per day and no live quote
    if (symbol.endsWith(".EUFUND")) return this.getClosingPrice(symbol, apiKey);

    const data = await this.request(`real-time/${encodeURIComponent(symbol)}`, apiKey);
    // EODHD sends "NA" for close when there was no trade yet
    const price = [data?.close, data?.previousClose].find(isNumber);
    if (price === undefined) throw new Error(`no price for ${symbol}`);
    return { price, time: isNumber(data.timestamp) ? data.timestamp * 1000 : null };
  }

  async getClosingPrice(symbol, apiKey) {
    const from = new Date(Date.now() - 30 * DAY).toISOString().slice(0, 10);
    const days = await this.request(`eod/${encodeURIComponent(symbol)}`, apiKey, { from, order: "d" });
    const latest = Array.isArray(days) ? days.find((day) => isNumber(day.close)) : undefined;
    if (!latest) throw new Error(`no price for ${symbol}`);
    return { price: latest.close, time: Date.parse(latest.date) };
  }

  async request(endpoint, apiKey, params = {}) {
    const query = new URLSearchParams({ ...params, api_token: apiKey, fmt: "json" });
    let response;
    try {
      response = await this.fetch(`${API}/${endpoint}?${query}`, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT)
      });
    } catch (error) {
      // No answer, for example because Wi-Fi is not up yet: worth a quick retry
      throw Object.assign(new Error(`EODHD unreachable (${error.message})`), { retryable: true });
    }
    if (response.ok) return response.json();

    const reasons = {
      401: "API key is not valid",
      402: "daily API limit reached",
      403: "not included in your EODHD plan",
      404: "symbol not found"
    };
    const message = `EODHD error ${response.status}: ${reasons[response.status] ?? "request failed"}`;
    throw Object.assign(new Error(message), { status: response.status });
  }

  loadCache() {
    try {
      const cache = JSON.parse(fs.readFileSync(this.cacheFile, "utf8"));
      if (!cache || typeof cache !== "object") return {};
      // The key was probably corrected before this restart, so try again at once
      for (const entry of Object.values(cache)) if (entry.keyRejected) delete entry.attemptedAt;
      return cache;
    } catch (error) {
      if (error.code !== "ENOENT") this.log.error(`MMM-EODHDStocks: cache ignored: ${error.message}`);
      return {};
    }
  }

  saveCache() {
    try {
      // Write and rename, so a power cut never leaves a half written file
      fs.writeFileSync(`${this.cacheFile}.tmp`, JSON.stringify(this.cache, null, 2));
      fs.renameSync(`${this.cacheFile}.tmp`, this.cacheFile);
    } catch (error) {
      this.log.error(`MMM-EODHDStocks: cache not saved: ${error.message}`);
    }
  }
}

module.exports = StockService;
