package com.pumplivetracker.android

import android.app.Application
import com.pumplivetracker.android.worker.WidgetSyncWorker

class PumpLiveApp : Application() {
    override fun onCreate() {
        super.onCreate()
        WidgetSyncWorker.schedule(this, intervalMinutes = 15)
    }
}
