package com.cybermusic.foliaspatial.platform

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import com.cybermusic.foliaspatial.server.FoliaServerService
import com.cybermusic.foliaspatial.server.PicoXrLauncher

/**
 * Lightweight Web-App Trampoline Launcher for PICO Space (PICO OS 6):
 * Ensures the on-device embedded Node.js 18 server (`http://localhost:15173`) is ready,
 * immediately opens Folia Spatial as a native WebXR PWA Web Application inside PICO Spatial Browser
 * (`com.picoxr.browser`), and closes itself so no wrapper window remains.
 */
class LaunchActivity : Activity() {
    companion object {
        private const val PREFS_NAME = "folia_pico_launcher_prefs"
        private const val KEY_ASKED_AUDIO_PERM = "asked_audio_perm_v1"
        private const val REQ_AUDIO_PERMISSION = 1517
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var statusLabel: TextView? = null
    private var launchedBrowser = false
    private var waitingForPermission = false

    private val pollRunnable = object : Runnable {
        override fun run() {
            if (isFinishing || isDestroyed || launchedBrowser) return
            val status = FoliaServerService.currentStatus
            if (status.ready && !waitingForPermission) {
                launchedBrowser = true
                PicoXrLauncher.openInPicoXrBrowser(this@LaunchActivity, status.baseUrl)
                finishQuietly()
                return
            }

            if (status.error != null) {
                statusLabel?.text = "本机 Node.js 服务启动失败：${status.error}\n请重新点击图标重试"
                return
            }

            statusLabel?.text = status.stage
            mainHandler.postDelayed(this, 80L)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        FoliaServerService.startForegroundEngine(this, openBrowserWhenReady = false)

        val currentStatus = FoliaServerService.currentStatus
        val needsFirstTimeAudioPerm = shouldAskAudioPermissionOnce()

        // Fast path: server is already hot and permission already handled -> 0ms direct jump to PICO Browser!
        if (currentStatus.ready && !needsFirstTimeAudioPerm) {
            launchedBrowser = true
            PicoXrLauncher.openInPicoXrBrowser(this, currentStatus.baseUrl)
            finishQuietly()
            return
        }

        // Cold-boot path (~1s on first install): show minimal dark status pill until localhost:15173 is listening
        setContentView(buildMinimalBootOverlay(currentStatus.stage))

        if (needsFirstTimeAudioPerm) {
            waitingForPermission = true
            getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_ASKED_AUDIO_PERM, true)
                .apply()
            requestPermissions(arrayOf(Manifest.permission.READ_MEDIA_AUDIO), REQ_AUDIO_PERMISSION)
        }

        mainHandler.post(pollRunnable)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_AUDIO_PERMISSION) {
            waitingForPermission = false
            mainHandler.post(pollRunnable)
        }
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    private fun shouldAskAudioPermissionOnce(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return false
        if (checkSelfPermission(Manifest.permission.READ_MEDIA_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            return false
        }
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return !prefs.getBoolean(KEY_ASKED_AUDIO_PERM, false)
    }

    private fun buildMinimalBootOverlay(initialText: String): FrameLayout {
        val density = resources.displayMetrics.density
        fun dp(v: Int): Int = (v * density).toInt()

        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
        }

        val cardBg = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(20).toFloat()
            setColor(Color.parseColor("#EB121215"))
            setStroke(dp(1), Color.parseColor("#33FFFFFF"))
        }

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = cardBg
            setPadding(dp(24), dp(18), dp(28), dp(18))
        }

        val spinner = ProgressBar(this).apply {
            isIndeterminate = true
        }
        val spinnerParams = LinearLayout.LayoutParams(dp(24), dp(24)).apply {
            rightMargin = dp(16)
        }
        card.addView(spinner, spinnerParams)

        val label = TextView(this).apply {
            text = initialText
            setTextColor(Color.parseColor("#F4F4F5"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        }
        statusLabel = label
        card.addView(
            label,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ),
        )

        root.addView(
            card,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER,
            ),
        )
        return root
    }

    private fun finishQuietly() {
        finish()
        @Suppress("DEPRECATION")
        overridePendingTransition(0, 0)
    }
}
