#include <jni.h>
#include <android/log.h>
#include <pthread.h>
#include <unistd.h>
#include <cstdlib>
#include <cstring>
#include <cstdio>
#include "node.h"

namespace {

constexpr const char* LOG_TAG = "FoliaNodeJS";
int pipe_stdout[2] = {-1, -1};
int pipe_stderr[2] = {-1, -1};
pthread_t thread_stdout;
pthread_t thread_stderr;
bool stdio_redirected = false;

void* stdout_thread_fn(void*) {
    ssize_t n = 0;
    char buf[2048];
    while ((n = read(pipe_stdout[0], buf, sizeof(buf) - 1)) > 0) {
        if (buf[n - 1] == '\n') {
            --n;
        }
        buf[n] = '\0';
        if (n > 0) {
            __android_log_write(ANDROID_LOG_INFO, LOG_TAG, buf);
        }
    }
    return nullptr;
}

void* stderr_thread_fn(void*) {
    ssize_t n = 0;
    char buf[2048];
    while ((n = read(pipe_stderr[0], buf, sizeof(buf) - 1)) > 0) {
        if (buf[n - 1] == '\n') {
            --n;
        }
        buf[n] = '\0';
        if (n > 0) {
            __android_log_write(ANDROID_LOG_ERROR, LOG_TAG, buf);
        }
    }
    return nullptr;
}

void ensure_stdio_redirected() {
    if (stdio_redirected) {
        return;
    }
    stdio_redirected = true;

    setvbuf(stdout, nullptr, _IONBF, 0);
    if (pipe(pipe_stdout) == 0) {
        dup2(pipe_stdout[1], STDOUT_FILENO);
        if (pthread_create(&thread_stdout, nullptr, stdout_thread_fn, nullptr) == 0) {
            pthread_detach(thread_stdout);
        }
    }

    setvbuf(stderr, nullptr, _IONBF, 0);
    if (pipe(pipe_stderr) == 0) {
        dup2(pipe_stderr[1], STDERR_FILENO);
        if (pthread_create(&thread_stderr, nullptr, stderr_thread_fn, nullptr) == 0) {
            pthread_detach(thread_stderr);
        }
    }
}

void set_env_from_jstring(JNIEnv* env, const char* key, jstring jval) {
    if (jval == nullptr) {
        return;
    }
    const char* cval = env->GetStringUTFChars(jval, nullptr);
    if (cval != nullptr) {
        setenv(key, cval, 1);
        env->ReleaseStringUTFChars(jval, cval);
    }
}

} // namespace

extern "C"
JNIEXPORT jint JNICALL
Java_com_cybermusic_foliaspatial_node_FoliaNodeRuntime_nativeStartNode(
    JNIEnv* env,
    jobject /* thiz */,
    jobjectArray arguments,
    jstring jDataDir,
    jstring jTmpDir
) {
    ensure_stdio_redirected();

    set_env_from_jstring(env, "HOME", jDataDir);
    set_env_from_jstring(env, "FOLIA_DATA_DIR", jDataDir);
    set_env_from_jstring(env, "TMPDIR", jTmpDir);
    set_env_from_jstring(env, "TMP", jTmpDir);
    set_env_from_jstring(env, "TEMP", jTmpDir);
    setenv("NODE_ENV", "production", 1);

    const jsize argument_count = env->GetArrayLength(arguments);
    int c_arguments_size = 0;

    for (jsize i = 0; i < argument_count; ++i) {
        auto jarg = static_cast<jstring>(env->GetObjectArrayElement(arguments, i));
        const char* carg = env->GetStringUTFChars(jarg, nullptr);
        c_arguments_size += static_cast<int>(strlen(carg)) + 1;
        env->ReleaseStringUTFChars(jarg, carg);
        env->DeleteLocalRef(jarg);
    }

    // libuv (`uv_setup_args`) strictly requires contiguous memory for argv strings
    char* args_buffer = static_cast<char*>(calloc(static_cast<size_t>(c_arguments_size), sizeof(char)));
    char** argv = static_cast<char**>(calloc(static_cast<size_t>(argument_count + 1), sizeof(char*)));
    if (args_buffer == nullptr || argv == nullptr) {
        free(args_buffer);
        free(argv);
        return -1;
    }

    char* cursor = args_buffer;
    for (jsize i = 0; i < argument_count; ++i) {
        auto jarg = static_cast<jstring>(env->GetObjectArrayElement(arguments, i));
        const char* carg = env->GetStringUTFChars(jarg, nullptr);
        const size_t len = strlen(carg);
        memcpy(cursor, carg, len);
        cursor[len] = '\0';
        argv[i] = cursor;
        cursor += len + 1;
        env->ReleaseStringUTFChars(jarg, carg);
        env->DeleteLocalRef(jarg);
    }
    argv[argument_count] = nullptr;

    __android_log_print(ANDROID_LOG_INFO, LOG_TAG, "Starting embedded Node.js runtime (argc=%d)", static_cast<int>(argument_count));
    const int exit_code = node::Start(static_cast<int>(argument_count), argv);
    __android_log_print(ANDROID_LOG_WARN, LOG_TAG, "Embedded Node.js runtime exited with code=%d", exit_code);

    free(argv);
    free(args_buffer);
    return static_cast<jint>(exit_code);
}
