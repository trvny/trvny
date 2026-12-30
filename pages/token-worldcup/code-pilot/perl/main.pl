use strict;
use warnings;

my %totals;
my $skipped = 0;

while ( my $line = <STDIN> ) {
    next unless $line =~ /\S/;
    my @fields = map { s/^\s+|\s+$//gr } split /,/, $line, -1;
    my ( $customer, $item, $quantity, $price ) = @fields;
    unless (@fields == 4
        && $customer ne ''
        && $item ne ''
        && $quantity =~ /^[0-9]+$/
        && $price    =~ /^[0-9]+$/
        && $quantity > 0 )
    {
        $skipped++;
        next;
    }
    $totals{$customer} += $quantity * $price;
}

for my $name ( sort { $totals{$b} <=> $totals{$a} || $a cmp $b } keys %totals ) {
    my $cents = $totals{$name};
    printf "%s %d.%02d\n", $name, $cents / 100, $cents % 100;
}
print "skipped: $skipped\n";
