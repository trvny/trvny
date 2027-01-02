package main

import (
	"bufio"
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
)

func main() {
	totals := map[string]uint64{}
	skipped := 0

	scanner := bufio.NewScanner(os.Stdin)
	for scanner.Scan() {
		line := scanner.Text()
		if strings.TrimSpace(line) == "" {
			continue
		}
		fields := strings.Split(line, ",")
		for i := range fields {
			fields[i] = strings.TrimSpace(fields[i])
		}
		if len(fields) != 4 || fields[0] == "" || fields[1] == "" {
			skipped++
			continue
		}
		quantity, errQ := strconv.ParseUint(fields[2], 10, 64)
		price, errP := strconv.ParseUint(fields[3], 10, 64)
		if errQ != nil || errP != nil || quantity == 0 {
			skipped++
			continue
		}
		totals[fields[0]] += quantity * price
	}

	names := make([]string, 0, len(totals))
	for name := range totals {
		names = append(names, name)
	}
	slices.SortFunc(names, func(a, b string) int {
		if totals[a] != totals[b] {
			if totals[a] > totals[b] {
				return -1
			}
			return 1
		}
		return strings.Compare(a, b)
	})

	for _, name := range names {
		fmt.Printf("%s %d.%02d\n", name, totals[name]/100, totals[name]%100)
	}
	fmt.Printf("skipped: %d\n", skipped)
}
