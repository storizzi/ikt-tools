function total(items) { return items.reduce((s, i) => s + i.price * i.qty, 0); }
function applyDiscount(amount, pct) {
  if (pct < 0 || pct > 100) throw new Error('bad discount');
  return Math.round(amount * (100 - pct)) / 100;
}
module.exports = { total, applyDiscount };
