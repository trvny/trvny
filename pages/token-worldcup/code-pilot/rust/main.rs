use std::collections::HashMap;
use std::io::{self, BufRead};

fn number(field: &str) -> Option<u64> {
    if field.bytes().all(|b| b.is_ascii_digit()) {
        field.parse().ok()
    } else {
        None
    }
}

fn main() {
    let mut totals: HashMap<String, u64> = HashMap::new();
    let mut skipped = 0;

    for line in io::stdin().lock().lines() {
        let line = line.expect("readable stdin");
        if line.trim().is_empty() {
            continue;
        }
        let fields: Vec<&str> = line.split(',').map(str::trim).collect();
        match fields[..] {
            [customer, item, quantity, price] if !customer.is_empty() && !item.is_empty() => {
                match (number(quantity), number(price)) {
                    (Some(q), Some(p)) if q > 0 => {
                        *totals.entry(customer.to_string()).or_insert(0) += q * p;
                    }
                    _ => skipped += 1,
                }
            }
            _ => skipped += 1,
        }
    }

    let mut rows: Vec<(String, u64)> = totals.into_iter().collect();
    rows.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    for (name, cents) in rows {
        println!("{name} {}.{:02}", cents / 100, cents % 100);
    }
    println!("skipped: {skipped}");
}
