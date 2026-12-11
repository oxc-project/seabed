/* Derived from the DynamoRIO inscount and instrace_simple samples.
 * See LICENSE-DynamoRIO-samples for their copyright and redistribution terms.
 */

#include "dr_api.h"
#include "drmgr.h"
#include "drreg.h"

static app_pc main_module_start;
static process_id_t target_pid;
static reg_id_t counter_segment;
static uint counter_offset;
static int thread_slot;
static void *total_lock;
static uint64 total;

static void
fail(const char *message)
{
    dr_fprintf(STDERR, "seabed-inscount: %s\n", message);
    dr_abort_with_code(1);
}

static void
thread_init(void *context)
{
    byte *base = dr_get_dr_segment_base(counter_segment);
    if (!drmgr_set_tls_field(context, thread_slot, base + counter_offset))
        fail("could not register the thread's instruction counter");
}

static void
thread_exit(void *context)
{
    /* DynamoRIO also delivers callbacks in a forked child. */
    if (dr_get_process_id() != target_pid)
        return;

    const uint64 *counter = drmgr_get_tls_field(context, thread_slot);
    dr_mutex_lock(total_lock);
    total += *counter;
    dr_mutex_unlock(total_lock);
}

static void
process_exit(void)
{
    if (dr_get_process_id() != target_pid)
        return;

    /* DynamoRIO delivers the remaining thread exits before this callback. */
    dr_fprintf(STDERR, "\nseabed.instructions=%llu\n", (unsigned long long)total);
    dr_mutex_destroy(total_lock);
    drmgr_unregister_tls_field(thread_slot);
    dr_raw_tls_cfree(counter_offset, 1);
    drreg_exit();
    drmgr_exit();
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

    uint count = 0;
    bool in_emulation = false;
    for (instr_t *instr = instrlist_first(block); instr != NULL; instr = instr_get_next(instr)) {
        if (drmgr_is_emulation_start(instr)) {
            ++count;
            in_emulation = true;
        } else if (drmgr_is_emulation_end(instr)) {
            in_emulation = false;
        } else if (!in_emulation && instr_is_app(instr)) {
            ++count;
        }
    }
    *data = (void *)(ptr_uint_t)count;
    return DR_EMIT_DEFAULT;
}

static dr_emit_flags_t
instrument_block(void *context, void *tag, instrlist_t *block, instr_t *instr,
                 bool for_trace, bool translating, void *data)
{
    if (data == NULL || instr != instrlist_first_app(block))
        return DR_EMIT_DEFAULT;

    drmgr_disable_auto_predication(context, block);
    reg_id_t scratch;
    if (drreg_reserve_register(context, block, instr, NULL, &scratch) != DRREG_SUCCESS)
        fail("could not reserve a register for the instruction counter");

    dr_insert_read_raw_tls(context, block, instr, counter_segment, counter_offset, scratch);
    instrlist_meta_preinsert(
        block, instr,
        XINST_CREATE_add(context, opnd_create_reg(scratch), OPND_CREATE_INT16((int)(ptr_uint_t)data)));
    dr_insert_write_raw_tls(context, block, instr, counter_segment, counter_offset, scratch);
    if (drreg_unreserve_register(context, block, instr, scratch) != DRREG_SUCCESS)
        fail("could not restore the instruction counter register");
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
    if (!drmgr_register_thread_init_event(thread_init) ||
        !drmgr_register_thread_exit_event(thread_exit) ||
        !drmgr_register_exit_event(process_exit) ||
        !drmgr_register_bb_instrumentation_event(analyze_block, instrument_block, NULL))
        fail("could not register DynamoRIO callbacks");
}
