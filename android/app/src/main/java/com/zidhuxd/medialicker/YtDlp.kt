package com.zidhuxd.medialicker

import android.system.Os
import android.system.OsConstants
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** Runs yt-dlp. Format selection mirrors bot/src/dl-formats.js. */
object YtDlp {
    private val QUALITIES = setOf("best", "2160", "1440", "1080", "720", "480", "360")
    private val FORMAT_ID = Regex("^[A-Za-z0-9][A-Za-z0-9_.+-]{0,47}$")

    private fun common(): List<String> = listOf(
        // The release is a "zipapp": its __main__.py sits next to the yt_dlp package.
        Engine.ytdlpEntry,
        "--ignore-config", "--no-playlist", "--no-color", "--newline", "--restrict-filenames",
        "--no-mtime", "--no-part",
        "--cache-dir", Engine.cacheDir,
        "--ffmpeg-location", Engine.ffmpegPath,
        "--js-runtimes", "quickjs:${Engine.qjsPath}",
        "--concurrent-fragments", "8",
        "--http-chunk-size", "10M",
        "--socket-timeout", "20",
        "--retries", "8",
        "--fragment-retries", "12",
        "--retry-sleep", "linear=1::2",
        "--abort-on-unavailable-fragment",
    )

    class Run(val process: Process, private val pidFile: File) {
        /** Stops Python and anything it started (ffmpeg, qjs). */
        fun kill() {
            runCatching { Os.kill(-pidFile.readText().trim().toInt(), OsConstants.SIGKILL) }
            process.destroyForcibly()
        }
    }

    /** Starts yt-dlp, streaming output lines; returns (exit code, stdout, stderr). */
    fun execute(
        args: List<String>,
        workDir: File,
        timeoutSec: Long,
        onStart: (Run) -> Unit = {},
        onLine: (String) -> Unit = {},
    ): Triple<Int, String, String> {
        workDir.mkdirs()
        val pidFile = File(workDir, ".pid")
        val process = Engine.python(common() + args, pidFile).start()
        val run = Run(process, pidFile)
        onStart(run)
        val out = StringBuilder()
        val err = StringBuilder()
        val errReader = thread {
            runCatching {
                process.errorStream.bufferedReader().forEachLine { err.appendLine(it); onLine(it) }
            }
        }
        val outReader = thread {
            runCatching {
                process.inputStream.bufferedReader().forEachLine {
                    if (it.startsWith("{")) out.appendLine(it)
                    onLine(it)
                }
            }
        }
        if (!process.waitFor(timeoutSec, TimeUnit.SECONDS)) {
            run.kill()
            throw IOException("Download timed out. Try a lower quality or a shorter clip.")
        }
        outReader.join(5_000)
        errReader.join(5_000)
        pidFile.delete()
        return Triple(process.exitValue(), out.toString(), err.toString())
    }

    /** Extra flags to retry with for the failures the web server also works around. */
    private fun fallbackFor(error: String): List<String>? = when {
        Regex("Requested format is not available", RegexOption.IGNORE_CASE).containsMatchIn(error) ->
            listOf("--extractor-args", "youtube:player_client=web_safari,mweb,tv,web")
        Regex("confirm you'?re not a bot|Sign in to confirm", RegexOption.IGNORE_CASE).containsMatchIn(error) ->
            listOf("--extractor-args", "youtube:player_client=mweb,tv,android_vr,web_embedded")
        else -> null
    }

    fun executeWithFallback(
        args: List<String>,
        workDir: File,
        timeoutSec: Long,
        onStart: (Run) -> Unit = {},
        stillWanted: () -> Boolean = { true },
        onLine: (String) -> Unit = {},
    ): String {
        var result = execute(args, workDir, timeoutSec, onStart, onLine)
        if (result.first != 0 && stillWanted()) {
            fallbackFor(result.third)?.let { result = execute(it + args, workDir, timeoutSec, onStart, onLine) }
        }
        if (result.first != 0) throw IOException(cleanError(result.third))
        return result.second
    }

    fun cleanError(raw: String): String {
        val msg = raw.lineSequence().map { it.trim() }
            .filter { it.startsWith("ERROR") }.lastOrNull()
            ?: raw.trim().lineSequence().lastOrNull().orEmpty()
        fun has(p: String) = Regex(p, RegexOption.IGNORE_CASE).containsMatchIn(msg)
        return when {
            has("Unsupported URL|No video formats|No video") ->
                "No downloadable media found at that link, or the site is not supported."
            has("HTTP Error 429|Too Many Requests|rate-?limit") ->
                "This site is limiting requests right now. Wait a minute and try again."
            has("confirm you'?re not a bot|bot detection") ->
                "The site asked for a bot check. Try again on another network, or update yt-dlp."
            has("Private video") -> "This video is private."
            has("Sign in|log ?in|authentication") -> "This media needs an account, so it cannot be saved."
            has("getaddrinfo|No address associated|Network is unreachable|timed out") ->
                "Could not reach the site. Check your internet connection."
            has("No space left") -> "Your phone is out of storage space."
            msg.isEmpty() -> "Something went wrong. Try updating yt-dlp in About."
            else -> msg.removePrefix("ERROR:").trim().take(300)
        }
    }

    /** `yt-dlp -J`, trimmed to the fields the quality list needs. */
    fun probe(url: String, workDir: File): JSONObject {
        val out = executeWithFallback(listOf("--dump-single-json", "--skip-download", "--", url), workDir, 90)
        val info = JSONObject(out.trim().lineSequence().last())
        if (info.optBoolean("is_live")) throw IOException("Live streams are not supported.")

        val formats = JSONArray()
        val source = info.optJSONArray("formats") ?: JSONArray()
        val keys = listOf("format_id", "ext", "vcodec", "acodec", "width", "height", "fps", "tbr", "vbr",
            "abr", "filesize", "filesize_approx", "protocol")
        for (i in 0 until source.length()) {
            val f = source.getJSONObject(i)
            formats.put(JSONObject().apply { keys.forEach { k -> if (!f.isNull(k)) put(k, f.get(k)) } })
        }
        return JSONObject().apply {
            listOf("title", "uploader", "duration", "thumbnail", "extractor_key", "width", "height",
                "filesize", "filesize_approx").forEach { k -> if (!info.isNull(k)) put(k, info.get(k)) }
            put("formats", formats)
        }
    }

    fun downloadArgs(
        url: String,
        type: String,
        format: String,
        quality: String,
        formatId: String?,
        outputTemplate: String,
    ): List<String> {
        require(quality in QUALITIES) { "Unknown quality." }
        val progress = listOf(
            "--progress", "--progress-template",
            "download:ML_PROG|%(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|" +
                "%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s",
        )
        val tail = listOf("-o", outputTemplate, "--", url)
        return progress + when (type) {
            "thumbnail" -> listOf("--skip-download", "--write-thumbnail", "--convert-thumbnails", "jpg") + tail
            "audio" -> listOf("-f", "bestaudio/best", "-x", "--audio-format", "mp3", "--audio-quality", "0",
                "--add-metadata", "--embed-thumbnail", "--convert-thumbnails", "jpg") + tail
            else -> videoArgs(format, quality, formatId) + tail
        }
    }

    private fun videoArgs(format: String, quality: String, formatId: String?): List<String> {
        val res = if (quality == "best") "" else "[height<=$quality]"
        val selector = when (format) {
            "mp4" -> listOf(
                "bestvideo[vcodec~='^(h264|avc1?)']$res[ext=mp4]+bestaudio[acodec~='^(mp4a|aac)']",
                "bestvideo[vcodec~='^(h264|avc1?)']$res+bestaudio[ext=m4a]",
                "bestvideo[vcodec~='^(h264|avc1?)']$res+bestaudio",
                "best$res[vcodec~='^(h264|avc1?)'][ext=mp4]",
                "bestvideo$res[ext=mp4]+bestaudio[ext=m4a]",
                "bestvideo$res+bestaudio",
                "best$res[ext=mp4]",
                "best$res",
                "best",
            )
            "webm" -> listOf("bestvideo[ext=webm]$res+bestaudio[ext=webm]", "bestvideo$res+bestaudio",
                "best$res[ext=webm]", "best$res", "best")
            else -> listOf("bestvideo$res+bestaudio", "best$res", "best")
        }.joinToString("/")

        val full = if (formatId != null && FORMAT_ID.matches(formatId)) "$formatId/$selector" else selector
        val sort = when (format) {
            "mp4" -> "vcodec:h264,lang,quality,res,fps,hdr:12,acodec:aac"
            "webm" -> "vcodec:vp9,lang,quality,res,fps,acodec:opus"
            else -> "res,tbr"
        }
        val container = when (format) {
            "mp4" -> listOf("--merge-output-format", "mp4", "--remux-video", "mp4",
                "--ppa", "Merger+ffmpeg:-movflags +faststart",
                "--ppa", "VideoRemuxer+ffmpeg:-movflags +faststart")
            "webm" -> listOf("--merge-output-format", "webm", "--remux-video", "webm")
            else -> emptyList()
        }
        return listOf("-f", full, "-S", sort) + container
    }
}
