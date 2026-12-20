
/*--------------------------------------------------------------------*/
/*--- Deterministic randomness for reproducible measurements.      ---*/
/*---                                                   m_seabed.c ---*/
/*--------------------------------------------------------------------*/

/*
   This file is part of Valgrind, a dynamic binary instrumentation
   framework.

   Copyright (C) 2026 Oxc contributors

   This program is free software; you can redistribute it and/or
   modify it under the terms of the GNU General Public License as
   published by the Free Software Foundation; either version 3 of the
   License, or (at your option) any later version.

   This program is distributed in the hope that it will be useful, but
   WITHOUT ANY WARRANTY; without even the implied warranty of
   MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
   General Public License for more details.

   You should have received a copy of the GNU General Public License
   along with this program; if not, see <http://www.gnu.org/licenses/>.

   The GNU General Public License is contained in the file COPYING.
*/

#include "pub_core_basics.h"
#include "pub_core_vki.h"
#include "pub_core_vkiscnums.h"
#include "pub_core_aspacemgr.h"
#include "pub_core_libcassert.h"
#include "pub_core_libcbase.h"
#include "pub_core_libcprint.h"
#include "pub_core_mallocfree.h"
#include "pub_core_options.h"
#include "pub_core_scheduler.h"
#include "pub_core_syscall.h"
#include "pub_core_threadstate.h"
#include "pub_core_seabed.h"      /* self */

/* Every stream starts from this seed, mixed with the stream's index. */
#define SEABED_SEED 0x5EABED5EABED5EABULL

/* splitmix64: small, fast, and good enough for hash seeds. */
static ULong next_u64 ( ULong* state )
{
   ULong z = (*state += 0x9E3779B97F4A7C15ULL);
   z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
   z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
   return z ^ (z >> 31);
}

static void fill ( ULong* state, UChar* out, SizeT len )
{
   SizeT i = 0;
   while (i < len) {
      ULong v = next_u64(state);
      Int   b;
      for (b = 0; b < 8 && i < len; b++, i++) {
         out[i] = (UChar)(v & 0xFF);
         v >>= 8;
      }
   }
}

/* One stream per ThreadId, created on first use. */
static ULong* streams = NULL;
static Bool*  started = NULL;

void VG_(seabed_random_bytes) ( ThreadId tid, void* buf, SizeT len )
{
   vg_assert(VG_(clo_seabed_deterministic));
   if (streams == NULL) {
      streams = VG_(calloc)("seabed.streams", VG_N_THREADS, sizeof(ULong));
      started = VG_(calloc)("seabed.started", VG_N_THREADS, sizeof(Bool));
   }
   vg_assert(tid < VG_N_THREADS);
   if (!started[tid]) {
      streams[tid] = SEABED_SEED ^ ((ULong)tid * 0xD1B54A32D192ED03ULL);
      started[tid] = True;
   }
   fill(&streams[tid], (UChar*)buf, len);
}

void VG_(seabed_auxv_random) ( UChar* buf )
{
   /* A stream of its own, so it doesn't shift thread 1's bytes. */
   ULong state = SEABED_SEED ^ 0xA7A7A7A7A7A7A7A7ULL;
   vg_assert(VG_(clo_seabed_deterministic));
   fill(&state, buf, 16);
}

/* Descriptors below this limit are tracked; reads from others reach the
   kernel as usual. */
#define SEABED_MAX_FD 4096

static UChar random_fds[SEABED_MAX_FD / 8];

static void set_random_fd ( Int fd, Bool on )
{
   if (fd < 0 || fd >= SEABED_MAX_FD)
      return;
   if (on)
      random_fds[fd / 8] |= (UChar)(1 << (fd % 8));
   else
      random_fds[fd / 8] &= (UChar)~(1 << (fd % 8));
}

void VG_(seabed_note_open) ( Int fd, const HChar* path )
{
   if (!VG_(clo_seabed_deterministic))
      return;
   set_random_fd(fd, path != NULL
                     && (VG_(strcmp)(path, "/dev/urandom") == 0
                         || VG_(strcmp)(path, "/dev/random") == 0));
}

void VG_(seabed_note_close) ( Int fd )
{
   if (!VG_(clo_seabed_deterministic))
      return;
   set_random_fd(fd, False);
}

Bool VG_(seabed_is_random_fd) ( Int fd )
{
   if (!VG_(clo_seabed_deterministic) || fd < 0 || fd >= SEABED_MAX_FD)
      return False;
   return (random_fds[fd / 8] & (1 << (fd % 8))) != 0;
}

/* ------------------------------------------------------------------
   Deterministic scheduling
   ------------------------------------------------------------------ */

/* An emulated futex waiter. Waiters wake oldest first, by `seq`. */
typedef struct {
   Bool  waiting;
   Addr  addr;
   UInt  bitset;
   Bool  timed;
   ULong seq;
   /* What the wait returns: 0, or a VKI_E* error. */
   Int   result;
} Waiter;

static Bool             sched_ready = False;
/* Each thread sleeps on its own word until another thread passes it the
   turn. These are Valgrind's futexes, not the client's. */
static volatile UInt*   turn_words;
/* Runnable threads waiting for the turn, oldest first. A thread is in
   the queue at most once, so it never needs more than VG_N_THREADS
   slots. */
static ThreadId*        queue;
static Bool*            queued;
static UInt             queue_head, queue_len;
static Waiter*          waiters;
static ULong            next_seq;
static Addr*            clear_tids;

static void sched_init ( void )
{
   if (sched_ready)
      return;
   turn_words = VG_(calloc)("seabed.turn_words", VG_N_THREADS, sizeof(UInt));
   queue      = VG_(calloc)("seabed.queue", VG_N_THREADS, sizeof(ThreadId));
   queued     = VG_(calloc)("seabed.queued", VG_N_THREADS, sizeof(Bool));
   waiters    = VG_(calloc)("seabed.waiters", VG_N_THREADS, sizeof(Waiter));
   clear_tids = VG_(calloc)("seabed.clear_tids", VG_N_THREADS, sizeof(Addr));
   queue_head = queue_len = 0;
   next_seq   = 0;
   /* The main thread starts with the turn. */
   turn_words[1] = 1;
   sched_ready = True;
}

static void push ( ThreadId tid )
{
   vg_assert(tid > 0 && tid < VG_N_THREADS);
   vg_assert(!queued[tid]);
   vg_assert(queue_len < VG_N_THREADS);
   queue[(queue_head + queue_len) % VG_N_THREADS] = tid;
   queue_len++;
   queued[tid] = True;
}

static ThreadId pop ( void )
{
   ThreadId tid;
   if (queue_len == 0)
      return VG_INVALID_THREADID;
   tid = queue[queue_head];
   queue_head = (queue_head + 1) % VG_N_THREADS;
   queue_len--;
   queued[tid] = False;
   return tid;
}

static void give_turn ( ThreadId tid )
{
   __atomic_store_n(&turn_words[tid], 1, __ATOMIC_RELEASE);
   VG_(do_syscall3)(__NR_futex, (UWord)&turn_words[tid],
                    VKI_FUTEX_WAKE | VKI_FUTEX_PRIVATE_FLAG, 1);
}

void VG_(seabed_wait_turn) ( ThreadId tid )
{
   volatile UInt* word;
   sched_init();
   vg_assert(tid > 0 && tid < VG_N_THREADS);
   word = &turn_words[tid];
   while (__atomic_load_n(word, __ATOMIC_ACQUIRE) == 0)
      VG_(do_syscall4)(__NR_futex, (UWord)word,
                       VKI_FUTEX_WAIT | VKI_FUTEX_PRIVATE_FLAG, 0, 0);
   __atomic_store_n(word, 0, __ATOMIC_RELAXED);
}

/* Ends tid's wait with `result` and queues it. */
static void end_wait ( ThreadId tid, Int result )
{
   vg_assert(waiters[tid].waiting);
   waiters[tid].waiting = False;
   waiters[tid].result  = result;
   push(tid);
}

/* The longest-waiting thread among those matching addr and bitset. */
static ThreadId oldest_waiter ( Addr addr, UInt bitset )
{
   ThreadId best = VG_INVALID_THREADID;
   UInt     i;
   for (i = 1; i < VG_N_THREADS; i++) {
      if (waiters[i].waiting && waiters[i].addr == addr
          && (waiters[i].bitset & bitset) != 0
          && (best == VG_INVALID_THREADID || waiters[i].seq < waiters[best].seq))
         best = i;
   }
   return best;
}

static Int wake ( Addr addr, Int count, UInt bitset )
{
   Int woken = 0;
   while (woken < count) {
      ThreadId tid = oldest_waiter(addr, bitset);
      if (tid == VG_INVALID_THREADID)
         break;
      end_wait(tid, 0);
      woken++;
   }
   return woken;
}

void VG_(seabed_pass_turn) ( ThreadId tid, Bool requeue )
{
   ThreadId next;
   UInt     i;
   vg_assert(sched_ready);
   if (requeue)
      push(tid);
   next = pop();
   if (next == VG_INVALID_THREADID) {
      /* Nothing can run, so the longest timed wait runs out. No clock is
         involved: a timeout matters only once every thread is waiting. */
      for (i = 1; i < VG_N_THREADS; i++) {
         if (waiters[i].waiting && waiters[i].timed
             && (next == VG_INVALID_THREADID || waiters[i].seq < waiters[next].seq))
            next = i;
      }
      if (next == VG_INVALID_THREADID) {
         VG_(umsg)("seabed: every thread is waiting on a futex that no thread "
                   "will wake\n");
         VG_(exit)(1);
      }
      end_wait(next, VKI_ETIMEDOUT);
      next = pop();
   }
   give_turn(next);
}

void VG_(seabed_thread_created) ( ThreadId tid )
{
   vg_assert(sched_ready);
   vg_assert(!waiters[tid].waiting);
   push(tid);
}

void VG_(seabed_set_clear_tid) ( ThreadId tid, Addr addr )
{
   sched_init();
   clear_tids[tid] = addr;
}

void VG_(seabed_thread_exiting) ( ThreadId tid )
{
   Addr addr;
   vg_assert(sched_ready);
   addr = clear_tids[tid];
   clear_tids[tid] = 0;
   /* What the kernel would do on exit with CLONE_CHILD_CLEARTID: zero the
      tid and wake one thread joining this one. */
   if (addr != 0 && VG_(am_is_valid_for_client)(addr, sizeof(UInt), VKI_PROT_WRITE)) {
      *(volatile UInt*)addr = 0;
      wake(addr, 1, 0xFFFFFFFF);
   }
}

Bool VG_(seabed_interrupt) ( ThreadId tid )
{
   if (!sched_ready || !waiters[tid].waiting)
      return False;
   end_wait(tid, VKI_EINTR);
   return True;
}

void VG_(seabed_fork_child) ( ThreadId me )
{
   UInt i;
   if (!sched_ready)
      return;
   for (i = 0; i < VG_N_THREADS; i++) {
      turn_words[i] = 0;
      queued[i] = False;
      waiters[i].waiting = False;
      if (i != me)
         clear_tids[i] = 0;
   }
   queue_head = queue_len = 0;
}

static Bool read_u32 ( Addr addr, UInt* value )
{
   if (!VG_(am_is_valid_for_client)(addr, sizeof(UInt), VKI_PROT_READ))
      return False;
   *value = *(volatile UInt*)addr;
   return True;
}

/* Parks tid until a wake, an interrupt or, when nothing else can run, a
   timeout. */
static SysRes park ( ThreadId tid, Addr addr, UInt bitset, Bool timed )
{
   Int result;
   vg_assert(!waiters[tid].waiting);
   waiters[tid].waiting = True;
   waiters[tid].addr    = addr;
   waiters[tid].bitset  = bitset;
   waiters[tid].timed   = timed;
   waiters[tid].seq     = next_seq++;
   waiters[tid].result  = 0;
   VG_(release_BigLock)(tid, VgTs_WaitSys, "seabed futex wait");
   VG_(acquire_BigLock)(tid, "seabed futex wait");
   result = waiters[tid].result;
   return result == 0 ? VG_(mk_SysRes_Success)(0) : VG_(mk_SysRes_Error)(result);
}

/* FUTEX_WAKE_OP's operation on *uaddr2; returns whether to also wake
   waiters on uaddr2. */
static Bool wake_op ( Addr uaddr2, UInt encoded, SysRes* error )
{
   UInt op     = (encoded >> 28) & 0xF;
   UInt cmp    = (encoded >> 24) & 0xF;
   Int  oparg  = ((Int)(encoded << 8)) >> 20;
   Int  cmparg = ((Int)(encoded << 20)) >> 20;
   UInt old, new;
   if (op & 8) {
      oparg = 1 << (oparg & 31);
      op &= 7;
   }
   if (!read_u32(uaddr2, &old)
       || !VG_(am_is_valid_for_client)(uaddr2, sizeof(UInt), VKI_PROT_WRITE)) {
      *error = VG_(mk_SysRes_Error)(VKI_EFAULT);
      return False;
   }
   switch (op) {
      case 0: new = (UInt)oparg; break;
      case 1: new = old + (UInt)oparg; break;
      case 2: new = old | (UInt)oparg; break;
      case 3: new = old & ~(UInt)oparg; break;
      case 4: new = old ^ (UInt)oparg; break;
      default:
         *error = VG_(mk_SysRes_Error)(VKI_ENOSYS);
         return False;
   }
   *(volatile UInt*)uaddr2 = new;
   switch (cmp) {
      case 0: return (Int)old == cmparg;
      case 1: return (Int)old != cmparg;
      case 2: return (Int)old <  cmparg;
      case 3: return (Int)old <= cmparg;
      case 4: return (Int)old >  cmparg;
      case 5: return (Int)old >= cmparg;
      default:
         *error = VG_(mk_SysRes_Error)(VKI_ENOSYS);
         return False;
   }
}

SysRes VG_(seabed_futex) ( ThreadId tid, UWord uaddr, UWord op_word,
                           UWord val, UWord timeout_or_val2,
                           UWord uaddr2, UWord val3 )
{
   Int  op = (Int)op_word & ~(VKI_FUTEX_PRIVATE_FLAG | VKI_FUTEX_CLOCK_REALTIME);
   UInt current;
   UInt i;

   sched_init();
   if (uaddr % sizeof(UInt) != 0)
      return VG_(mk_SysRes_Error)(VKI_EINVAL);

   switch (op) {
      case VKI_FUTEX_WAIT:
      case VKI_FUTEX_WAIT_BITSET: {
         UInt bitset = op == VKI_FUTEX_WAIT ? 0xFFFFFFFF : (UInt)val3;
         if (bitset == 0)
            return VG_(mk_SysRes_Error)(VKI_EINVAL);
         if (!read_u32(uaddr, &current))
            return VG_(mk_SysRes_Error)(VKI_EFAULT);
         if (current != (UInt)val)
            return VG_(mk_SysRes_Error)(VKI_EAGAIN);
         if (timeout_or_val2 != 0 && op == VKI_FUTEX_WAIT) {
            /* A relative timeout of zero is a poll, which times out now. */
            Long ts[2];
            if (!VG_(am_is_valid_for_client)(timeout_or_val2, sizeof(ts), VKI_PROT_READ))
               return VG_(mk_SysRes_Error)(VKI_EFAULT);
            VG_(memcpy)(ts, (void*)timeout_or_val2, sizeof(ts));
            if (ts[0] == 0 && ts[1] == 0)
               return VG_(mk_SysRes_Error)(VKI_ETIMEDOUT);
         }
         return park(tid, uaddr, bitset, timeout_or_val2 != 0);
      }
      case VKI_FUTEX_WAKE:
      case VKI_FUTEX_WAKE_BITSET: {
         UInt bitset = op == VKI_FUTEX_WAKE ? 0xFFFFFFFF : (UInt)val3;
         if (bitset == 0)
            return VG_(mk_SysRes_Error)(VKI_EINVAL);
         return VG_(mk_SysRes_Success)(wake(uaddr, (Int)val, bitset));
      }
      case VKI_FUTEX_CMP_REQUEUE:
         if (!read_u32(uaddr, &current))
            return VG_(mk_SysRes_Error)(VKI_EFAULT);
         if (current != (UInt)val3)
            return VG_(mk_SysRes_Error)(VKI_EAGAIN);
         /* fallthrough */
      case VKI_FUTEX_REQUEUE: {
         Int woken = wake(uaddr, (Int)val, 0xFFFFFFFF);
         Int moved = 0;
         if (uaddr2 == uaddr) {
            /* Requeueing onto the same word leaves the waiters where they
               are; count them instead of moving one forever. */
            for (i = 1; i < VG_N_THREADS && moved < (Int)timeout_or_val2; i++)
               if (waiters[i].waiting && waiters[i].addr == uaddr)
                  moved++;
            return VG_(mk_SysRes_Success)(woken + moved);
         }
         while (moved < (Int)timeout_or_val2) {
            ThreadId waiter = oldest_waiter(uaddr, 0xFFFFFFFF);
            if (waiter == VG_INVALID_THREADID)
               break;
            waiters[waiter].addr = uaddr2;
            moved++;
         }
         return VG_(mk_SysRes_Success)(woken + moved);
      }
      case VKI_FUTEX_WAKE_OP: {
         SysRes error = VG_(mk_SysRes_Success)(0);
         Bool   also  = wake_op(uaddr2, (UInt)val3, &error);
         Int    woken;
         if (sr_isError(error))
            return error;
         woken = wake(uaddr, (Int)val, 0xFFFFFFFF);
         if (also)
            woken += wake(uaddr2, (Int)timeout_or_val2, 0xFFFFFFFF);
         return VG_(mk_SysRes_Success)(woken);
      }
      default:
         VG_(umsg)("seabed: futex operation %d isn't supported with "
                   "--seabed-deterministic=yes\n", op);
         return VG_(mk_SysRes_Error)(VKI_ENOSYS);
   }
}

/*--------------------------------------------------------------------*/
/*--- end                                                          ---*/
/*--------------------------------------------------------------------*/
