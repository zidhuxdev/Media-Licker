package com.zidhuxd.medialicker

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * Title and thumbnail within a moment of pasting a link, while yt-dlp is still working.
 * Uses the site's oEmbed endpoint when it has one, otherwise the page's Open Graph tags.
 */
object Preview {
    private val OEMBED = listOf(
        listOf("youtube.com", "youtu.be") to "https://www.youtube.com/oembed?format=json&url=",
        listOf("vimeo.com") to "https://vimeo.com/api/oembed.json?url=",
        listOf("tiktok.com") to "https://www.tiktok.com/oembed?url=",
        listOf("soundcloud.com") to "https://soundcloud.com/oembed?format=json&url=",
        listOf("dailymotion.com", "dai.ly") to "https://www.dailymotion.com/services/oembed?url=",
    )

    fun of(url: String): JSONObject {
        val host = URL(url).host.lowercase()
        val oembed = OEMBED.firstOrNull { (hosts, _) -> hosts.any { host == it || host.endsWith(".$it") } }
        return if (oembed != null) {
            val data = JSONObject(fetch(oembed.second + URLEncoder.encode(url, "UTF-8")))
            preview(data.optString("title"), data.optString("thumbnail_url"))
        } else {
            val page = fetch(url)
            preview(meta(page, "og:title"), meta(page, "og:image"))
        }
    }

    private fun preview(title: String, thumbnail: String) = JSONObject()
        .put("title", title.take(200))
        .put("thumbnail", thumbnail.takeIf { it.startsWith("https://") }.orEmpty())

    private fun meta(page: String, name: String): String {
        val tag = Regex("<meta[^>]+(?:property|name)=[\"']$name[\"'][^>]*>", RegexOption.IGNORE_CASE)
            .find(page)?.value ?: return ""
        val value = Regex("content=([\"'])(.*?)\\1", RegexOption.IGNORE_CASE).find(tag)?.groupValues?.get(2).orEmpty()
        return value.replace("&amp;", "&").replace("&quot;", "\"").replace("&#39;", "'").replace("&#x27;", "'")
    }

    /** The first part of a text page; the tags wanted are in its head. */
    private fun fetch(url: String): String {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.connectTimeout = 4_000
        conn.readTimeout = 4_000
        conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android) MediaLicker link preview")
        try {
            if (conn.responseCode != 200) return "{}"
            val type = conn.contentType.orEmpty()
            if (!type.contains("html") && !type.contains("json")) return "{}"
            val out = java.io.ByteArrayOutputStream()
            conn.inputStream.use { input ->
                val buf = ByteArray(16 * 1024)
                while (out.size() < 768 * 1024) {
                    val n = input.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                }
            }
            return out.toString("UTF-8")
        } finally {
            conn.disconnect()
        }
    }
}
