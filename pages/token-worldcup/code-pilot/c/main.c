#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    char *name;
    unsigned long long cents;
} Customer;

static char *trim(char *s)
{
    while (isspace((unsigned char)*s))
        s++;
    char *end = s + strlen(s);
    while (end > s && isspace((unsigned char)end[-1]))
        end--;
    *end = '\0';
    return s;
}

static int is_number(const char *s)
{
    return *s && strspn(s, "0123456789") == strlen(s);
}

static int compare(const void *a, const void *b)
{
    const Customer *x = a, *y = b;
    if (x->cents != y->cents)
        return x->cents < y->cents ? 1 : -1;
    return strcmp(x->name, y->name);
}

int main(void)
{
    Customer *customers = NULL;
    size_t count = 0, capacity = 0;
    int skipped = 0;
    char line[1024];

    while (fgets(line, sizeof line, stdin)) {
        if (!*trim(line))
            continue;

        char *fields[4];
        int n = 0;
        for (char *start = line; start; n++) {
            char *comma = strchr(start, ',');
            if (comma)
                *comma = '\0';
            if (n < 4)
                fields[n] = trim(start);
            start = comma ? comma + 1 : NULL;
        }

        if (n != 4 || !*fields[0] || !*fields[1] || !is_number(fields[2]) ||
            !is_number(fields[3]) || strtoull(fields[2], NULL, 10) == 0) {
            skipped++;
            continue;
        }

        size_t i = 0;
        while (i < count && strcmp(customers[i].name, fields[0]) != 0)
            i++;
        if (i == count) {
            if (count == capacity) {
                capacity = capacity ? capacity * 2 : 16;
                customers = realloc(customers, capacity * sizeof *customers);
                if (!customers)
                    return 1;
            }
            customers[count].name = strdup(fields[0]);
            customers[count].cents = 0;
            count++;
        }
        customers[i].cents +=
            strtoull(fields[2], NULL, 10) * strtoull(fields[3], NULL, 10);
    }

    qsort(customers, count, sizeof *customers, compare);
    for (size_t i = 0; i < count; i++) {
        printf("%s %llu.%02llu\n", customers[i].name, customers[i].cents / 100,
               customers[i].cents % 100);
        free(customers[i].name);
    }
    printf("skipped: %d\n", skipped);
    free(customers);
    return 0;
}
