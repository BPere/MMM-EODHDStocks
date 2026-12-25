/** Loads the browser part of the module with a minimal imitation of MagicMirror. */
let definition;
global.Module = { register: (name, module) => { definition = module; } };
global.config = { language: "en" };
global.document = {
  createElement: () => ({
    children: [],
    className: "",
    textContent: "",
    classList: { add() {} },
    append(...elements) { this.children.push(...elements); }
  })
};
require("../MMM-EODHDStocks");

function frontend(config) {
  const sent = [];
  const module = Object.assign(Object.create(definition), {
    config: { ...definition.defaults, apiKey: "k", ...config },
    translate: (key) => key,
    sendSocketNotification: (name, payload) => sent.push(payload),
    updateDom() {}
  });
  module.start();
  const receive = (key, price, currency, extra) => module.socketNotificationReceived("STOCK_UPDATE", {
    key, listing: { currency }, quote: { price }, ...extra
  });
  /** Symbols of the exchange rates that were asked for. */
  const rates = () => sent.slice(1).map(({ stocks: [rate] }) => rate.symbol);
  return { module, sent, receive, rates };
}

const text = (element) => [element.textContent, ...element.children.map(text)].filter(Boolean).join(" ");

module.exports = { frontend, text };
