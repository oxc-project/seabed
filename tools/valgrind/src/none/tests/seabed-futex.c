/* Checks Seabed's emulated futexes under --seabed-deterministic=yes: waits and wakes, timeouts,
   requeues, FUTEX_WAKE_OP, and the fixed order in which runnable threads take turns. */

#include <errno.h>
#include <linux/futex.h>
#include <pthread.h>
#include <sched.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

static long futex(uint32_t* uaddr, int op, uint32_t val, const void* timeout_or_val2,
                  uint32_t* uaddr2, uint32_t val3)
{
   return syscall(SYS_futex, uaddr, op, val, timeout_or_val2, uaddr2, val3);
}

/* --- Two threads hand a token back and forth. --- */

#define ROUNDS 1000
static uint32_t token;

static void* pong(void* arg)
{
   (void)arg;
   for (int i = 0; i < ROUNDS; i++) {
      while (__atomic_load_n(&token, __ATOMIC_ACQUIRE) != 1)
         futex(&token, FUTEX_WAIT_PRIVATE, 0, NULL, NULL, 0);
      __atomic_store_n(&token, 0, __ATOMIC_RELEASE);
      futex(&token, FUTEX_WAKE_PRIVATE, 1, NULL, NULL, 0);
   }
   return NULL;
}

static void ping_pong(void)
{
   pthread_t thread;
   pthread_create(&thread, NULL, pong, NULL);
   for (int i = 0; i < ROUNDS; i++) {
      __atomic_store_n(&token, 1, __ATOMIC_RELEASE);
      futex(&token, FUTEX_WAKE_PRIVATE, 1, NULL, NULL, 0);
      while (__atomic_load_n(&token, __ATOMIC_ACQUIRE) != 0)
         futex(&token, FUTEX_WAIT_PRIVATE, 1, NULL, NULL, 0);
   }
   pthread_join(thread, NULL);
   printf("ping-pong: %d rounds\n", ROUNDS);
}

/* --- A lone waiter: a changed value, a zero timeout and a timeout nobody beats. --- */

static void timeouts(void)
{
   uint32_t word = 5;
   struct timespec zero = { 0, 0 };
   struct timespec soon = { 0, 1000 };
   long r;

   r = futex(&word, FUTEX_WAIT_PRIVATE, 4, NULL, NULL, 0);
   printf("changed value: %ld %s\n", r, r == -1 && errno == EAGAIN ? "EAGAIN" : "?");
   r = futex(&word, FUTEX_WAIT_PRIVATE, 5, &zero, NULL, 0);
   printf("zero timeout: %ld %s\n", r, r == -1 && errno == ETIMEDOUT ? "ETIMEDOUT" : "?");
   r = futex(&word, FUTEX_WAIT_PRIVATE, 5, &soon, NULL, 0);
   printf("timeout: %ld %s\n", r, r == -1 && errno == ETIMEDOUT ? "ETIMEDOUT" : "?");
}

/* --- Waiters moved from one futex to another, then woken there. --- */

static uint32_t first, second;
static uint32_t waiting;

static void* requeued_waiter(void* arg)
{
   (void)arg;
   __atomic_add_fetch(&waiting, 1, __ATOMIC_ACQ_REL);
   futex(&first, FUTEX_WAIT_PRIVATE, 0, NULL, NULL, 0);
   return NULL;
}

static void requeue(void)
{
   pthread_t threads[2];
   for (int i = 0; i < 2; i++)
      pthread_create(&threads[i], NULL, requeued_waiter, NULL);
   /* Each waiter parks before this thread runs again. */
   while (__atomic_load_n(&waiting, __ATOMIC_ACQUIRE) < 2)
      sched_yield();
   sched_yield();
   long moved = futex(&first, FUTEX_CMP_REQUEUE_PRIVATE, 0, (void*)(uintptr_t)2, &second, 0);
   long woken = futex(&second, FUTEX_WAKE_PRIVATE, 2, NULL, NULL, 0);
   for (int i = 0; i < 2; i++)
      pthread_join(threads[i], NULL);
   printf("requeue: moved %ld, woke %ld\n", moved, woken);
}

/* --- FUTEX_WAKE_OP sets one word and wakes waiters on both. --- */

static uint32_t op_word;

static void wake_op(void)
{
   uint32_t other = 0;
   /* Set op_word to 7, then wake on `other`'s futex if op_word was 0. */
   uint32_t encoded = FUTEX_OP(FUTEX_OP_SET, 7, FUTEX_OP_CMP_EQ, 0);
   long r = futex(&other, FUTEX_WAKE_OP_PRIVATE, 1, (void*)(uintptr_t)1, &op_word, encoded);
   printf("wake-op: %ld, word %u\n", r, op_word);
}

/* --- Runnable threads take turns in the order they became runnable. --- */

static char order[16];
static uint32_t position;
static uint32_t arrived;
static uint32_t gate;

static void* take_turns(void* arg)
{
   (void)arg;
   /* Creating a thread blocks, so threads start at uneven times. Each takes its number as it
      arrives and waits at the gate; the wake that opens it queues them in that order. */
   char id = (char)('0' + __atomic_fetch_add(&arrived, 1, __ATOMIC_ACQ_REL));
   while (__atomic_load_n(&gate, __ATOMIC_ACQUIRE) == 0)
      futex(&gate, FUTEX_WAIT_PRIVATE, 0, NULL, NULL, 0);
   for (int i = 0; i < 5; i++) {
      order[__atomic_fetch_add(&position, 1, __ATOMIC_ACQ_REL)] = id;
      sched_yield();
   }
   return NULL;
}

static void turns(void)
{
   pthread_t threads[3];
   for (int i = 0; i < 3; i++)
      pthread_create(&threads[i], NULL, take_turns, NULL);
   while (__atomic_load_n(&arrived, __ATOMIC_ACQUIRE) < 3)
      sched_yield();
   /* A yield after the last arrival lets that thread reach its wait. */
   sched_yield();
   __atomic_store_n(&gate, 1, __ATOMIC_RELEASE);
   futex(&gate, FUTEX_WAKE_PRIVATE, 3, NULL, NULL, 0);
   for (int i = 0; i < 3; i++)
      pthread_join(threads[i], NULL);
   printf("turns: %s\n", order);
}

int main(void)
{
   ping_pong();
   timeouts();
   requeue();
   wake_op();
   turns();
   return 0;
}
