import { readFileSync } from "node:fs";

const totals = new Map<string, number>();
let skipped = 0;
const digits = /^[0-9]+$/;

for (const line of readFileSync(0, "utf8").split("\n")) {
  if (!line.trim()) continue;
  const fields: string[] = line.split(",").map((f) => f.trim());
  const [customer, item, quantity, price] = fields;
  if (
    fields.length !== 4 ||
    !customer ||
    !item ||
    !digits.test(quantity) ||
    !digits.test(price) ||
    Number(quantity) === 0
  ) {
    skipped++;
    continue;
  }
  const amount = Number(quantity) * Number(price);
  totals.set(customer, (totals.get(customer) ?? 0) + amount);
}

const rows: [string, number][] = [...totals].sort(
  ([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0),
);
for (const [name, cents] of rows) {
  console.log(`${name} ${(cents / 100).toFixed(2)}`);
}
console.log(`skipped: ${skipped}`);
