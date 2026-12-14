#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/random.h>

static void *
work(void *arg)
{
    uint64_t remaining = *(const uint64_t *)arg;

    /* Each extra iteration executes exactly two instructions on either runner. */
#if defined(__x86_64__)
    __asm__ volatile("1: subq $1, %0\n\t"
                     "jne 1b"
                     : "+r"(remaining)
                     :
                     : "cc");
#elif defined(__aarch64__)
    __asm__ volatile("1: subs %0, %0, #1\n\t"
                     "b.ne 1b"
                     : "+r"(remaining)
                     :
                     : "cc");
#else
# error unsupported architecture
#endif

    return NULL;
}

int
main(int argc, char **argv)
{
    if (argc == 2 && strcmp(argv[1], "fail") == 0)
        return 42;

    /* Spins for a count drawn from random bytes and addresses, which inscount keeps fixed. */
    if (argc == 2 && strcmp(argv[1], "random") == 0) {
        uint8_t byte;
        if (getrandom(&byte, sizeof(byte), 0) != 1)
            return 5;
        void *heap = malloc(64);
        if (heap == NULL)
            return 6;
        uint64_t spins = 1 + byte + (((uintptr_t)heap >> 4) & 0xff) + (((uintptr_t)&byte >> 4) & 0xff);
        free(heap);
        work(&spins);
        puts("fixture complete");
        return 0;
    }

    if (argc != 4 || strcmp(argv[3], "argument with spaces") != 0)
        return 2;
    const unsigned workers = strtoul(argv[1], NULL, 10);
    const uint64_t iterations = strtoull(argv[2], NULL, 10);
    pthread_t threads[4];
    if (workers > sizeof(threads) / sizeof(*threads) || iterations == 0)
        return 2;

    if (workers == 0)
        work((void *)&iterations);
    for (unsigned i = 0; i < workers; ++i) {
        if (pthread_create(&threads[i], NULL, work, (void *)&iterations) != 0)
            return 3;
    }
    for (unsigned i = 0; i < workers; ++i) {
        if (pthread_join(threads[i], NULL) != 0)
            return 4;
    }
    puts("fixture complete");
    return 0;
}
