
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
#include "pub_core_libcassert.h"
#include "pub_core_libcbase.h"
#include "pub_core_mallocfree.h"
#include "pub_core_options.h"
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

/*--------------------------------------------------------------------*/
/*--- end                                                          ---*/
/*--------------------------------------------------------------------*/
