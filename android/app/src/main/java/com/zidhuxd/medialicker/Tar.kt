package com.zidhuxd.medialicker

import android.system.Os
import java.io.File
import java.io.IOException
import java.io.InputStream

/** Just enough tar (ustar, GNU long names, pax paths, symlinks) to unpack the Python archive. */
object Tar {
    fun extract(input: InputStream, dest: File, rename: (String) -> String?) {
        dest.mkdirs()
        // App storage is reached through a symlink (/data/user/0), so resolve it once.
        val root = dest.canonicalFile
        val base = root.path + File.separator
        val header = ByteArray(512)
        var longName: String? = null
        var longLink: String? = null
        while (readFully(input, header)) {
            if (header.all { it.toInt() == 0 }) break
            val size = text(header, 124, 12).trim().ifEmpty { "0" }.toLong(8)
            val type = header[156].toInt().toChar()
            val padded = (size + 511) / 512 * 512
            when (type) {
                'L', 'K', 'x' -> {
                    val data = readData(input, size, padded)
                    if (type == 'L') longName = data.decodeToString().trimEnd('\u0000')
                    if (type == 'K') longLink = data.decodeToString().trimEnd('\u0000')
                    if (type == 'x') {
                        pax(data.decodeToString(), "path")?.let { longName = it }
                        pax(data.decodeToString(), "linkpath")?.let { longLink = it }
                    }
                    continue
                }
                'g' -> { skip(input, padded); continue }
            }
            val prefix = text(header, 345, 155)
            val name = longName ?: text(header, 0, 100).let { if (prefix.isEmpty()) it else "$prefix/$it" }
            val link = longLink ?: text(header, 157, 100)
            longName = null
            longLink = null

            val target = rename(name)?.let { File(root, it).normalize() }
            if (target == null || !target.path.startsWith(base)) {
                skip(input, padded)
                continue
            }
            when (type) {
                '5' -> target.mkdirs()
                '2' -> {
                    target.parentFile?.mkdirs()
                    // Links inside the archive are relative file names; never follow others.
                    if (!link.startsWith("/") && !link.contains("..")) Os.symlink(link, target.absolutePath)
                }
                '0', '\u0000' -> {
                    target.parentFile?.mkdirs()
                    target.outputStream().use { out ->
                        val buf = ByteArray(32 * 1024)
                        var left = size
                        while (left > 0) {
                            val n = input.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
                            if (n < 0) throw IOException("Archive ended early.")
                            out.write(buf, 0, n)
                            left -= n
                        }
                    }
                    skip(input, padded - size)
                    continue
                }
            }
            skip(input, padded)
        }
    }

    private fun text(b: ByteArray, off: Int, len: Int): String {
        var end = off
        while (end < off + len && b[end].toInt() != 0) end++
        return String(b, off, end - off, Charsets.UTF_8)
    }

    private fun pax(data: String, key: String): String? =
        data.lineSequence().mapNotNull { line ->
            val kv = line.substringAfter(' ', "")
            if (kv.startsWith("$key=")) kv.removePrefix("$key=") else null
        }.firstOrNull()

    private fun readFully(input: InputStream, buf: ByteArray): Boolean {
        var off = 0
        while (off < buf.size) {
            val n = input.read(buf, off, buf.size - off)
            if (n < 0) return false
            off += n
        }
        return true
    }

    private fun readData(input: InputStream, size: Long, padded: Long): ByteArray {
        require(size < 1 shl 20) { "Unexpected header size" }
        val buf = ByteArray(size.toInt())
        if (!readFully(input, buf)) throw IOException("Archive ended early.")
        skip(input, padded - size)
        return buf
    }

    private fun skip(input: InputStream, count: Long) {
        val buf = ByteArray(8192)
        var left = count
        while (left > 0) {
            val n = input.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
            if (n < 0) return
            left -= n
        }
    }
}
