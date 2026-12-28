// Seabed: --seabed-sections measures what callgrind's marked sections
// allocate, or the whole run when the program marks none. Pass any argument
// to leave the sections unmarked.

#include <stdlib.h>
#include "callgrind/callgrind.h"

// Stored through volatile pointers, so the compiler keeps every call.
static void* volatile keep[11];

int main(int argc, char** argv)
{
   int marked = argc < 2;
   (void)argv;

   keep[0] = malloc(10000);            // live through both sections
   keep[1] = malloc(5000);             // freed before the first section
   free(keep[1]);

   if (marked) CALLGRIND_START_INSTRUMENTATION;
   keep[2] = malloc(3000);
   keep[3] = malloc(2000);             // peak: 15,000 bytes in 3 blocks, up 5,000
   free(keep[2]);
   keep[4] = realloc(keep[3], 4000);   // an allocation of 4,000 bytes
   if (marked) CALLGRIND_STOP_INSTRUMENTATION;

   keep[5] = malloc(50000);            // between sections, so not measured
   free(keep[5]);

   if (marked) CALLGRIND_START_INSTRUMENTATION;
   keep[6] = malloc(100);              // 14,100 bytes live, below the peak
   free(keep[6]);
   if (marked) CALLGRIND_STOP_INSTRUMENTATION;

   if (marked) CALLGRIND_START_INSTRUMENTATION;
   free(keep[0]);                      // 14,000 bytes live at the start, now 4,000
   keep[7] = malloc(8000);             // 12,000 bytes live, so no growth
   if (marked) CALLGRIND_STOP_INSTRUMENTATION;
   free(keep[7]);

   if (marked) CALLGRIND_START_INSTRUMENTATION;
   keep[8] = malloc(5500);             // peak growth: from 4,000 to 9,500 bytes
   if (marked) CALLGRIND_START_INSTRUMENTATION;   // starts another section
   keep[9] = malloc(1000);             // up 1,000 from the latest start
   if (marked) CALLGRIND_STOP_INSTRUMENTATION;    // ends it, and the outer one
   keep[10] = malloc(20000);           // so not measured
   if (marked) CALLGRIND_STOP_INSTRUMENTATION;    // changes nothing

   free(keep[10]);
   free(keep[9]);
   free(keep[8]);
   free(keep[4]);
   return 0;
}
