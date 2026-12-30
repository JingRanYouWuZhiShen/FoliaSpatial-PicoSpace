package com.cybermusic.foliaspatial.server

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.util.Log

/**
 * Launches Folia Spatial's local Secure Context URL (`http://localhost:15173/...`)
 * inside PICO OS 6's native Spatial Browser (`com.picoxr.browser` / `com.picoxr.browser.ttp`),
 * unlocking OpenXR `navigator.xr.requestSession("immersive-vr")` 360° Full-Space rendering
 * and WebSpatial standalone container mode completely offline on the headset.
 */
object PicoXrLauncher {
    private const val TAG = "PicoXrLauncher"

    private val PICO_BROWSER_PACKAGES = listOf(
        "com.picoxr.browser",
        "com.picoxr.browser.ttp",
    )

    private const val PICO_INTENT_DISPATCHER = "com.google.android.apps.chrome.IntentDispatcher"
    private const val PICO_BROWSER_ACTIVITY = "com.picoxr.browser.platform.BrowserActivity"

    fun resolveInstalledPicoBrowserPackage(context: Context): String? {
        val pm = context.packageManager
        for (pkg in PICO_BROWSER_PACKAGES) {
            try {
                pm.getPackageInfo(pkg, 0)
                return pkg
            } catch (_: PackageManager.NameNotFoundException) {
                // Try next candidate
            }
        }
        return null
    }

    fun openInPicoXrBrowser(
        context: Context,
        url: String,
    ): Boolean {
        val uri = Uri.parse(url)
        val picoPkg = resolveInstalledPicoBrowserPackage(context)

        if (picoPkg != null) {
            // 1. Preferred: PICO Browser's exported IntentDispatcher alias for http/https VIEW intents
            val dispatcherIntent = Intent(Intent.ACTION_VIEW, uri).apply {
                addCategory(Intent.CATEGORY_BROWSABLE)
                setClassName(picoPkg, PICO_INTENT_DISPATCHER)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            if (tryStartActivity(context, dispatcherIntent)) {
                return true
            }

            // 2. Fallback: package-scoped VIEW intent
            val pkgIntent = Intent(Intent.ACTION_VIEW, uri).apply {
                addCategory(Intent.CATEGORY_BROWSABLE)
                setPackage(picoPkg)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            if (tryStartActivity(context, pkgIntent)) {
                return true
            }

            // 3. Fallback: BrowserActivity directly
            val browserActivityIntent = Intent(Intent.ACTION_VIEW, uri).apply {
                setClassName(picoPkg, PICO_BROWSER_ACTIVITY)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            if (tryStartActivity(context, browserActivityIntent)) {
                return true
            }
        }

        // 4. Generic system browser fallback (for standard Android XR / non-PICO devices)
        val genericIntent = Intent(Intent.ACTION_VIEW, uri).apply {
            addCategory(Intent.CATEGORY_BROWSABLE)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return tryStartActivity(context, genericIntent)
    }

    private fun tryStartActivity(context: Context, intent: Intent): Boolean {
        return try {
            context.startActivity(intent)
            true
        } catch (e: Exception) {
            Log.w(TAG, "Activity launch candidate failed: ${intent.component ?: intent.`package`}", e)
            false
        }
    }
}
