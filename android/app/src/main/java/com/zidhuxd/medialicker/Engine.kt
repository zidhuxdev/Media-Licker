package com.zidhuxd.medialicker

import android.content.Context
import android.system.Os
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import java.security.MessageDigest
import java.util.zip.GZIPInputStream
import java.util.zip.ZipInputStream
import kotlin.concurrent.thread

/**
 * The download engine that lives on the phone: CPython (see [runtime]) and yt-dlp (from its
 * GitHub releases) are fetched on first launch and verified by SHA-256. FFmpeg, QuickJS and
 * the Python launcher ship inside the APK (see native/build-native.sh).
 */
object Engine {
    /** One file of the Python runtime. */
    private class Part(val url: String, val sha256: String, val size: Long)

    /**
     * The Python for one processor type. python.org builds Android Python for 64-bit only, so
     * 32-bit phones get the builds the Chaquopy project publishes on Maven Central, where 3.11
     * is the last line that still has them.
     */
    private class Runtime(val version: String, val from: String, val parts: List<Part>) {
        val short = version.substringBeforeLast('.')
    }

    private const val CPYTHON = "https://www.python.org/ftp/python/3.14.9/python-3.14.9"
    private const val CHAQUOPY =
        "https://repo.maven.apache.org/maven2/com/chaquo/python/target/3.11.17-0/target-3.11.17-0"

    private fun official(arch: String, sha256: String, size: Long) =
        Runtime("3.14.9", "python.org", listOf(Part("$CPYTHON-$arch-linux-android.tar.gz", sha256, size)))

    private fun chaquopy(abi: String, sha256: String, size: Long) = Runtime(
        "3.11.17", "Chaquopy on Maven Central",
        listOf(
            Part("$CHAQUOPY-$abi.zip", sha256, size),
            Part("$CHAQUOPY-stdlib.zip", "860d5684cfb30cb4b7ff71dd3ba3f9b352e7a91a7329552e1be7ca87a4ae4cf5", 2721869L),
        ),
    )

    /** The processor type Android installed the app for: the folder its programs are in. */
    private val runtime by lazy {
        when (File(app.applicationInfo.nativeLibraryDir).name) {
            "arm" -> chaquopy("armeabi-v7a", "7516b90fcb8a5a2df70e5f9899aab7e63fa43efa0455c3ba7b846ae54d70ee2c", 6287159L)
            "x86" -> chaquopy("x86", "03cc81afd7b7b8063249c871d62c1a26b1776aee3783e7c1cd914ed3b4c1d67c", 7248079L)
            "x86_64" -> official("x86_64", "af218190e6ad0fbce98e46c17ea495383db045488298cfdeb081278a86941170", 23351542L)
            else -> official("aarch64", "e2601ffefb36bd34f49e8743d7ba3dad793bb4478fe879d45773311868b85cc5", 22971453L)
        }
    }

    private const val YTDLP_BASE = "https://github.com/yt-dlp/yt-dlp/releases/latest/download"

    private lateinit var app: Context

    @Volatile private var phase = "idle" // idle | working | error
    @Volatile private var step = ""
    @Volatile private var done = 0L
    @Volatile private var total = 0L
    @Volatile private var error: String? = null

    private val root get() = File(app.filesDir, "engine")
    private val pythonHome get() = File(root, "python")
    private val ytdlpDir get() = File(root, "ytdlp")
    private val pyMarker get() = File(pythonHome, ".ok-${runtime.version}")
    private val ytdlpMarker get() = File(ytdlpDir, ".version")
    private val binDir get() = File(root, "bin")
    private val certFile get() = File(root, "cacert.pem")

    fun init(context: Context) {
        app = context.applicationContext
        runDir.deleteRecursively() // before anything can start a download in it
        thread(name = "engine-init") {
            try {
                if (isReady()) {
                    prepareRuntime()
                    YtDlp.warm()
                }
            } catch (e: Exception) {
                error = e.message
            }
        }
    }

    // A crash or flat battery right after an install can leave empty files behind,
    // so check contents, not just that the markers exist.
    private fun libPython() = File(pythonHome, "lib/libpython${runtime.short}.so")

    private fun pythonOk() = pyMarker.exists() && libPython().length() > 0

    private fun ytdlpOk() = ytdlpVersion().isNotEmpty() && File(ytdlpDir, "__main__.py").length() > 0

    fun isReady() = pythonOk() && ytdlpOk()

    /** Makes sure everything just written is really on disk before it is marked as installed. */
    private fun flush() {
        ProcessBuilder("/system/bin/sync").start().waitFor()
    }

    fun ytdlpVersion(): String = if (ytdlpMarker.exists()) ytdlpMarker.readText().trim() else ""

    fun status(): JSONObject = JSONObject()
        .put("ready", isReady())
        .put("phase", phase)
        .put("step", step)
        .put("done", done)
        .put("total", total)
        .put("error", error ?: JSONObject.NULL)
        .put("downloadSize", runtime.parts.sumOf { it.size } + 3_500_000)
        .put("pythonVersion", runtime.version)
        .put("ytdlpVersion", ytdlpVersion())
        .put("parts", JSONArray()
            .put(part("Python ${runtime.version}", runtime.from, pythonOk()))
            .put(part("yt-dlp", "github.com/yt-dlp", ytdlpOk()))
            .put(part("FFmpeg and QuickJS", "included in the app", true)))

    private fun part(name: String, from: String, ok: Boolean) =
        JSONObject().put("name", name).put("from", from).put("ok", ok)

    /** Downloads whatever is missing; with [updateOnly] just refreshes yt-dlp. */
    @Synchronized
    fun install(updateOnly: Boolean = false) {
        if (phase == "working") return
        phase = "working"
        error = null
        step = "Starting"
        done = 0
        total = 0
        thread(name = "engine-install") {
            try {
                root.mkdirs()
                if (!pythonOk()) installPython()
                if (updateOnly || !ytdlpOk()) installYtdlp()
                prepareRuntime()
                YtDlp.reset()
                YtDlp.warm()
                phase = "idle"
                step = ""
            } catch (e: Exception) {
                phase = "error"
                error = when (e) {
                    is java.net.UnknownHostException -> "No internet connection. Connect and try again."
                    is java.net.SocketTimeoutException -> "The connection timed out. Try again."
                    else -> e.message ?: "Setup failed."
                }
            }
        }
    }

    private fun installPython() {
        pythonHome.deleteRecursively()
        for (part in runtime.parts) {
            val archive = File(app.cacheDir, "python.part")
            step = "Downloading Python"
            download(part.url, archive, part.sha256)
            step = "Unpacking Python"
            done = 0
            total = 0
            if (part.url.endsWith(".zip")) unpackZip(archive) else unpackTar(archive)
            archive.delete()
        }
        check(libPython().exists()) { "Python did not unpack correctly." }
        flush()
        pyMarker.createNewFile()
    }

    /** Only the runtime is wanted: no tests, headers or build tools. */
    private fun unwanted(path: String) = listOf(
        "/test/", "/idlelib/", "/tkinter/", "/turtledemo/", "/ensurepip/", "/pkgconfig/",
        "/config-${runtime.short}", "_testcapi", "_testinternalcapi", "xxlimited",
    ).any { path.contains(it) }

    private fun unpackTar(archive: File) {
        GZIPInputStream(archive.inputStream().buffered()).use { gz ->
            Tar.extract(gz, pythonHome) { name ->
                val path = name.removePrefix("./")
                if (!path.startsWith("prefix/lib/")) return@extract null
                path.removePrefix("prefix/").takeUnless { unwanted(it) }
            }
        }
    }

    /** Chaquopy splits Python into libraries, compiled modules and the standard library. */
    private fun unpackZip(archive: File) {
        val standard = "lib/python${runtime.short}"
        ZipInputStream(archive.inputStream().buffered()).use { zip ->
            while (true) {
                val entry = zip.nextEntry ?: break
                if (entry.isDirectory) continue
                val name = entry.name
                val path = when {
                    name.startsWith("include/") -> continue
                    name.startsWith("jniLibs/") -> "lib/" + name.substringAfterLast('/')
                    name.startsWith("lib-dynload/") -> "$standard/lib-dynload/" + name.substringAfterLast('/')
                    else -> "$standard/$name"
                }
                if (unwanted("/$path")) continue
                val out = File(pythonHome, path)
                if (!out.canonicalPath.startsWith(pythonHome.canonicalPath + File.separator)) continue
                out.parentFile?.mkdirs()
                out.outputStream().use { zip.copyTo(it) }
            }
        }
    }

    private fun installYtdlp() {
        step = "Checking the latest yt-dlp"
        val sums = fetchText("$YTDLP_BASE/SHA2-256SUMS")
        val sha = sums.lineSequence().map { it.trim().split(Regex("\\s+")) }
            .firstOrNull { it.size == 2 && it[1] == "yt-dlp" }?.get(0)
            ?: throw IOException("Could not read the yt-dlp checksum.")
        val archive = File(app.cacheDir, "yt-dlp.zip")
        step = "Downloading yt-dlp"
        download("$YTDLP_BASE/yt-dlp", archive, sha)

        step = "Preparing yt-dlp"
        done = 0
        total = 0
        val fresh = File(root, "ytdlp.new").apply { deleteRecursively(); mkdirs() }
        // The release file is a zip with a "#!/usr/bin/env python3" line in front of it.
        val input = archive.inputStream().buffered()
        input.mark(256)
        var skipped = 0
        var c = input.read()
        if (c == '#'.code) {
            while (c != -1 && c != '\n'.code) { c = input.read(); skipped++ }
        } else {
            input.reset()
        }
        ZipInputStream(input).use { zip ->
            while (true) {
                val entry = zip.nextEntry ?: break
                val out = File(fresh, entry.name)
                if (!out.canonicalPath.startsWith(fresh.canonicalPath + File.separator)) continue
                if (entry.isDirectory) out.mkdirs() else {
                    out.parentFile?.mkdirs()
                    out.outputStream().use { zip.copyTo(it) }
                }
            }
        }
        archive.delete()
        val versionFile = File(fresh, "yt_dlp/version.py")
        check(versionFile.exists()) { "yt-dlp did not unpack correctly." }
        val version = Regex("__version__\\s*=\\s*'([^']+)'").find(versionFile.readText())?.groupValues?.get(1)
            ?: "unknown"
        YtDlp.reset()
        ytdlpDir.deleteRecursively()
        check(fresh.renameTo(ytdlpDir)) { "Could not replace yt-dlp." }

        // Compile once now so every later run starts faster.
        step = "Optimising for your phone"
        prepareRuntime()
        runCatching {
            val p = python(listOf("-m", "compileall", "-q", "-j", "4", ytdlpDir.absolutePath))
                .redirectErrorStream(true).start()
            p.inputStream.readBytes()
            p.waitFor()
        }
        flush()
        ytdlpMarker.writeText(version)
        flush()
    }

    /** Symlinks to the bundled programs and a CA bundle built from the phone's trust store. */
    private fun prepareRuntime() {
        binDir.mkdirs()
        val libDir = app.applicationInfo.nativeLibraryDir
        for ((name, lib) in listOf("ffmpeg" to "libffmpeg.so", "ffprobe" to "libffprobe.so", "qjs" to "libqjs.so")) {
            val link = File(binDir, name)
            link.delete() // the install path changes after every app update
            Os.symlink("$libDir/$lib", link.absolutePath)
        }
        val store = KeyStore.getInstance("AndroidCAStore").apply { load(null) }
        val pem = StringBuilder()
        for (alias in store.aliases()) {
            if (!alias.startsWith("system:")) continue
            val cert = store.getCertificate(alias) ?: continue
            pem.append("-----BEGIN CERTIFICATE-----\n")
            pem.append(Base64.encodeToString(cert.encoded, Base64.DEFAULT))
            pem.append("-----END CERTIFICATE-----\n")
        }
        certFile.writeText(pem.toString())
    }

    /** Scratch files for running yt-dlp; emptied at every start. */
    val runDir get() = File(app.cacheDir, "run").apply { mkdirs() }
    val ffmpegPath get() = File(binDir, "ffmpeg").absolutePath
    val qjsPath get() = File(binDir, "qjs").absolutePath
    val cacheDir get() = File(app.cacheDir, "yt-dlp").absolutePath

    /** A ProcessBuilder running ffmpeg with the given arguments. */
    fun ffmpeg(args: List<String>): ProcessBuilder {
        val pb = ProcessBuilder(listOf(ffmpegPath) + args)
        pb.directory(app.cacheDir)
        pb.environment()["LD_LIBRARY_PATH"] = "${pythonHome.absolutePath}/lib:${app.applicationInfo.nativeLibraryDir}"
        return pb
    }

    /** A ProcessBuilder running the on-device Python with the given arguments. */
    fun python(args: List<String>, pidFile: File? = null): ProcessBuilder {
        val libDir = app.applicationInfo.nativeLibraryDir
        val pb = ProcessBuilder(listOf("$libDir/libpylauncher.so") + args)
        pb.directory(app.cacheDir)
        pb.environment().apply {
            put("ML_LIBPYTHON", libPython().absolutePath)
            if (pidFile != null) put("ML_PIDFILE", pidFile.absolutePath) else remove("ML_PIDFILE")
            put("LD_LIBRARY_PATH", "${pythonHome.absolutePath}/lib:$libDir")
            put("PYTHONHOME", pythonHome.absolutePath)
            put("PYTHONPATH", ytdlpDir.absolutePath)
            put("PYTHONUNBUFFERED", "1")
            put("PYTHONIOENCODING", "utf-8")
            put("HOME", app.filesDir.absolutePath)
            put("TMPDIR", app.cacheDir.absolutePath)
            put("SSL_CERT_FILE", certFile.absolutePath)
        }
        return pb
    }

    private fun open(url: String): HttpURLConnection {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.connectTimeout = 20_000
        conn.readTimeout = 30_000
        conn.instanceFollowRedirects = true
        conn.setRequestProperty("User-Agent", "MediaLicker-Android")
        if (conn.responseCode != 200) throw IOException("Download failed (HTTP ${conn.responseCode}).")
        return conn
    }

    private fun fetchText(url: String): String = open(url).inputStream.use { it.readBytes().decodeToString() }

    private fun download(url: String, target: File, sha256: String) {
        val conn = open(url)
        done = 0
        total = conn.contentLengthLong.coerceAtLeast(0)
        val digest = MessageDigest.getInstance("SHA-256")
        conn.inputStream.use { input ->
            target.outputStream().use { out ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                    digest.update(buf, 0, n)
                    done += n
                }
            }
        }
        val got = digest.digest().joinToString("") { "%02x".format(it) }
        if (!got.equals(sha256, ignoreCase = true)) {
            target.delete()
            throw IOException("The download was damaged (checksum mismatch). Try again.")
        }
    }
}
