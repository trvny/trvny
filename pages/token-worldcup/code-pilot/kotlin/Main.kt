fun main() {
    val totals = mutableMapOf<String, Long>()
    var skipped = 0
    val digits = Regex("[0-9]+")

    generateSequence(::readlnOrNull)
        .filter { it.isNotBlank() }
        .forEach { line ->
            val fields = line.split(",").map { it.trim() }
            if (
                fields.size != 4 ||
                fields[0].isEmpty() ||
                fields[1].isEmpty() ||
                !digits.matches(fields[2]) ||
                !digits.matches(fields[3]) ||
                fields[2].toLong() == 0L
            ) {
                skipped++
            } else {
                val amount = fields[2].toLong() * fields[3].toLong()
                totals.merge(fields[0], amount, Long::plus)
            }
        }

    totals.entries
        .sortedWith(compareByDescending<Map.Entry<String, Long>> { it.value }.thenBy { it.key })
        .forEach { (name, cents) -> println("%s %d.%02d".format(name, cents / 100, cents % 100)) }
    println("skipped: $skipped")
}
