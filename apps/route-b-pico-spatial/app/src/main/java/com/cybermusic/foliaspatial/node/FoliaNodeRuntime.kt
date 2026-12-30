package com.cybermusic.foliaspatial.node

import android.content.Context
import android.os.Environment
import android.util.Log
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.ZipInputStream

/**
 * Manages the on-device embedded Node.js 18 LTS (`libnode.so`) server hosting:
 * - Unmodified Folia NetEase Node.js API backend (`@neteasecloudmusicapienhanced/api`)
 * - Full Folia Spatial WebXR PWA Web Application (`http://localhost:15173`)
 * - Lyric & cover proxy (`/api/lyric-proxy`) and headset `/sdcard/Music` library sync (`/api/pico-apk/...`)
 */
object FoliaNodeRuntime {
    private const val TAG = "FoliaNodeRuntime"
    const val DEFAULT_PORT = 15173

    private const val NODE_ZIP_ASSET = "nodejs-project.zip"
    private const val NODE_SHA_ASSET = "nodejs-project.sha256"
    private const val WEB_ZIP_ASSET = "web-dist.zip"
    private const val WEB_SHA_ASSET = "web-dist.sha256"
    private const val SHA_MARKER_FILE = ".extracted_sha256"

    private val nativeLoaded = AtomicBoolean(false)
    private val nodeThreadStarted = AtomicBoolean(false)

    @Volatile
    var activePort: Int = DEFAULT_PORT
        private set

    @Volatile
    var isReady: Boolean = false
        private set

    @Volatile
    var lastError: String? = null
        private set

    val baseUrl: String
        get() = "http://localhost:$activePort"

    @JvmStatic
    private external fun nativeStartNode(
        arguments: Array<String>,
        dataDir: String,
        tmpDir: String,
    ): Int

    @Synchronized
    private fun ensureNativeLibrariesLoaded() {
        if (nativeLoaded.get()) return
        System.loadLibrary("c++_shared")
        System.loadLibrary("node")
        System.loadLibrary("folianode")
        nativeLoaded.set(true)
    }

    /**
     * Ensures runtime assets are extracted (cached by SHA-256 fingerprint), starts the embedded
     * Node.js runtime thread if not already running, and waits until `http://127.0.0.1:<port>/api/pico-apk/health`
     * answers HTTP 200.
     */
    fun ensureStartedAndAwaitReady(
        context: Context,
        timeoutMs: Long = 30_000L,
        onStageUpdate: ((String) -> Unit)? = null,
    ): Result<Int> {
        val appCtx = context.applicationContext
        if (isReady && probeLocalHealth(activePort)) {
            return Result.success(activePort)
        }

        return try {
            val filesDir = appCtx.filesDir
            val nodeDir = File(filesDir, "nodejs-project")
            val webDir = File(filesDir, "web-dist")
            val dataDir = File(filesDir, "folia_data").apply { mkdirs() }
            val tmpDir = File(dataDir, "tmp").apply { mkdirs() }
            val readyJsonFile = File(dataDir, "server_ready.json")

            synchronized(this) {
                if (isReady && probeLocalHealth(activePort)) {
                    return Result.success(activePort)
                }

                ensureAssetArchiveExtracted(
                    context = appCtx,
                    zipAssetName = NODE_ZIP_ASSET,
                    shaAssetName = NODE_SHA_ASSET,
                    targetDir = nodeDir,
                    stageLabel = "正在初始化本机 Node.js 网易云后端...",
                    onStageUpdate = onStageUpdate,
                )

                ensureAssetArchiveExtracted(
                    context = appCtx,
                    zipAssetName = WEB_ZIP_ASSET,
                    shaAssetName = WEB_SHA_ASSET,
                    targetDir = webDir,
                    stageLabel = "正在准备 Folia Spatial 网页资源...",
                    onStageUpdate = onStageUpdate,
                )

                ensureNativeLibrariesLoaded()

                if (nodeThreadStarted.compareAndSet(false, true)) {
                    runCatching { if (readyJsonFile.exists()) readyJsonFile.delete() }
                    val sdcardMusic = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC)
                    val entryScript = File(nodeDir, "folia-pico-node-server.cjs")
                    if (!entryScript.exists()) {
                        throw IOException("Missing extracted Node entry script: ${entryScript.absolutePath}")
                    }

                    val args = arrayOf(
                        "node",
                        entryScript.absolutePath,
                        "--port=$DEFAULT_PORT",
                        "--host=127.0.0.1",
                        "--web-dir=${webDir.absolutePath}",
                        "--data-dir=${dataDir.absolutePath}",
                        "--sdcard-music-dir=${sdcardMusic.absolutePath}",
                    )

                    Thread({
                        try {
                            Log.i(TAG, "Launching embedded Node.js 18 server on 127.0.0.1:$DEFAULT_PORT")
                            val code = nativeStartNode(args, dataDir.absolutePath, tmpDir.absolutePath)
                            Log.w(TAG, "Embedded Node.js thread exited with code=$code")
                            isReady = false
                            if (code != 0) {
                                lastError = "Node.js exited ($code)"
                            }
                        } catch (t: Throwable) {
                            Log.e(TAG, "Embedded Node.js runtime crashed", t)
                            isReady = false
                            lastError = t.message ?: t.javaClass.simpleName
                        }
                    }, "folia-nodejs-main").apply {
                        isDaemon = true
                        start()
                    }
                }
            }

            onStageUpdate?.invoke("正在启动本机 Node.js 网页引擎...")
            val deadline = System.currentTimeMillis() + timeoutMs
            while (System.currentTimeMillis() < deadline) {
                val candidatePort = readReadyPort(readyJsonFile) ?: activePort
                if (probeLocalHealth(candidatePort)) {
                    activePort = candidatePort
                    isReady = true
                    lastError = null
                    return Result.success(candidatePort)
                }
                Thread.sleep(90L)
            }

            val timeoutErr = IOException(lastError ?: "等待本机 Node.js 服务响应超时 (${timeoutMs / 1000}s)")
            lastError = timeoutErr.message
            Result.failure(timeoutErr)
        } catch (e: Throwable) {
            Log.e(TAG, "Failed to initialize FoliaNodeRuntime", e)
            lastError = e.message ?: e.javaClass.simpleName
            Result.failure(e)
        }
    }

    private fun ensureAssetArchiveExtracted(
        context: Context,
        zipAssetName: String,
        shaAssetName: String,
        targetDir: File,
        stageLabel: String,
        onStageUpdate: ((String) -> Unit)?,
    ) {
        val expectedSha = context.assets.open(shaAssetName).use { input ->
            String(input.readBytes(), StandardCharsets.UTF_8).trim()
        }
        val markerFile = File(targetDir, SHA_MARKER_FILE)
        val currentSha = if (markerFile.exists()) {
            runCatching { markerFile.readText(StandardCharsets.UTF_8).trim() }.getOrDefault("")
        } else {
            ""
        }

        if (expectedSha.isNotEmpty() && currentSha == expectedSha && targetDir.isDirectory) {
            return
        }

        onStageUpdate?.invoke(stageLabel)
        Log.i(TAG, "Extracting $zipAssetName (sha=$expectedSha) -> ${targetDir.absolutePath}")

        if (targetDir.exists()) {
            targetDir.deleteRecursively()
        }
        targetDir.mkdirs()

        context.assets.open(zipAssetName).use { rawIn ->
            extractZipStreamSafely(rawIn, targetDir)
        }

        markerFile.writeText(expectedSha, StandardCharsets.UTF_8)
    }

    internal fun extractZipStreamSafely(rawInput: java.io.InputStream, targetDir: File) {
        val canonicalRoot = targetDir.canonicalPath + File.separator
        val buffer = ByteArray(64 * 1024)
        ZipInputStream(BufferedInputStream(rawInput, 64 * 1024)).use { zis ->
            while (true) {
                val entry = zis.nextEntry ?: break
                val outFile = File(targetDir, entry.name)
                val canonicalDest = outFile.canonicalPath
                if (!canonicalDest.startsWith(canonicalRoot)) {
                    throw SecurityException("Blocked zip-slip entry: ${entry.name}")
                }
                if (entry.isDirectory) {
                    outFile.mkdirs()
                } else {
                    outFile.parentFile?.mkdirs()
                    BufferedOutputStream(FileOutputStream(outFile), 64 * 1024).use { bos ->
                        while (true) {
                            val read = zis.read(buffer)
                            if (read <= 0) break
                            bos.write(buffer, 0, read)
                        }
                    }
                }
                zis.closeEntry()
            }
        }
    }

    private fun readReadyPort(readyJsonFile: File): Int? {
        if (!readyJsonFile.exists()) return null
        return try {
            val obj = JSONObject(readyJsonFile.readText(StandardCharsets.UTF_8))
            val port = obj.optInt("port", 0)
            if (port in 1024..65535) port else null
        } catch (_: Exception) {
            null
        }
    }

    fun probeLocalHealth(port: Int): Boolean {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL("http://127.0.0.1:$port/api/pico-apk/health").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 800
                readTimeout = 1200
                useCaches = false
            }
            conn.responseCode == 200
        } catch (_: Exception) {
            false
        } finally {
            conn?.disconnect()
        }
    }
}
