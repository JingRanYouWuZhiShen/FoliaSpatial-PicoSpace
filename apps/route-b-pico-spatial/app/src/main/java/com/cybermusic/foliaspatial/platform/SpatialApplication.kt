package com.cybermusic.foliaspatial.platform

import android.app.Application
import com.cybermusic.foliaspatial.server.FoliaServerService

class SpatialApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        // Pre-warm the embedded Node.js PWA + NetEase server as soon as the process starts
        FoliaServerService.startForegroundEngine(this, openBrowserWhenReady = false)
    }
}
