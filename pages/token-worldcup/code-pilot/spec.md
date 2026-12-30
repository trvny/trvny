# Task: order report

Read `customer,item,quantity,price` lines from stdin. Price is in integer cents.

- Trim whitespace around every field. Ignore blank lines.
- A line is invalid unless it has exactly 4 fields, non-empty customer and item,
  quantity of digits only and above 0, price of digits only.
- Print one `customer total` line per customer, total as units with 2 decimals,
  sorted by total descending, then customer ascending.
- Last line: `skipped: N` (number of invalid lines).

Standard library only.
