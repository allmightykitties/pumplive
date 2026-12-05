package com.pumplivetracker.android.widget

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context

object WidgetPinHelper {
    fun requestPin(context: Context, receiverClass: Class<*>): Boolean {
        val manager = AppWidgetManager.getInstance(context)
        if (!manager.isRequestPinAppWidgetSupported) return false
        val provider = ComponentName(context, receiverClass)
        return manager.requestPinAppWidget(provider, null, null)
    }
}
