package com.zidhuxd.medialicker

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** Compares what is installed with the newest releases on GitHub. */
object Updates {
    private const val APP_RELEASES = "https://api.github.com/repos/zidhuxdev/Media-Licker/releases?per_page=20"
    private const val YTDLP_RELEASE = "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest"
    private const val TAG = "android-v"

    fun appVersion(context: Context): String =
        context.packageManager.getPackageInfo(context.packageName, 0).versionName.orEmpty()

    fun check(context: Context): JSONObject {
        val current = appVersion(context)
        val releases = JSONArray(get(APP_RELEASES))
        val release = (0 until releases.length()).map { releases.getJSONObject(it) }.firstOrNull {
            it.getString("tag_name").startsWith(TAG) && !it.optBoolean("draft") && !it.optBoolean("prerelease")
        }
        val latest = release?.getString("tag_name")?.removePrefix(TAG) ?: current
        val assets = release?.optJSONArray("assets") ?: JSONArray()
        val apk = (0 until assets.length()).map { assets.getJSONObject(it) }
            .firstOrNull { it.getString("name").endsWith(".apk") }?.getString("browser_download_url")
        val ytdlp = JSONObject(get(YTDLP_RELEASE)).getString("tag_name")
        return JSONObject()
            .put("app", JSONObject().put("latest", latest).put("newer", newer(latest, current))
                .put("url", apk ?: release?.optString("html_url").orEmpty()))
            .put("ytdlp", JSONObject().put("latest", ytdlp).put("newer", newer(ytdlp, Engine.ytdlpVersion())))
    }

    /** Numeric, dot-separated comparison: 1.10.0 is newer than 1.9.2. */
    private fun newer(latest: String, current: String): Boolean {
        val a = latest.split('.').map { it.toIntOrNull() ?: 0 }
        val b = current.split('.').map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(a.size, b.size)) {
            val diff = a.getOrElse(i) { 0 } - b.getOrElse(i) { 0 }
            if (diff != 0) return diff > 0
        }
        return false
    }

    private fun get(url: String): String {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.connectTimeout = 10_000
        conn.readTimeout = 10_000
        conn.setRequestProperty("User-Agent", "MediaLicker-Android")
        conn.setRequestProperty("Accept", "application/vnd.github+json")
        try {
            if (conn.responseCode != 200) throw IOException("GitHub did not answer. Try again in a while.")
            return conn.inputStream.use { it.readBytes().decodeToString() }
        } catch (e: java.net.UnknownHostException) {
            throw IOException("No internet connection.")
        } finally {
            conn.disconnect()
        }
    }
}
