// Prices from a product catalogue. In real life this would call a database or a service.
function priceOf(sku) {
  throw new Error(`no catalogue in tests (asked for ${sku})`);
}
module.exports = { priceOf };
