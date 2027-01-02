$totals = [System.Collections.Generic.Dictionary[string, long]]::new()
$skipped = 0

foreach ($line in $input) {
    if (-not $line.Trim()) { continue }

    $fields = $line.Split(',').Trim()
    if ($fields.Count -ne 4 -or
        -not $fields[0] -or
        -not $fields[1] -or
        $fields[2] -notmatch '^[0-9]+$' -or
        $fields[3] -notmatch '^[0-9]+$' -or
        [long]$fields[2] -eq 0) {
        $skipped++
        continue
    }

    $total = 0L
    $null = $totals.TryGetValue($fields[0], [ref]$total)
    $totals[$fields[0]] = $total + [long]$fields[2] * [long]$fields[3]
}

$totals.GetEnumerator() |
    Sort-Object @{ Expression = 'Value'; Descending = $true }, Key |
    ForEach-Object {
        $rest = 0L
        $units = [Math]::DivRem($_.Value, 100L, [ref]$rest)
        '{0} {1}.{2:00}' -f $_.Key, $units, $rest
    }
"skipped: $skipped"
