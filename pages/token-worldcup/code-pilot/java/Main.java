import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.Map;

public class Main {
    public static void main(String[] args) throws IOException {
        Map<String, Long> totals = new HashMap<>();
        int skipped = 0;

        var reader = new BufferedReader(new InputStreamReader(System.in));
        String line;
        while ((line = reader.readLine()) != null) {
            if (line.isBlank()) {
                continue;
            }
            String[] fields =
                    Arrays.stream(line.split(",", -1)).map(String::strip).toArray(String[]::new);
            if (fields.length != 4
                    || fields[0].isEmpty()
                    || fields[1].isEmpty()
                    || !fields[2].matches("[0-9]+")
                    || !fields[3].matches("[0-9]+")
                    || Long.parseLong(fields[2]) == 0) {
                skipped++;
                continue;
            }
            long amount = Long.parseLong(fields[2]) * Long.parseLong(fields[3]);
            totals.merge(fields[0], amount, Long::sum);
        }

        totals.entrySet().stream()
                .sorted(
                        Map.Entry.<String, Long>comparingByValue(Comparator.reverseOrder())
                                .thenComparing(Map.Entry.comparingByKey()))
                .forEach(
                        e ->
                                System.out.printf(
                                        "%s %d.%02d%n",
                                        e.getKey(), e.getValue() / 100, e.getValue() % 100));
        System.out.println("skipped: " + skipped);
    }
}
