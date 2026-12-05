package com.pumplivetracker.android.data.network

import com.pumplivetracker.android.BuildConfig
import com.pumplivetracker.android.data.model.DayModeOption
import com.pumplivetracker.android.data.model.StrategyOption
import com.pumplivetracker.android.data.model.WidgetSummary
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit

sealed class ApiFetchResult {
    data class Success(val summary: WidgetSummary, val rawJson: String, val etag: String?) : ApiFetchResult()
    data object NotModified : ApiFetchResult()
    data class RateLimited(val retryAfterSec: Int?) : ApiFetchResult()
    data class Offline(val reason: String) : ApiFetchResult()
}

class PumpLiveApiClient {
    private val client = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(12, TimeUnit.SECONDS)
        .build()

    private val json = Json {
        ignoreUnknownKeys = true
        coerceInputValues = true
    }

    fun decodeSummary(rawJson: String): WidgetSummary = json.decodeFromString(WidgetSummary.serializer(), rawJson)

    suspend fun fetchWidgetSummary(
        tz: String,
        dayMode: DayModeOption,
        strategy: StrategyOption,
        etag: String?
    ): ApiFetchResult = withContext(Dispatchers.IO) {
        val baseUrl = BuildConfig.DEFAULT_SERVER_URL.trimEnd('/')
        val url = "$baseUrl/api/v1/widget-summary".toHttpUrlOrNull()
            ?.newBuilder()
            ?.addQueryParameter("tz", tz)
            ?.addQueryParameter("dayMode", dayMode.raw)
            ?.addQueryParameter("strategy", strategy.raw)
            ?.build()
            ?: return@withContext ApiFetchResult.Offline("Invalid server URL")

        val reqBuilder = Request.Builder()
            .url(url)
            .header("Accept", "application/json")
            .header("Accept-Encoding", "gzip")

        val apiKey = BuildConfig.WIDGET_API_KEY.trim()
        if (apiKey.isNotEmpty()) {
            reqBuilder.header("X-Widget-Key", apiKey)
        }
        if (!etag.isNullOrBlank()) {
            reqBuilder.header("If-None-Match", etag)
        }

        try {
            client.newCall(reqBuilder.build()).execute().use { resp ->
                when (resp.code) {
                    200 -> {
                        val body = resp.body?.string() ?: return@withContext ApiFetchResult.Offline("Empty body")
                        val decoded = decodeSummary(body)
                        val newEtag = resp.header("ETag")
                        ApiFetchResult.Success(decoded, body, newEtag)
                    }
                    304 -> ApiFetchResult.NotModified
                    429 -> ApiFetchResult.RateLimited(resp.header("Retry-After")?.toIntOrNull())
                    else -> ApiFetchResult.Offline("HTTP ${resp.code}")
                }
            }
        } catch (e: Exception) {
            ApiFetchResult.Offline(e.message ?: "Network error")
        }
    }
}
