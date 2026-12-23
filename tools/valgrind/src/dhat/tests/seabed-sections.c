// Seabed: --seabed-sections measures what callgrind's marked sections
// allocate, or the whole run when the program marks none. Pass any argument
// to leave the sections unmarked.

#include <stdlib.h>
#include "callgrind/callgrind.h"

// Stored through volatile pointers, so the compiler keeps every call.
static void* volatile keep[8];

int main(int argc, char** argv)
{
   int marked = argc < 2;
   (void)argv;

   keep[0] = malloc(10000);            // live through both sections
   keep[1] = malloc(5000);             // freed before the first section
   free(keep[1]);

   if (marked) CALLGRIND_START_INSTRUMENTATION;
   keep[2] = malloc(3000);
   keep[3] = malloc(2000);             // peak: 15,000 bytes in 3 blocks
   free(keep[2]);
   keep[4] = realloc(keep[3], 4000);   // an allocation of 4,000 bytes
   if (marked) CALLGRIND_STOP_INSTRUMENTATION;

   keep[5] = malloc(50000);            // between sections, so not measured
   free(keep[5]);

   if (marked) CALLGRIND_START_INSTRUMENTATION;
   keep[6] = malloc(100);              // 14,100 bytes live, below the peak
   free(keep[6]);
   if (marked) CALLGRIND_STOP_INSTRUMENTATION;

   free(keep[4]);
   free(keep[0]);
   return 0;
}
