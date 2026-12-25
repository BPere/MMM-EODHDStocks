const path = require("path");
const NodeHelper = require("node_helper");
const StockService = require("./stock_service");

module.exports = NodeHelper.create({
  start() {
    this.service = new StockService({
      cacheFile: path.join(this.path, "cache.json"),
      onUpdate: (update) => this.sendSocketNotification("STOCK_UPDATE", update)
    });
  },

  stop() {
    this.service.stop();
  },

  socketNotificationReceived(notification, payload) {
    if (notification === "STOCKS_REGISTER") this.service.register(payload);
  }
});
