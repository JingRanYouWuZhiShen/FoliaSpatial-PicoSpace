package com.cybermusic.foliaspatial.server

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * Automatically boots the embedded Node.js PWA + NetEase server in the background when PICO Space
 * starts up or when the APK is updated, so an installed PICO Browser PWA shortcut (`http://localhost:15173`)
 * works immediately anytime without even needing to tap the launcher icon first.
 */
class BootCompletedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action == Intent.ACTION_BOOT_COMPLETED || action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            Log.i("BootCompletedReceiver", "Starting Folia embedded Node.js WebApp service on $action")
            FoliaServerService.startForegroundEngine(context, openBrowserWhenReady = false)
        }
    }
}
