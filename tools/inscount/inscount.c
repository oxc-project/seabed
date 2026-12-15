/* Derived from the DynamoRIO inscount and instrace_simple samples.
 * See LICENSE-DynamoRIO-samples for their copyright and redistribution terms.
 */

#include <errno.h>
#include <sys/syscall.h>

#include "dr_api.h"
#include "drmgr.h"
#include "drreg.h"

/* Callgrind's client requests for the measured section, from Valgrind's callgrind.h. */
#define CALLGRIND_START_INSTRUMENTATION 0x43540004
#define CALLGRIND_STOP_INSTRUMENTATION 0x43540005

/* The instructions valgrind.h emits for a client request: a preamble of rotations that add up to
 * nothing, then a marker instruction. The request's arguments are in memory at the address in
 * xax or x4. */
#if defined(X86_64)
static const byte request_preamble[] = { 0x48, 0xc1, 0xc7, 0x03, 0x48, 0xc1, 0xc7, 0x0d,
                                         0x48, 0xc1, 0xc7, 0x3d, 0x48, 0xc1, 0xc7, 0x33 };
static const byte request_marker[] = { 0x48, 0x87, 0xdb }; /* xchg rbx, rbx */
#elif defined(AARCH64)
static const byte request_preamble[] = { 0x8c, 0x0d, 0xcc, 0x93, 0x8c, 0x35, 0xcc, 0x93,
                                         0x8c, 0xcd, 0xcc, 0x93, 0x8c, 0xf5, 0xcc, 0x93 };
static const byte request_marker[] = { 0x4a, 0x01, 0x0a, 0xaa }; /* orr x10, x10, x10 */
#else
#    error unsupported architecture
#endif

typedef struct {
    /* The thread's instruction counter, which each block adds its instructions to on entry. */
    uint64 *counter;
    /* The counter's value when the current measured section started. */
    uint64 section_start;
    bool measuring;
    uint64 measured;
    uint64 sections;
} thread_counts_t;

static app_pc main_module_start;
static process_id_t target_pid;
static reg_id_t counter_segment;
static uint counter_offset;
static int thread_slot;
static void *total_lock;
static uint64 total;
static uint64 measured;
static uint64 sections;
static void *random_lock;
static uint64 random_state = 0x5eabed;

static void
fail(const char *message)
{
    dr_fprintf(STDERR, "seabed-inscount: %s\n", message);
    dr_abort_with_code(1);
}

/* splitmix64: a fixed sequence, so every run sees the same "random" bytes. */
static uint64
next_random(void)
{
    uint64 z = (random_state += 0x9e3779b97f4a7c15ULL);
    z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
    z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
    return z ^ (z >> 31);
}

static bool
filter_syscall(void *context, int sysnum)
{
    return sysnum == SYS_getrandom;
}

/* Answers getrandom from the fixed sequence instead of the kernel. Random hash seeds, such as
 * Rust's RandomState, would otherwise change the instructions a program executes. */
static bool
pre_syscall(void *context, int sysnum)
{
    if (sysnum != SYS_getrandom)
        return true;
    byte *buffer = (byte *)dr_syscall_get_param(context, 0);
    size_t length = (size_t)dr_syscall_get_param(context, 1);
    byte chunk[256];
    size_t done = 0;
    dr_mutex_lock(random_lock);
    while (done < length) {
        size_t size = length - done < sizeof(chunk) ? length - done : sizeof(chunk);
        uint64 value = 0;
        for (size_t i = 0; i < size; i++) {
            if (i % 8 == 0)
                value = next_random();
            chunk[i] = (byte)(value >> (8 * (i % 8)));
        }
        size_t written = 0;
        if (!dr_safe_write(buffer + done, size, chunk, &written) || written != size) {
            dr_mutex_unlock(random_lock);
            dr_syscall_set_result(context, (reg_t)-EFAULT);
            return false;
        }
        done += size;
    }
    dr_mutex_unlock(random_lock);
    dr_syscall_set_result(context, (reg_t)length);
    return false;
}

static void
thread_init(void *context)
{
    thread_counts_t *counts = dr_thread_alloc(context, sizeof(*counts));
    *counts = (thread_counts_t){
        .counter = (uint64 *)(dr_get_dr_segment_base(counter_segment) + counter_offset)
    };
    if (!drmgr_set_tls_field(context, thread_slot, counts))
        fail("could not register the thread's instruction counter");
}

static void
thread_exit(void *context)
{
    thread_counts_t *counts = drmgr_get_tls_field(context, thread_slot);
    /* DynamoRIO also delivers callbacks in a forked child. */
    if (dr_get_process_id() == target_pid) {
        /* A section still open at exit ends there. */
        if (counts->measuring) {
            counts->measured += *counts->counter - counts->section_start;
            counts->sections++;
        }
        dr_mutex_lock(total_lock);
        total += *counts->counter;
        measured += counts->measured;
        sections += counts->sections;
        dr_mutex_unlock(total_lock);
    }
    dr_thread_free(context, counts, sizeof(*counts));
}

static void
process_exit(void)
{
    if (dr_get_process_id() != target_pid)
        return;

    /* DynamoRIO delivers the remaining thread exits before this callback. A program that marks
     * measured sections gets only those counted. */
    dr_fprintf(STDERR, "\nseabed.instructions=%llu\nseabed.sections=%llu\n",
               (unsigned long long)(sections > 0 ? measured : total), (unsigned long long)sections);
    dr_mutex_destroy(total_lock);
    drmgr_unregister_pre_syscall_event(pre_syscall);
    drmgr_unregister_filter_syscall_event(filter_syscall);
    dr_mutex_destroy(random_lock);
    drmgr_unregister_tls_field(thread_slot);
    dr_raw_tls_cfree(counter_offset, 1);
    drreg_exit();
    drmgr_exit();
}

/* Counts the application instructions from `instr` to the end of its block. An emulated
 * sequence counts as the one instruction it emulates. */
static uint
count_instructions(instr_t *instr)
{
    uint count = 0;
    bool in_emulation = false;
    for (; instr != NULL; instr = instr_get_next(instr)) {
        if (drmgr_is_emulation_start(instr)) {
            ++count;
            in_emulation = true;
        } else if (drmgr_is_emulation_end(instr)) {
            in_emulation = false;
        } else if (!in_emulation && instr_is_app(instr)) {
            ++count;
        }
    }
    return count;
}

/* Whether `instr` is the marker instruction of a Valgrind client request. On x86, DynamoRIO
 * replaces the marker with a placeholder that it notes as an annotation, at the marker's address. */
static bool
is_client_request(instr_t *instr)
{
#if defined(X86_64)
    if (instr_get_note(instr) != (void *)DR_NOTE_ANNOTATION && instr_get_opcode(instr) != OP_xchg)
        return false;
#else
    if (instr_get_opcode(instr) != OP_orr)
        return false;
#endif
    app_pc pc = instr_get_app_pc(instr);
    if (pc == NULL)
        return false;
    byte bytes[sizeof(request_preamble) + sizeof(request_marker)];
    size_t read = 0;
    if (!dr_safe_read(pc - sizeof(request_preamble), sizeof(bytes), bytes, &read) ||
        read != sizeof(bytes))
        return false;
    for (size_t i = 0; i < sizeof(request_preamble); i++) {
        if (bytes[i] != request_preamble[i])
            return false;
    }
    for (size_t i = 0; i < sizeof(request_marker); i++) {
        if (bytes[sizeof(request_preamble) + i] != request_marker[i])
            return false;
    }
    return true;
}

/* Starts or ends a measured section. The block already added `uncounted` instructions after the
 * request to the counter on entry, so they're taken off. */
static void
handle_client_request(uint uncounted)
{
    void *context = dr_get_current_drcontext();
    dr_mcontext_t mcontext = { .size = sizeof(mcontext), .flags = DR_MC_INTEGER };
    if (!dr_get_mcontext(context, &mcontext))
        fail("could not read a client request");
#if defined(X86_64)
    const ptr_uint_t *arguments = (const ptr_uint_t *)mcontext.xax;
#else
    const ptr_uint_t *arguments = (const ptr_uint_t *)mcontext.r4;
#endif
    ptr_uint_t request;
    if (!dr_safe_read(arguments, sizeof(request), &request, NULL))
        return;

    thread_counts_t *counts = drmgr_get_tls_field(context, thread_slot);
    uint64 now = *counts->counter - uncounted;
    if (request == CALLGRIND_START_INSTRUMENTATION && !counts->measuring) {
        counts->measuring = true;
        counts->section_start = now;
    } else if (request == CALLGRIND_STOP_INSTRUMENTATION && counts->measuring) {
        counts->measuring = false;
        counts->measured += now - counts->section_start;
        counts->sections++;
    }
}

static dr_emit_flags_t
analyze_block(void *context, void *tag, instrlist_t *block, bool for_trace,
              bool translating, void **data)
{
    *data = NULL;
    module_data_t *module = dr_lookup_module(dr_fragment_app_pc(tag));
    if (module == NULL)
        return DR_EMIT_DEFAULT;
    bool in_main_module = module->start == main_module_start;
    dr_free_module_data(module);
    if (!in_main_module)
        return DR_EMIT_DEFAULT;

    *data = (void *)(ptr_uint_t)count_instructions(instrlist_first(block));
    return DR_EMIT_DEFAULT;
}

static dr_emit_flags_t
instrument_block(void *context, void *tag, instrlist_t *block, instr_t *instr,
                 bool for_trace, bool translating, void *data)
{
    if (data == NULL)
        return DR_EMIT_DEFAULT;

    if (instr == instrlist_first_app(block)) {
        drmgr_disable_auto_predication(context, block);
        reg_id_t scratch;
        if (drreg_reserve_register(context, block, instr, NULL, &scratch) != DRREG_SUCCESS)
            fail("could not reserve a register for the instruction counter");

        dr_insert_read_raw_tls(context, block, instr, counter_segment, counter_offset, scratch);
        instrlist_meta_preinsert(block, instr,
                                 XINST_CREATE_add(context, opnd_create_reg(scratch),
                                                  OPND_CREATE_INT16((int)(ptr_uint_t)data)));
        dr_insert_write_raw_tls(context, block, instr, counter_segment, counter_offset, scratch);
        if (drreg_unreserve_register(context, block, instr, scratch) != DRREG_SUCCESS)
            fail("could not restore the instruction counter register");
    }

    /* After the counter update, when a request starts the block. */
    if (instr_is_app(instr) && is_client_request(instr)) {
        dr_insert_clean_call_ex(context, block, instr, (void *)handle_client_request,
                                DR_CLEANCALL_READS_APP_CONTEXT, 1,
                                OPND_CREATE_INT32(count_instructions(instr_get_next(instr))));
    }
    return DR_EMIT_DEFAULT;
}

DR_EXPORT void
dr_client_main(client_id_t id, int argc, const char *argv[])
{
    dr_set_client_name("Seabed instruction counter", "https://github.com/oxc-project/seabed/issues");
    target_pid = dr_get_process_id();
    module_data_t *main_module = dr_get_main_module();
    if (main_module == NULL)
        fail("could not identify the target executable");
    main_module_start = main_module->start;
    dr_free_module_data(main_module);

    drreg_options_t reg_options = { .struct_size = sizeof(reg_options), .num_spill_slots = 2 };
    if (!drmgr_init() || drreg_init(&reg_options) != DRREG_SUCCESS)
        fail("could not initialize DynamoRIO extensions");

    thread_slot = drmgr_register_tls_field();
    if (thread_slot < 0 || !dr_raw_tls_calloc(&counter_segment, &counter_offset, 1, 0))
        fail("could not allocate per-thread instruction counters");
    total_lock = dr_mutex_create();
    random_lock = dr_mutex_create();
    if (!drmgr_register_filter_syscall_event(filter_syscall) ||
        !drmgr_register_pre_syscall_event(pre_syscall) ||
        !drmgr_register_thread_init_event(thread_init) ||
        !drmgr_register_thread_exit_event(thread_exit) ||
        !drmgr_register_exit_event(process_exit) ||
        !drmgr_register_bb_instrumentation_event(analyze_block, instrument_block, NULL))
        fail("could not register DynamoRIO callbacks");
}
