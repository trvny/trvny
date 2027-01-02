totals = Hash.new(0)
skipped = 0

$stdin.each_line do |line|
  next if line.strip.empty?

  fields = line.split(",", -1).map(&:strip)
  customer, item, quantity, price = fields
  unless fields.size == 4 && !customer.empty? && !item.empty? &&
         quantity.match?(/\A[0-9]+\z/) && price.match?(/\A[0-9]+\z/) &&
         quantity.to_i.positive?
    skipped += 1
    next
  end
  totals[customer] += quantity.to_i * price.to_i
end

totals.sort_by { |name, cents| [-cents, name] }.each do |name, cents|
  puts format("%s %d.%02d", name, *cents.divmod(100))
end
puts "skipped: #{skipped}"
