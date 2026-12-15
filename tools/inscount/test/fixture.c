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

/* Issues a Valgrind client request the way valgrind.h does. */
static void
client_request(unsigned long request)
{
    volatile unsigned long args[6] = { request, 0, 0, 0, 0, 0 };
    unsigned long result = 0;
#if defined(__x86_64__)
    __asm__ volatile("rolq $3, %%rdi\n\trolq $13, %%rdi\n\t"
                     "rolq $61, %%rdi\n\trolq $51, %%rdi\n\t"
                     "xchgq %%rbx, %%rbx"
                     : "=d"(result)
                     : "a"(&args[0]), "0"(result)
                     : "cc", "memory");
#elif defined(__aarch64__)
    __asm__ volatile("mov x3, %1\n\t"
                     "mov x4, %2\n\t"
                     "ror x12, x12, #3\n\tror x12, x12, #13\n\t"
                     "ror x12, x12, #51\n\tror x12, x12, #61\n\t"
                     "orr x10, x10, x10\n\t"
                     "mov %0, x3"
                     : "=r"(result)
                     : "r"(result), "r"(&args[0])
                     : "cc", "memory", "x3", "x4");
#endif
    (void)result;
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

    /* Spins before, inside, and after a section marked the way callgrind's
     * CALLGRIND_START_INSTRUMENTATION and CALLGRIND_STOP_INSTRUMENTATION mark it. */
    if (argc == 4 && strcmp(argv[1], "marked") == 0) {
        uint64_t outside = strtoull(argv[2], NULL, 10);
        uint64_t inside = strtoull(argv[3], NULL, 10);
        if (outside == 0 || inside == 0)
            return 2;
        work(&outside);
        client_request(0x43540004);
        work(&inside);
        client_request(0x43540005);
        work(&outside);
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
