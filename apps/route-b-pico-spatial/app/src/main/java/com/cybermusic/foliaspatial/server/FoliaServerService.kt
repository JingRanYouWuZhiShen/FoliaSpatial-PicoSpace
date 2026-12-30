package com.cybermusic.foliaspatial.server

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import com.cybermusic.foliaspatial.R
import com.cybermusic.foliaspatial.node.FoliaNodeRuntime
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Foreground `mediaPlayback` service keeping the embedded Node.js 18 runtime +
 * `@neteasecloudmusicapienhanced/api` + Folia Spatial PWA server (`http://localhost:15173`)
 * resident on PICO Space without needing any PC, NAS, or cloud server.
 */
class FoliaServerService : Service() {
    companion object {
        private const val TAG = "FoliaServerService"
        private const val CHANNEL_ID = "folia_spatial_node_engine"
        private const val NOTIFICATION_ID = 15173

        const val ACTION_ENSURE_RUNNING = "com.cybermusic.foliaspatial.action.ENSURE_RUNNING"
        const val ACTION_OPEN_PICO_XR = "com.cybermusic.foliaspatial.action.OPEN_PICO_XR"
        const val ACTION_STOP_SERVER = "com.cybermusic.foliaspatial.action.STOP_SERVER"

        data class ServerStatus(
            val ready: Boolean = false,
            val port: Int = FoliaNodeRuntime.DEFAULT_PORT,
            val baseUrl: String = "http://localhost:${FoliaNodeRuntime.DEFAULT_PORT}",
            val stage: String = "正在启动本机 Node.js 网页引擎...",
            val error: String? = null,
        )

        @Volatile
        var currentStatus: ServerStatus = ServerStatus()
            private set

        private val bootInProgress = AtomicBoolean(false)

        fun ensureNodeEngineAsync(context: Context, openBrowserWhenReady: Boolean = false) {
            val appCtx = context.applicationContext
            if (FoliaNodeRuntime.isReady && FoliaNodeRuntime.probeLocalHealth(FoliaNodeRuntime.activePort)) {
                val ready = ServerStatus(
                    ready = true,
                    port = FoliaNodeRuntime.activePort,
                    baseUrl = FoliaNodeRuntime.baseUrl,
                    stage = "本机 Node.js 网页服务运行中",
                )
                currentStatus = ready
                if (openBrowserWhenReady) {
                    PicoXrLauncher.openInPicoXrBrowser(appCtx, ready.baseUrl)
                }
                return
            }

            if (!bootInProgress.compareAndSet(false, true)) {
                return
            }

            Thread({
                try {
                    val result = FoliaNodeRuntime.ensureStartedAndAwaitReady(
                        context = appCtx,
                        onStageUpdate = { msg ->
                            currentStatus = currentStatus.copy(
                                ready = false,
                                stage = msg,
                                error = null,
                            )
                        },
                    )
                    result.onSuccess { port ->
                        val readyStatus = ServerStatus(
                            ready = true,
                            port = port,
                            baseUrl = "http://localhost:$port",
                            stage = "本机 Node.js 网页服务运行中",
                            error = null,
                        )
                        currentStatus = readyStatus
                        if (openBrowserWhenReady) {
                            PicoXrLauncher.openInPicoXrBrowser(appCtx, readyStatus.baseUrl)
                        }
                    }.onFailure { err ->
                        currentStatus = ServerStatus(
                            ready = false,
                            error = err.message ?: err.javaClass.simpleName,
                            stage = "启动失败",
                        )
                    }
                } finally {
                    bootInProgress.set(false)
                }
            }, "folia-node-boot").apply {
                isDaemon = true
                start()
            }
        }

        fun startForegroundEngine(context: Context, openBrowserWhenReady: Boolean = false) {
            val appCtx = context.applicationContext
            ensureNodeEngineAsync(appCtx, openBrowserWhenReady = openBrowserWhenReady)

            val intent = Intent(appCtx, FoliaServerService::class.java).apply {
                action = ACTION_ENSURE_RUNNING
            }
            try {
                appCtx.startForegroundService(intent)
            } catch (e: Exception) {
                Log.w(TAG, "startForegroundService fallback to in-process Node runtime", e)
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        ensureNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP_SERVER -> {
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_OPEN_PICO_XR -> {
                promoteToForeground(currentStatus)
                ensureNodeEngineAsync(this, openBrowserWhenReady = true)
                return START_STICKY
            }
            else -> {
                promoteToForeground(currentStatus)
                ensureNodeEngineAsync(this, openBrowserWhenReady = false)
                return START_STICKY
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun promoteToForeground(status: ServerStatus) {
        val notification = buildNotification(status)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK,
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Unable to promote service to foreground", e)
        }
    }

    private fun ensureNotificationChannel() {
        val nm = getSystemService(NotificationManager::class.java) ?: return
        if (nm.getNotificationChannel(CHANNEL_ID) == null) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Folia Spatial 本机 Node.js 网页服务",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "在 PICO 头显本机常驻运行 Folia PWA 网页与完整版 Node.js 网易云后端"
                setShowBadge(false)
            }
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(status: ServerStatus): Notification {
        val openWebIntent = Intent(this, FoliaServerService::class.java).apply {
            action = ACTION_OPEN_PICO_XR
        }
        val openPending = PendingIntent.getService(
            this,
            1,
            openWebIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val subtitle = if (status.ready) {
            "本机 Node.js 网页应用已就绪 (${status.baseUrl}) · 点击在 PICO 浏览器打开"
        } else {
            status.error?.let { "引擎异常: $it" } ?: status.stage
        }

        return Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_spatial_launcher)
            .setContentTitle("Folia Spatial · 本机网页服务")
            .setContentText(subtitle)
            .setContentIntent(openPending)
            .setOngoing(true)
            .build()
    }
}
