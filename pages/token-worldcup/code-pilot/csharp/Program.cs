using System.Text.RegularExpressions;

var totals = new Dictionary<string, long>();
var skipped = 0;
var digits = new Regex("^[0-9]+$");

string? line;
while ((line = Console.ReadLine()) != null)
{
    if (string.IsNullOrWhiteSpace(line))
    {
        continue;
    }

    var fields = line.Split(',', StringSplitOptions.TrimEntries);
    if (
        fields.Length != 4
        || fields[0] == ""
        || fields[1] == ""
        || !digits.IsMatch(fields[2])
        || !digits.IsMatch(fields[3])
        || long.Parse(fields[2]) == 0
    )
    {
        skipped++;
        continue;
    }

    var amount = long.Parse(fields[2]) * long.Parse(fields[3]);
    totals[fields[0]] = totals.GetValueOrDefault(fields[0]) + amount;
}

foreach (
    var (name, cents) in totals
        .OrderByDescending(e => e.Value)
        .ThenBy(e => e.Key, StringComparer.Ordinal)
)
{
    Console.WriteLine($"{name} {cents / 100}.{cents % 100:00}");
}
Console.WriteLine($"skipped: {skipped}");
