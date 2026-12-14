cmake_minimum_required(VERSION 3.16)
project(seabed_inscount LANGUAGES C)

set(CMAKE_DISABLE_FIND_PACKAGE_DrMemoryFramework ON)
find_package(DynamoRIO 11.92.20791 EXACT REQUIRED)
set(DynamoRIO_RPATH OFF)
add_library(seabed_inscount SHARED inscount.c)
configure_DynamoRIO_client(seabed_inscount)
use_DynamoRIO_extension(seabed_inscount drmgr_static)
use_DynamoRIO_extension(seabed_inscount drreg_static)
# DynamoRIO's loader doesn't provide __stack_chk_fail to clients.
target_compile_options(seabed_inscount PRIVATE -fno-stack-protector)
