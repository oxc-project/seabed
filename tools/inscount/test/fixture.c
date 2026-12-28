#include <pthread.h>
#include <sched.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/random.h>
#include <time.h>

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

/* A small work pool in the shape of rayon's: workers claim tasks from a shared counter, spin
 * with sched_yield while there's nothing to do, then sleep on a condition variable. How much each
 * worker spins and which tasks it gets depend on how the threads interleave. */
struct pool {
    pthread_mutex_t lock;
    pthread_cond_t wake;
    pthread_cond_t done;
    unsigned posted;
    unsigned claimed;
    unsigned finished;
    unsigned tasks;
    int closing;
};

static void
run_task(unsigned index)
{
    uint64_t spins = 1000 + 37 * (uint64_t)(index % 13);
    work(&spins);
}

static void *
pool_worker(void *arg)
{
    struct pool *pool = arg;
    for (;;) {
        unsigned rounds = 0;
        pthread_mutex_lock(&pool->lock);
        while (pool->claimed == pool->posted && !pool->closing) {
            if (rounds++ < 64) {
                pthread_mutex_unlock(&pool->lock);
                sched_yield();
                pthread_mutex_lock(&pool->lock);
            } else {
                pthread_cond_wait(&pool->wake, &pool->lock);
            }
        }
        if (pool->claimed == pool->posted) {
            pthread_mutex_unlock(&pool->lock);
            return NULL;
        }
        unsigned index = pool->claimed++;
        pthread_mutex_unlock(&pool->lock);

        run_task(index);

        pthread_mutex_lock(&pool->lock);
        if (++pool->finished == pool->posted)
            pthread_cond_signal(&pool->done);
        pthread_mutex_unlock(&pool->lock);
    }
}

static void *
wait_forever(void *arg)
{
    static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
    pthread_mutex_lock(&lock);
    while (pthread_cond_wait(arg, &lock) == 0) {
    }
    pthread_mutex_unlock(&lock);
    return NULL;
}

static int
run_pool(unsigned workers, unsigned tasks)
{
    struct pool pool = { .tasks = tasks };
    pthread_t threads[8];
    if (workers == 0 || workers > sizeof(threads) / sizeof(*threads) || tasks == 0)
        return 2;
    pthread_mutex_init(&pool.lock, NULL);
    pthread_cond_init(&pool.wake, NULL);
    pthread_cond_init(&pool.done, NULL);
    for (unsigned i = 0; i < workers; ++i) {
        if (pthread_create(&threads[i], NULL, pool_worker, &pool) != 0)
            return 3;
    }

    /* Posts tasks in batches, so workers go idle and wake up again in between. */
    for (unsigned batch = 0; batch < 4; ++batch) {
        pthread_mutex_lock(&pool.lock);
        pool.posted = tasks * (batch + 1) / 4;
        pthread_cond_broadcast(&pool.wake);
        /* Waits with a timeout, as a pool that also checks for shutdown would. The deadline is
         * fixed rather than read from the clock: code that branches on the time counts
         * differently from run to run. */
        while (pool.finished < pool.posted) {
            const struct timespec deadline = { .tv_sec = 4102444800, .tv_nsec = 0 };
            pthread_cond_timedwait(&pool.done, &pool.lock, &deadline);
        }
        pthread_mutex_unlock(&pool.lock);
    }

    pthread_mutex_lock(&pool.lock);
    pool.closing = 1;
    pthread_cond_broadcast(&pool.wake);
    pthread_mutex_unlock(&pool.lock);
    for (unsigned i = 0; i < workers; ++i) {
        if (pthread_join(threads[i], NULL) != 0)
            return 4;
    }
    return 0;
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

    /* Allocates `outside` bytes that stay live and `outside` more that it frees, then, in a marked
     * section, `inside` bytes and then half as many, freeing each. The section allocates twice and
     * peaks at outside + inside live bytes. More allocations follow outside the section. */
    if (argc == 4 && strcmp(argv[1], "allocate") == 0) {
        size_t outside = strtoull(argv[2], NULL, 10);
        size_t inside = strtoull(argv[3], NULL, 10);
        void *volatile kept, *volatile block;
        if (outside == 0 || inside < 2)
            return 2;
        if ((kept = malloc(outside)) == NULL || (block = malloc(outside)) == NULL)
            return 6;
        free(block);
        client_request(0x43540004);
        if ((block = malloc(inside)) == NULL)
            return 6;
        free(block);
        if ((block = malloc(inside / 2)) == NULL)
            return 6;
        free(block);
        client_request(0x43540005);
        if ((block = malloc(4 * outside)) == NULL)
            return 6;
        free(block);
        free(kept);
        puts("fixture complete");
        return 0;
    }

    /* Allocates `setup` bytes, then, in a marked section, frees them before it allocates `inside`
     * bytes. The live heap rises above its level at the section's start only by what `inside`
     * exceeds `setup` by. */
    if (argc == 4 && strcmp(argv[1], "release") == 0) {
        size_t setup = strtoull(argv[2], NULL, 10);
        size_t inside = strtoull(argv[3], NULL, 10);
        void *volatile block;
        if (setup == 0 || inside == 0)
            return 2;
        if ((block = malloc(setup)) == NULL)
            return 6;
        client_request(0x43540004);
        free(block);
        if ((block = malloc(inside)) == NULL)
            return 6;
        client_request(0x43540005);
        free(block);
        puts("fixture complete");
        return 0;
    }

    /* Joins a thread that waits for a signal nobody sends. */
    if (argc == 2 && strcmp(argv[1], "deadlock") == 0) {
        static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
        static pthread_cond_t never = PTHREAD_COND_INITIALIZER;
        pthread_t thread;
        pthread_mutex_lock(&lock);
        if (pthread_create(&thread, NULL, wait_forever, &never) != 0)
            return 3;
        pthread_mutex_unlock(&lock);
        pthread_join(thread, NULL);
        return 0;
    }

    /* Runs tasks on a pool of threads that wait for each other. */
    if (argc == 4 && strcmp(argv[1], "pool") == 0) {
        int status = run_pool(strtoul(argv[2], NULL, 10), strtoul(argv[3], NULL, 10));
        if (status == 0)
            puts("fixture complete");
        return status;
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
