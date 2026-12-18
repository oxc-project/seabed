
/*--------------------------------------------------------------------*/
/*--- Deterministic randomness for reproducible measurements.      ---*/
/*---                                            pub_core_seabed.h ---*/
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

#ifndef __PUB_CORE_SEABED_H
#define __PUB_CORE_SEABED_H

//--------------------------------------------------------------------
// PURPOSE: With --seabed-deterministic=yes, the client gets the same
// "random" bytes on every run, so code that seeds hash tables or picks
// addresses from them executes the same instructions every time.
// Each thread draws from its own fixed stream, so the bytes a thread
// sees don't depend on how the scheduler interleaves threads.
//--------------------------------------------------------------------

#include "pub_core_basics.h"

/* Fills buf with the next len bytes of thread tid's stream. */
extern void VG_(seabed_random_bytes) ( ThreadId tid, void* buf, SizeT len );

/* Fills the 16 bytes that the AT_RANDOM auxv entry points to. */
extern void VG_(seabed_auxv_random) ( UChar* buf );

/* Records which file descriptors read from the kernel's random devices,
   so reads from them can be answered from the thread's stream. */
extern void VG_(seabed_note_open)  ( Int fd, const HChar* path );
extern void VG_(seabed_note_close) ( Int fd );
extern Bool VG_(seabed_is_random_fd) ( Int fd );

#endif   // __PUB_CORE_SEABED_H

/*--------------------------------------------------------------------*/
/*--- end                                                          ---*/
/*--------------------------------------------------------------------*/
