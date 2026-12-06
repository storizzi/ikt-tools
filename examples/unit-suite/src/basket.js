// A basket that looks its prices up in the catalogue.
const catalog = require('./catalog');

class Basket {
  constructor() { this.skus = []; }
  add(sku) { this.skus.push(sku); return this; }
  total() { return this.skus.reduce((sum, sku) => sum + catalog.priceOf(sku), 0); }
}
module.exports = { Basket };
