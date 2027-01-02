<?php

$totals = [];
$skipped = 0;

while (($line = fgets(STDIN)) !== false) {
    if (trim($line) === '') {
        continue;
    }
    $fields = array_map('trim', explode(',', $line));
    if (
        count($fields) !== 4
        || $fields[0] === ''
        || $fields[1] === ''
        || !ctype_digit($fields[2])
        || !ctype_digit($fields[3])
        || (int) $fields[2] === 0
    ) {
        $skipped++;
        continue;
    }
    [$customer, , $quantity, $price] = $fields;
    $totals[$customer] = ($totals[$customer] ?? 0) + $quantity * $price;
}

uksort($totals, fn ($a, $b) => [$totals[$b], $a] <=> [$totals[$a], $b]);

foreach ($totals as $name => $cents) {
    printf("%s %d.%02d\n", $name, intdiv($cents, 100), $cents % 100);
}
echo "skipped: $skipped\n";
