cmake_minimum_required(VERSION 3.22.1)

project("folianode")

add_library(
    libnode
    SHARED
    IMPORTED
)

set_target_properties(
    libnode
    PROPERTIES
    IMPORTED_LOCATION
    ${CMAKE_SOURCE_DIR}/../../../libnode/bin/${ANDROID_ABI}/libnode.so
)

add_library(
    folianode
    SHARED
    folia-node-jni.cpp
)

target_include_directories(
    folianode
    PRIVATE
    ${CMAKE_SOURCE_DIR}/../../../libnode/include/node
)

target_link_options(
    folianode
    PRIVATE
    "-Wl,-z,max-page-size=16384"
)

find_library(
    log-lib
    log
)

target_link_libraries(
    folianode
    libnode
    ${log-lib}
)
